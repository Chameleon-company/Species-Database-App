import { and, eq, getTableColumns, ne, sql } from "drizzle-orm";
import { writeTransaction, type Db, type Tx } from "./db.ts";
import { media, species_en, species_tet } from "./db/schema.ts";
import { failure, fits, isText, type Reply } from "./json.ts";

type SpeciesRow = Omit<typeof species_en.$inferInsert, "species_id">;
type Field = keyof SpeciesRow;
type Body = Record<string, unknown>;

const COLUMNS = getTableColumns(species_en);
const FIELDS = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter(
  (name): name is Field => name !== "species_id",
);

/** What follows the column name in the body key of each language. */
const ENGLISH = "";
const TETUM = "_tetum";

const MANDATORY_ERROR =
  "Invalid or missing mandatory field(s). Scientific Name, Common Name, Leaf Type and Fruit type must be a non null string";

/** The fields of one language in `body`, by column name. */
const fieldsOf = (body: Body, suffix: string): Partial<SpeciesRow> =>
  Object.fromEntries(
    FIELDS.filter((name) => `${name}${suffix}` in body).map((name) => [
      name,
      body[`${name}${suffix}`],
    ]),
  );

/** The length limit of each column that has one. */
const LENGTHS: Partial<Record<Field, number>> = Object.fromEntries(
  FIELDS.flatMap((name) => {
    const column = COLUMNS[name];
    return "length" in column && typeof column.length === "number" ? [[name, column.length]] : [];
  }),
);

const isValid = (name: Field, value: unknown) =>
  isText(value) ? fits(value, LENGTHS[name]) : value === null && !COLUMNS[name].notNull;

/**
 * The body keys of one language whose value the column cannot hold. A `complete` body also needs
 * every key but the definition, and text in each mandatory one. An incomplete body needs text only
 * in the English scientific name, because media rows and uploads find the species by it.
 */
const invalidKeys = (body: Body, suffix: string, complete: boolean) =>
  FIELDS.filter((name) => {
    const value = body[`${name}${suffix}`];
    if (value === undefined) return complete && name !== "definition";
    const needsText = complete ? COLUMNS[name].notNull : `${name}${suffix}` === "scientific_name";
    return !isValid(name, value) || (needsText && isText(value) && value.trim() === "");
  }).map((name) => `${name}${suffix}`);

const refuseKeys = (keys: string[]) => failure(400, `${MANDATORY_ERROR}: ${keys.join(", ")}`);

const insertable = (body: Body, suffix: string) => ({
  definition: "",
  ...fieldsOf(body, suffix),
});

/** True when a species other than `except` has the scientific name, without case, as `findSpecies` looks it up. */
const isTaken = async (tx: Tx, name: string, except?: number) =>
  (
    await tx
      .select({ species_id: species_en.species_id })
      .from(species_en)
      .where(
        and(
          sql`lower(${species_en.scientific_name}) = lower(${name})`,
          except === undefined ? undefined : ne(species_en.species_id, except),
        ),
      )
      .limit(1)
  ).length > 0;

const taken = (name: string) => failure(409, `Error the scientific name'${name}' is already there`);

export async function createSpecies(db: Db, body: Body): Promise<Reply> {
  const invalid = [ENGLISH, TETUM].flatMap((suffix) => invalidKeys(body, suffix, true));
  if (invalid.length) return refuseKeys(invalid);
  const english = insertable(body, ENGLISH) as SpeciesRow;
  const tetum = insertable(body, TETUM) as SpeciesRow;
  return writeTransaction(db, async (tx) => {
    if (await isTaken(tx, english.scientific_name)) return taken(english.scientific_name);
    const [row] = await tx
      .insert(species_en)
      .values(english)
      .returning({ species_id: species_en.species_id });
    if (!row) throw new Error("the new species row was not returned");
    await tx.insert(species_tet).values({ ...tetum, species_id: row.species_id });
    return { status: 200, body: "Created" };
  });
}

const hasTetum = async (tx: Tx, species_id: number) =>
  (
    await tx
      .select({ species_id: species_tet.species_id })
      .from(species_tet)
      .where(eq(species_tet.species_id, species_id))
      .limit(1)
  ).length > 0;

export async function updateSpecies(db: Db, species_id: number, body: Body): Promise<Reply> {
  const english = fieldsOf(body, ENGLISH);
  const tetum = fieldsOf(body, TETUM);
  if (!Object.keys(english).length) return failure(400, "no english fields provided");
  if (!Object.keys(tetum).length) return failure(400, "no tetum fields provided");
  const invalid = [ENGLISH, TETUM].flatMap((suffix) => invalidKeys(body, suffix, false));
  if (invalid.length) return refuseKeys(invalid);

  return writeTransaction(db, async (tx) => {
    const [current] = await tx
      .select({ scientific_name: species_en.scientific_name })
      .from(species_en)
      .where(eq(species_en.species_id, species_id));
    if (!current) return failure(404, "species not found");
    if (!(await hasTetum(tx, species_id))) return failure(404, "tetum species not found");
    const { scientific_name } = english;
    if (scientific_name !== undefined) {
      const renamed = scientific_name !== current.scientific_name;
      if (renamed && (await isTaken(tx, scientific_name, species_id)))
        return taken(scientific_name);
      await tx
        .update(media)
        .set({ species_name: scientific_name })
        .where(and(eq(media.species_id, species_id), ne(media.species_name, scientific_name)));
    }
    await tx.update(species_en).set(english).where(eq(species_en.species_id, species_id));
    await tx.update(species_tet).set(tetum).where(eq(species_tet.species_id, species_id));
    return { status: 200, body: { status: "updated", species_id } };
  });
}

export const deleteSpecies = (db: Db, species_id: number): Promise<Reply> =>
  writeTransaction(db, async (tx) => {
    const deleted = [];
    for (const table of [media, species_tet, species_en]) {
      const gone = tx.delete(table).where(eq(table.species_id, species_id));
      deleted.push(...(await gone.returning({ species_id: table.species_id })));
    }
    if (!deleted.length) return failure(404, "species not found");
    return { status: 200, body: { status: "deleted" } };
  });
