import { sql } from "drizzle-orm";
import type { Db } from "./db.ts";

/**
 * The triggers that write the changelog row and the next version when species or media change
 * (migration 004, SDA-A12) or a model release changes (migration 005, SDA-B21). The
 * `/api/bundle` cache (SDA-B10) trusts the changelog version, so a database without these
 * triggers would serve a stale bundle for ever.
 */
export const SYNC_TRIGGERS = [
  "species_en_sync_change",
  "species_en_sync_truncate",
  "species_tet_sync_change",
  "species_tet_sync_truncate",
  "media_sync_change",
  "media_sync_truncate",
  "model_releases_sync_change",
  "model_releases_sync_truncate",
] as const;

/**
 * The names in `SYNC_TRIGGERS` that are missing or disabled. An empty list means all of them work.
 * Same check as the pg_trigger count in the SDA-S05 checklist, one query, no table is read.
 * `tgenabled` is `O` (fires normally) or `A` (always). `D` is disabled and `R` fires only in a
 * replica session, which the API never is, so both count as not working.
 */
export async function missingSyncTriggers(db: Db): Promise<string[]> {
  const names = sql.join(
    SYNC_TRIGGERS.map((name) => sql`${name}`),
    sql`, `,
  );
  const rows = await db.execute<{ tgname: string }>(
    sql`select tgname from pg_trigger
        where not tgisinternal and tgenabled in ('O', 'A') and tgname in (${names})`,
  );
  const working = new Set(rows.map((row) => row.tgname));
  return SYNC_TRIGGERS.filter((name) => !working.has(name));
}
