import { eq, sql } from "drizzle-orm";
import { writeTransaction, type Db, type Tx } from "./db.ts";
import { media, species_en } from "./db/schema.ts";
import { failure, isText, type Reply } from "./json.ts";
import { isMediaType } from "./upload-validation.ts";

/** Turns a validator on one body key into the column values that the key sets. */
type Setter = (value: unknown) => Partial<typeof media.$inferInsert> | null;

/** The species whose scientific name is `name`, without case. */
export const findSpecies = async (db: Db | Tx, name: string) =>
  (
    await db
      .select({ species_id: species_en.species_id, scientific_name: species_en.scientific_name })
      .from(species_en)
      .where(sql`lower(${species_en.scientific_name}) = lower(${name})`)
      .orderBy(species_en.species_id)
      .limit(1)
  )[0];

const SETTERS: Record<string, Setter> = {
  media_type: (value) => (isMediaType(value) ? { media_type: value } : null),
  alt_text: (value) => (isText(value) || value === null ? { alt_text: value } : null),
  species_name: (value) => (isText(value) ? { species_name: value } : null),
  download_link: (value) =>
    isText(value) ? { download_link: value, streaming_link: value } : null,
};

export async function updateMedia(
  db: Db,
  media_id: number,
  body: Record<string, unknown>,
): Promise<Reply> {
  const keys = Object.keys(SETTERS).filter((key) => key in body);
  if (!keys.length) return failure(400, "no fields given to update");
  const values: Partial<typeof media.$inferInsert> = {};
  for (const key of keys) {
    const set = SETTERS[key]?.(body[key]);
    if (!set) return failure(400, `${key} is not valid`);
    Object.assign(values, set);
  }
  const { download_link, species_name } = values;

  return writeTransaction(db, async (tx) => {
    const species = species_name === undefined ? null : await findSpecies(tx, species_name);
    if (species === undefined) return failure(400, `Species '${species_name}' not found`);
    const rows = await tx
      .update(media)
      .set({
        ...values,
        ...(species && {
          species_id: species.species_id,
          species_name: species.scientific_name,
        }),
        ...(download_link !== undefined && {
          storage_version: sql`${media.storage_version} + case when ${media.download_link} = ${download_link} then 0 else 1 end`,
        }),
      })
      .where(eq(media.media_id, media_id))
      .returning({ media_id: media.media_id });
    if (!rows.length) return failure(404, "media not found");
    return { status: 200, body: { status: "updated" } };
  });
}

export const deleteMedia = (db: Db, media_id: number): Promise<Reply> =>
  writeTransaction(db, async (tx) => {
    const rows = await tx
      .delete(media)
      .where(eq(media.media_id, media_id))
      .returning({ media_id: media.media_id });
    if (!rows.length) return failure(404, "media not found");
    return { status: 200, body: { status: "deleted", message: "Media removed" } };
  });
