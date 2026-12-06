import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { and, asc, eq, getTableColumns, gt, max, sql } from "drizzle-orm";
import { createDb, type Db } from "../src/db.ts";
import { changelog, media, species_en, species_tet } from "../src/db/schema.ts";

const DEV_REF = "tdiquvydwzxmtludjmpe";
const PROD_ORIGIN = "https://oppcngtkhywxsazeqqet.supabase.co";
const BUNDLE_URL = "https://species-database-api.onrender.com/api/bundle";
const PUBLIC_PATH = "/storage/v1/object/public/";
const BUCKETS = ["species_images", "media", "species_videos"];
const SAVE_BUCKET = "dev-row-saves";
const POSTGREST_ROW_LIMIT = 1000;
const REQUEST_TIMEOUT_MS = 120_000;

const TABLES = { species_en, species_tet, media };

export type Rows = {
  species_en: (typeof species_en.$inferSelect)[];
  species_tet: (typeof species_tet.$inferSelect)[];
  media: (typeof media.$inferSelect)[];
};

export type StorageTarget = { origin: string; key: string };

/** Origin of the dev project. Throws unless `value` is exactly the https Supabase URL of `DEV_REF`. */
export function devApiOrigin(value: string | undefined): string {
  const url = value && URL.canParse(value) ? new URL(value) : null;
  const ok =
    url?.protocol === "https:" &&
    url.host === `${DEV_REF}.supabase.co` &&
    url.pathname === "/" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash;
  if (!ok) throw new Error(`DEV_SUPABASE_URL must be https://${DEV_REF}.supabase.co.`);
  return url.origin;
}

/**
 * Session pooler URL of the dev project, rebuilt from its checked parts. Throws unless the user is
 * `postgres.DEV_REF`, the host is a Supabase pooler, the port is 5432 and the database is `postgres`.
 * Throws on every query parameter, because postgres.js lets `host` replace the host. The error never
 * holds `value`.
 */
export function devDatabaseUrl(value: string | undefined): string {
  const url = value && URL.canParse(value) ? new URL(value) : null;
  const ok =
    url !== null &&
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    url.username === `postgres.${DEV_REF}` &&
    url.password !== "" &&
    /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
    url.port === "5432" &&
    url.pathname === "/postgres" &&
    !url.search &&
    !url.hash;
  if (!ok) {
    throw new Error(
      `DEV_DATABASE_URL must be the session pooler URL of project ${DEV_REF}: user postgres.${DEV_REF}, port 5432, database postgres.`,
    );
  }
  return `postgresql://${url.username}:${url.password}@${url.hostname}:5432/postgres`;
}

function decodePath(path: string): string[] {
  try {
    return path.split("/").map((part) => decodeURIComponent(part));
  } catch {
    return [];
  }
}

