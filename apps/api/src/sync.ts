import { and, asc, desc, eq, gt, inArray, max } from "drizzle-orm";
import type { Db, Tx } from "./db.ts";
import { changelog, media, species_en, species_tet } from "./db/schema.ts";

const CHANGELOG_PAGE = 1000;
const INCREMENTAL_SYNC_LIMIT = 20;

/** Runs `read` in one read-only transaction, so every query in it sees one database snapshot. */
const snapshot = <T>(db: Db, read: (tx: Tx) => Promise<T>) =>
  db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });

const SPACE = "(?:[^\\S\\uFEFF]|\\u0085)*";
const INTEGER = new RegExp(`^${SPACE}([+-]?\\d+(?:_\\d+)*)${SPACE}$`);

/**
 * The integer in `text`, by the rules of Python's `int()` for ASCII digits: an optional sign,
 * single underscores between digits, and spaces around it. `null` for other text.
 */
export function parseVersion(text: string | undefined): number | null {
  const digits = INTEGER.exec(text ?? "")?.[1];
  return digits === undefined ? null : Number(digits.replaceAll("_", ""));
}

/**
 * The latest changelog version, from one small query. It is 1 when the changelog is empty, the same
 * rule as in `readBundle`. Every change to species or media raises it (the SDA-A12 triggers), so it
 * tells a cached bundle apart from a stale one.
 */
export async function readVersion(db: Db): Promise<number> {
  const [row] = await db.select({ version: max(changelog.version) }).from(changelog);
  return row?.version ?? 1;
}

/** Every species and media row, with the latest changelog version. The version is 1 when the changelog is empty. */
export const readBundle = (db: Db) =>
  snapshot(db, async (tx) => {
    const [latest, en, tet, files] = await Promise.all([
      tx
        .select({ version: changelog.version })
        .from(changelog)
        .orderBy(desc(changelog.version))
        .limit(1),
      tx.select().from(species_en),
      tx.select().from(species_tet),
      tx.select().from(media),
    ]);
    return { version: latest[0]?.version ?? 1, species_en: en, species_tet: tet, media: files };
  });

/** Whether a client at version `since` is up to date, can sync by change, or must load the bundle. */
export async function readChanges(db: Db, since: number) {
  const rows = await db
    .select({
      entity_id: changelog.entity_id,
      version: changelog.version,
      entity_type: changelog.entity_type,
    })
    .from(changelog)
    .where(and(inArray(changelog.entity_type, ["species", "media"]), gt(changelog.version, since)))
    .orderBy(asc(changelog.version), asc(changelog.change_id))
    .limit(CHANGELOG_PAGE);

  const last = rows.at(-1);
  if (!last) return { up_to_date: true, latest_version: since, row_count: 0 };

  const ids = new Set(rows.map((row) => row.entity_id));
  const answer = (
    force_bundle: boolean,
    detail: { reason: string } | { change_count: number },
  ) => ({
    up_to_date: false,
    force_bundle,
    latest_version: last.version,
    ...detail,
  });
  if (rows.some((row) => row.entity_type === "media")) {
    return answer(true, { reason: "media_changed" });
  }
  if (rows.length >= CHANGELOG_PAGE) return answer(true, { reason: "too_many_changes" });
  if (ids.has(null)) return answer(true, { reason: "bulk_change" });
  return answer(ids.size > INCREMENTAL_SYNC_LIMIT, { change_count: ids.size });
}

/** The current rows of the species that changed after version `since`, and the ids of the deleted ones. */
export const readIncremental = (db: Db, since: number) =>
  snapshot(db, async (tx) => {
    const rows = await tx
      .select({
        entity_id: changelog.entity_id,
        version: changelog.version,
        operation: changelog.operation,
      })
      .from(changelog)
      .where(and(eq(changelog.entity_type, "species"), gt(changelog.version, since)))
      .orderBy(asc(changelog.version), asc(changelog.change_id))
      .limit(CHANGELOG_PAGE);

    const last = rows.at(-1);
    if (!last) {
      return { species_en: [], species_tet: [], deleted_species_ids: [], latest_version: since };
    }

    const operations = new Map(rows.map((row) => [row.entity_id, row.operation]));
    const bulk = operations.has(null);
    if (bulk || operations.size > INCREMENTAL_SYNC_LIMIT || rows.length >= CHANGELOG_PAGE) {
      return {
        force_bundle: true,
        reason: bulk ? "bulk_change" : "too_many_changes",
        latest_version: since,
      };
    }

    const ids = [...operations.keys()].filter((id) => id !== null);
    const changed = ids.filter((id) => operations.get(id) !== "DELETE");
    const [en, tet] = changed.length
      ? await Promise.all([
          tx.select().from(species_en).where(inArray(species_en.species_id, changed)),
          tx.select().from(species_tet).where(inArray(species_tet.species_id, changed)),
        ])
      : [[], []];
    const live = new Set([...en, ...tet].map((row) => row.species_id));
    return {
      latest_version: last.version,
      species_en: en,
      species_tet: tet,
      deleted_species_ids: ids.filter((id) => !live.has(id)).sort((a, b) => a - b),
    };
  });
