import type { Db } from "./db.ts";
import { readBundle, readVersion } from "./sync.ts";

/** A bundle already turned into JSON, with the changelog version it was read at. */
export type CachedBundle = { version: number; json: string };

/** The `ETag` of the bundle at `version`. It is weak, because a proxy may compress the body. */
export const bundleEtag = (version: number) => `W/"v${version}"`;

/**
 * Whether an `If-None-Match` value lists `etag`. A weak and a strong tag with the same text match
 * each other, which is the rule for a GET (RFC 9110, section 13.1.2). `*` matches any tag.
 */
export function matchesEtag(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const text = (tag: string) => tag.trim().replace(/^W\//, "");
  return header.trim() === "*" || header.split(",").some((tag) => text(tag) === text(etag));
}

/**
 * Keeps the newest bundle in memory (SDA-B10). It never holds more than one: a new changelog
 * version replaces the old bundle, so the memory used stays at the size of one bundle.
 *
 * A request costs one `max(version)` query. Only a version the cache has not seen reads all three
 * tables. Every change to species or media raises the version in the same transaction as the
 * change (SDA-A12), so the cache cannot serve a bundle without a change that has committed.
 */
export function createBundleCache(
  db: Db,
  // Only tests pass another reader, to control which read finishes first.
  read: (db: Db) => Promise<{ version: number }> = readBundle,
) {
  let cached: CachedBundle | null = null;
  // The read in progress. Requests that arrive during it wait for it, so a burst of requests
  // after a change reads the tables once, not once per request.
  let loading: Promise<CachedBundle> | null = null;

  const load = async (): Promise<CachedBundle> => {
    const bundle = await read(db);
    // `readBundle` takes its version and its rows from one snapshot, so they always agree.
    const entry = { version: bundle.version, json: JSON.stringify(bundle) };
    // Two reads can overlap (the re-read in `get` runs beside a shared one), and the older one
    // can finish last. Never replace a newer bundle with an older one. The caller still gets
    // the entry it read, which is what it asked for.
    if (!cached || entry.version >= cached.version) cached = entry;
    return entry;
  };

  return {
    /** The latest changelog version, from one small query. */
    version: () => readVersion(db),

    /** A bundle at `version` or newer. */
    async get(version: number): Promise<CachedBundle> {
      if (cached?.version === version) return cached;
      loading ??= load().finally(() => {
        loading = null;
      });
      const entry = await loading;
      // A read that started before `version` committed can be older. Read again, alone.
      return entry.version >= version ? entry : load();
    },
  };
}