/** `bucket/path` of a public production Storage URL, still percent-encoded. Null for another host. */
export function storagePath(link: string): string | null {
  const host = URL.canParse(link) ? new URL(link).hostname.replace(/\.$/, "") : "";
  if (host !== new URL(PROD_ORIGIN).hostname) return null;

  const path = link.slice(PROD_ORIGIN.length + PUBLIC_PATH.length);
  const isPublic = link.startsWith(PROD_ORIGIN + PUBLIC_PATH) && !/[?#\\]/.test(link);
  const [bucket, ...names] = decodePath(path);
  const isFile = names.length > 0 && names.every((name) => name && name !== "." && name !== "..");
  if (!isPublic || !isFile || !BUCKETS.includes(bucket ?? "")) {
    throw new Error(`${link} is a production URL, but not a public file in a known bucket.`);
  }
  return path;
}

/** Points a production Storage URL at `origin`. A link to another host stays as it is. */
export function rewriteLink(link: string, origin: string): string {
  const path = storagePath(link);
  return path === null ? link : origin + PUBLIC_PATH + path;
}

const byId = (rows: Rows): Rows => ({
  species_en: [...rows.species_en].sort((a, b) => a.species_id - b.species_id),
  species_tet: [...rows.species_tet].sort((a, b) => a.species_id - b.species_id),
  media: [...rows.media].sort((a, b) => a.media_id - b.media_id),
});

function checkTable(bundle: Record<string, unknown>, name: keyof Rows) {
  const rows = bundle[name];
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`The bundle has no ${name} rows.`);
  if (rows.length >= POSTGREST_ROW_LIMIT) {
    throw new Error(
      `The bundle has ${rows.length} ${name} rows, so the API may have cut some off.`,
    );
  }
  const expected = Object.keys(getTableColumns(TABLES[name])).sort();
  for (const row of rows) {
    if (!isDeepStrictEqual(Object.keys(row ?? {}).sort(), expected)) {
      throw new Error(`A ${name} row in the bundle does not have the columns of the dev table.`);
    }
    const ids = Object.entries(row as object).filter(([column]) => column.endsWith("_id"));
    if (!ids.every(([, id]) => Number.isInteger(id))) {
      throw new Error(`A ${name} row in the bundle has an id that is not a whole number.`);
    }
  }
}

/**
 * Rows of a production bundle, in id order. Throws when a table is empty or may be cut off, when the
 * columns differ from the dev tables, or when a row points to a species that the bundle does not have.
 */
export function parseBundle(bundle: unknown): Rows {
  if (typeof bundle !== "object" || bundle === null)
    throw new Error("The bundle is not an object.");
  for (const name of ["species_en", "species_tet", "media"] as const) {
    checkTable(bundle as Record<string, unknown>, name);
  }
  const { species_en, species_tet, media } = bundle as Rows;
  const ids = new Set(species_en.map((row) => row.species_id));
  if (![...species_tet, ...media].every((row) => ids.has(row.species_id))) {
    throw new Error("The bundle has a Tetum or media row with no English species.");
  }
  return byId({ species_en, species_tet, media });
}

export const rewriteRows = (rows: Rows, origin: string): Rows => ({
  ...rows,
  media: rows.media.map((row) => ({
    ...row,
    download_link: rewriteLink(row.download_link, origin),
    streaming_link: row.streaming_link && rewriteLink(row.streaming_link, origin),
  })),
});

/** Distinct production Storage paths that the media rows use. */
export function filesOf(rows: Rows): string[] {
  const links = rows.media.flatMap((row) => [row.download_link, row.streaming_link]);
  return [...new Set(links.flatMap((link) => (link && storagePath(link)) || []))];
}

const request = (url: string, init: RequestInit = {}) =>
  fetch(url, { redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });

async function failure(what: string, response: Response): Promise<Error> {
  return new Error(`${what} failed with HTTP ${response.status}: ${await response.text()}`);
}

/** True for a 404, and for the HTTP 400 with `statusCode` "404" that Storage sends instead. */
async function isMissing(response: Response): Promise<boolean> {
  if (response.status === 404) return true;
  if (response.status !== 400) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return (body as { statusCode?: string } | null)?.statusCode === "404";
}

type FileInfo = {
  etag: string;
  size: number;
  content_type: string;
  cache_control: string;
  metadata?: { source_etag?: string } | null;
};

async function fileInfo(origin: string, path: string): Promise<FileInfo | null> {
  const response = await request(`${origin}/storage/v1/object/info/public/${path}`);
  if (response.ok) return (await response.json()) as FileInfo;
  if (await isMissing(response)) return null;
  throw await failure(`Reading the details of ${path}`, response);
}

