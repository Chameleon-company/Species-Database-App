import { eq } from "drizzle-orm";
import { writeTransaction, type Db } from "./db.ts";
import { media, species_en } from "./db/schema.ts";
import { failure, isText, type Reply } from "./json.ts";
import { findSpecies } from "./media.ts";
import type { Storage } from "./storage.ts";
import {
  MAX_IMAGE_PIXELS,
  isMediaType,
  fileType,
  type MediaType,
  type Refusal,
} from "./upload-validation.ts";

const MB = 1024 * 1024;
const MAX_FILE_BYTES: Record<MediaType, number> = { image: 10 * MB, video: 50 * MB };
const MAX_BODY_BYTES = MAX_FILE_BYTES.video + 64 * 1024;
const VIDEO_HEADER_BYTES = 64;

const LOCATIONS: Record<MediaType, { bucket: string; prefix: string }> = {
  image: { bucket: "species_images", prefix: "Photos" },
  video: { bucket: "media", prefix: "videos" },
};

const REFUSALS: Record<Refusal, Reply> = {
  invalid_image: failure(400, "the file is not a valid image"),
  image_too_large: failure(
    413,
    `the image is larger than ${MAX_IMAGE_PIXELS / 1_000_000} megapixels`,
  ),
  unsupported_type: failure(415, "only JPG, PNG, WEBP, GIF, MP4, MOV and WEBM files are supported"),
};

const TOO_LARGE = failure(413, "the file is too large");
const REQUIRED = failure(400, "file, species_name and media_type (image or video) are required");

/** Runs the tasks it gets one at a time, in the order they come. A task that fails does not stop the next. */
export function createQueue() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task, task);
    last = run;
    return run;
  };
}

/** The form in the request body, or the refusal. It stops at `MAX_BODY_BYTES`, whatever Content-Length says. */
async function readForm(request: Request): Promise<FormData | Reply> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY_BYTES) return TOO_LARGE;
  if (!request.body) return REQUIRED;
  let size = 0;
  const counted = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > MAX_BODY_BYTES) controller.error(new Error("the body is too large"));
        else controller.enqueue(chunk);
      },
    }),
  );
  const headers = { "Content-Type": request.headers.get("Content-Type") ?? "" };
  try {
    return await new Response(counted, { headers }).formData();
  } catch {
    return size > MAX_BODY_BYTES ? TOO_LARGE : REQUIRED;
  }
}

const textOf = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

/** The folder for a scientific name, in safe characters, or an empty string. */
const folderOf = (name: string) =>
  name
    .trim()
    .replaceAll(" ", "_")
    .replace(/[^A-Za-z0-9_-]/g, "");

type Upload = {
  bucket: string;
  path: string;
  url: string;
  mediaType: MediaType;
  altText: string;
};

/** Removes the stored file of an upload that failed. A failed removal is logged. */
async function discard(storage: Storage, { bucket, path }: Upload) {
  try {
    await storage.remove(bucket, path);
  } catch (error) {
    console.error(`could not remove ${bucket}/${path} from storage:`, error);
  }
}

/** The media row of a stored file, or `null` when the species is gone. */
const insertMedia = (db: Db, species_id: number, upload: Upload, onInsert: () => void) =>
  writeTransaction(db, async (tx) => {
    const [species] = await tx
      .select({ scientific_name: species_en.scientific_name })
      .from(species_en)
      .where(eq(species_en.species_id, species_id));
    if (!species) return null;
    const [row] = await tx
      .insert(media)
      .values({
        species_id,
        species_name: species.scientific_name,
        media_type: upload.mediaType,
        download_link: upload.url,
        streaming_link: upload.url,
        alt_text: upload.altText,
        storage_version: 1,
      })
      .returning({ media_id: media.media_id });
    if (!row) throw new Error("the new media row was not returned");
    onInsert();
    return row.media_id;
  });

/**
 * True when no row points at the stored file. After an error at COMMIT the row can exist, so this
 * reads under the changelog lock, which the unfinished transaction still holds.
 */
const hasNoRow = async (db: Db, upload: Upload) =>
  (
    await writeTransaction(db, (tx) =>
      tx
        .select({ media_id: media.media_id })
        .from(media)
        .where(eq(media.download_link, upload.url)),
    )
  ).length === 0;

/** `hasNoRow`, and `false` when the database does not answer. The file can have a row then, so it stays. */
async function isOrphan(db: Db, upload: Upload) {
  try {
    return await hasNoRow(db, upload);
  } catch (error) {
    console.error(`could not check if ${upload.bucket}/${upload.path} has a row:`, error);
    return false;
  }
}

/** Checks the uploaded file, stores it, and registers it as media of the named species. */
export async function uploadFile(db: Db, storage: Storage, request: Request): Promise<Reply> {
  const form = await readForm(request);
  if (!(form instanceof FormData)) return form;

  const file = form.get("file");
  const speciesName = textOf(form, "species_name").trim();
  const mediaType = textOf(form, "media_type");
  const altText = textOf(form, "alt_text").trim();
  const isFile = file instanceof File && file.name !== "";
  if (!isFile || !isText(speciesName) || !speciesName || !isMediaType(mediaType)) return REQUIRED;
  if (!isText(altText)) return failure(400, "alt_text is not valid");
  if (!file.size) return failure(400, "the file is empty");
  const limit = MAX_FILE_BYTES[mediaType];
  if (file.size > limit) return failure(413, `the ${mediaType} is larger than ${limit / MB} MB`);

  const head = mediaType === "image" ? file : file.slice(0, VIDEO_HEADER_BYTES);
  const type = fileType(mediaType, new Uint8Array(await head.arrayBuffer()));
  if (typeof type === "string") return REFUSALS[type];

  const notFound = failure(400, `species '${speciesName}' not found`);
  const species = await findSpecies(db, speciesName);
  if (!species) return notFound;

  const { bucket, prefix } = LOCATIONS[mediaType];
  const folder = folderOf(species.scientific_name);
  const name = `${crypto.randomUUID().replaceAll("-", "")}.${type.extension}`;
  const path = [prefix, folder, name].filter(Boolean).join("/");
  const upload = { bucket, path, url: storage.publicUrl(bucket, path), mediaType, altText };

  try {
    await storage.upload(bucket, path, file, type.contentType);
  } catch (error) {
    console.error("media upload to storage failed:", error);
    await discard(storage, upload);
    return failure(502, "the file could not be stored");
  }

  let inserted = false;
  let media_id: number | null = null;
  try {
    media_id = await insertMedia(db, species.species_id, upload, () => (inserted = true));
  } catch (error) {
    if (!inserted || (await isOrphan(db, upload))) await discard(storage, upload);
    throw error;
  }
  if (media_id === null) {
    await discard(storage, upload);
    return notFound;
  }
  return {
    status: 201,
    body: { status: "success", media_id, path: `${bucket}/${path}`, url: upload.url },
  };
}