const strongEtag = (etag: string) => etag.replace(/^W\//, "");

/**
 * Copies one public production file to `target`. Returns false, with no download, when the target
 * file has the same size and type and records the ETag of the production file.
 */
export async function copyFile(path: string, target: StorageTarget): Promise<boolean> {
  const source = await fileInfo(PROD_ORIGIN, path);
  if (!source) throw new Error(`Production has no file ${path}, but a media row uses it.`);
  const copy = await fileInfo(target.origin, path);
  if (
    copy?.metadata?.source_etag === source.etag &&
    copy.size === source.size &&
    copy.content_type === source.content_type
  ) {
    return false;
  }

  const download = await request(PROD_ORIGIN + PUBLIC_PATH + path);
  if (!download.ok) throw await failure(`The download of ${path}`, download);
  const body = await download.arrayBuffer();
  const etag = strongEtag(download.headers.get("etag") ?? "");
  if (body.byteLength !== source.size || etag !== source.etag) {
    throw new Error(`${path} changed in production during the copy. Run the copy again.`);
  }

  const upload = await request(`${target.origin}/storage/v1/object/${path}`, {
    method: "POST",
    headers: {
      apikey: target.key,
      "cache-control": source.cache_control,
      "content-type": source.content_type,
      "x-metadata": Buffer.from(JSON.stringify({ source_etag: source.etag })).toString("base64"),
      "x-upsert": "true",
    },
    body,
  });
  if (!upload.ok) throw await failure(`The upload of ${path}`, upload);
  return true;
}

/** Every row of the 3 tables, in id order. */
export async function readRows(db: Pick<Db, "select">): Promise<Rows> {
  return {
    species_en: await db.select().from(species_en).orderBy(asc(species_en.species_id)),
    species_tet: await db.select().from(species_tet).orderBy(asc(species_tet.species_id)),
    media: await db.select().from(media).orderBy(asc(media.media_id)),
  };
}

const SEQUENCES = [
  ["species_en", "species_id"],
  ["species_tet", "species_id"],
  ["media", "media_id"],
] as const;

/**
 * Uploads `rows` as JSON to a new file in the private dev bucket `SAVE_BUCKET`, and returns its path.
 * Creates the bucket when it is missing. Throws when the bucket is public.
 */
export async function saveRows(rows: Rows, target: StorageTarget): Promise<string> {
  const api = `${target.origin}/storage/v1`;
  const headers = { apikey: target.key, "content-type": "application/json" };

  let bucket = await request(`${api}/bucket/${SAVE_BUCKET}`, { headers });
  if (await isMissing(bucket)) {
    const body = JSON.stringify({ id: SAVE_BUCKET, name: SAVE_BUCKET, public: false });
    const created = await request(`${api}/bucket`, { method: "POST", headers, body });
    if (!created.ok) throw await failure(`Creating the ${SAVE_BUCKET} bucket`, created);
    bucket = await request(`${api}/bucket/${SAVE_BUCKET}`, { headers });
  }
  if (!bucket.ok) throw await failure(`Reading the ${SAVE_BUCKET} bucket`, bucket);
  if (((await bucket.json()) as { public?: boolean }).public !== false) {
    throw new Error(`The ${SAVE_BUCKET} bucket must be private.`);
  }

  const path = `${SAVE_BUCKET}/${new Date().toISOString().replaceAll(":", "-")}.json`;
  const body = JSON.stringify(rows, null, 2);
  const upload = await request(`${api}/object/${path}`, { method: "POST", headers, body });
  if (!upload.ok) throw await failure("The save of the dev rows", upload);
  return path;
}

/** The version that `/api/bundle` reports: the highest in the changelog, or 1 when it is empty. */
async function bundleVersion(db: Pick<Db, "select">): Promise<number> {
  const [row] = await db.select({ version: max(changelog.version) }).from(changelog);
  return row?.version ?? 1;
}

/**
 * Throws unless a `media` change is logged above version `since`. A `media` row is what makes every
 * device load the full bundle. The database triggers (migration 004) write it, so without them no
 * device would learn about the copy.
 */
async function requireMediaChange(db: Pick<Db, "select">, since: number) {
  const [logged] = await db
    .select({ id: changelog.change_id })
    .from(changelog)
    .where(and(eq(changelog.entity_type, "media"), gt(changelog.version, since)))
    .limit(1);
  if (!logged) {
    throw new Error(
      "The database logged no media change. Apply migration 004 to the dev database, then run the copy again. The dev rows did not change.",
    );
  }
}

/** Throws unless the `media_sync_change` trigger of migration 004 exists and is enabled. */
async function requireMediaTrigger(db: Pick<Db, "execute">) {
  const found = await db.execute(
    sql`select 1 from pg_trigger where tgrelid = 'public.media'::regclass and tgname = 'media_sync_change' and tgenabled <> 'D'`,
  );
  if (found.length === 0) {
    throw new Error(
      "The dev database has no media change trigger. Apply migration 004 to it, then run the copy again. Nothing was copied.",
    );
  }
}

/**
 * Replaces the 3 tables with `next` in one transaction, which blocks other writers. Throws, and
 * changes no row, when the tables do not hold `saved` or the database triggers log no media change.
 * This script writes no changelog row itself. Moves each id sequence up to the highest id, and never
 * down.
 */
export async function replaceRows(db: Pick<Db, "transaction">, next: Rows, saved: Rows) {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`lock table ${species_en}, ${species_tet}, ${media}, ${changelog} in share row exclusive mode`,
    );
    if (!isDeepStrictEqual(await readRows(tx), saved)) {
      throw new Error("The dev rows changed after the save. Run the copy again.");
    }

    const version = await bundleVersion(tx);
    await tx.delete(media);
    await tx.delete(species_tet);
    await tx.delete(species_en);
    await tx.insert(species_en).values(next.species_en);
    await tx.insert(species_tet).values(next.species_tet);
    await tx.insert(media).values(next.media);

    await requireMediaChange(tx, version);

    for (const [table, column] of SEQUENCES) {
      const sequence = sql`pg_get_serial_sequence(${`public.${table}`}, ${column})::regclass`;
      await tx.execute(
        sql`select setval(${sequence}, greatest(max(${sql.identifier(column)}), pg_sequence_last_value(${sequence}))) from public.${sql.identifier(table)}`,
      );
    }
  });
}

async function fetchBundle(): Promise<Rows> {
  const response = await request(BUNDLE_URL);
  if (!response.ok) throw await failure("The production bundle request", response);
  return parseBundle(await response.json());
}

/**
 * Checks for the media change trigger, copies the files, saves the current rows, then replaces them.
 * Writes no row when none differs.
 */
export async function copy(
  db: Pick<Db, "execute" | "select" | "transaction">,
  target: StorageTarget,
) {
  await requireMediaTrigger(db);
  const rows = await fetchBundle();
  const next = rewriteRows(rows, target.origin);

  const paths = filesOf(rows);
  let copied = 0;
  for (const path of paths) {
    if (await copyFile(path, target)) copied += 1;
  }
  console.log(`Copied ${copied} of ${paths.length} files. The others did not change.`);

  const current = await readRows(db);
  if (isDeepStrictEqual(current, next)) {
    console.log("The dev rows already match production.");
    return;
  }
  console.log(`Saved the dev rows to ${await saveRows(current, target)}.`);
  await replaceRows(db, next, current);
  console.log(
    `Replaced the dev rows with ${next.species_en.length} English, ${next.species_tet.length} Tetum and ${next.media.length} media rows.`,
  );
}

function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? reason(error.cause) : error.message || error.name;
}

async function main() {
  const origin = devApiOrigin(process.env.DEV_SUPABASE_URL);
  const databaseUrl = devDatabaseUrl(process.env.DEV_DATABASE_URL);
  const key = process.env.DEV_SUPABASE_KEY;
  if (!key) throw new Error("DEV_SUPABASE_KEY is empty.");

  const { db, close } = createDb(databaseUrl);
  try {
    await copy(db, { origin, key });
  } finally {
    await close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(reason(error));
    process.exitCode = 1;
  });
}
