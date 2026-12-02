import type { Bundle } from "@sda/shared/bundle";
import type { Species } from "@sda/shared/species";

/**
 * The `/api/species/changes` answer. `forceBundle` is true unless the server says the change is
 * small enough for `/api/species/incremental`, so an unknown answer falls back to the bundle.
 */
export type Changes = { upToDate: boolean; forceBundle: boolean; latestVersion: number };

/** The `/api/species/incremental` answer. */
export type Incremental =
  | { forceBundle: true }
  | {
      forceBundle: false;
      version: number;
      species_en: Species[];
      species_tet: Species[];
      deletedSpeciesIds: number[];
    };

const apiUrl = (apiBase: string | undefined, path: string) => {
  if (!apiBase) throw new Error("VITE_API_BASE is not set");
  return `${apiBase.replace(/\/+$/, "")}${path}`;
};

const API_TIMEOUT_MS = 30_000;

async function getJson<T>(url: string, path: string, fetchFn: typeof fetch) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(API_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`);
  return (await res.json()) as T;
}

/**
 * GETs `${apiBase}/api/bundle`. Rejects when `apiBase` is empty, with the HTTP status when the
 * response is not OK, and when the answer has no version or is missing a list.
 */
export async function fetchBundle(
  apiBase: string | undefined,
  init?: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<Bundle> {
  const path = "/api/bundle";
  const res = await fetchFn(apiUrl(apiBase, path), { 
    signal: AbortSignal.timeout(API_TIMEOUT_MS), 
    ...init 
  });
  
  if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`);
  const body = (await res.json()) as Partial<Bundle>;
  if (typeof body.version !== "number") throw new Error("GET /api/bundle returned no version");

  const { species_en, species_tet, media } = body;
  if (!Array.isArray(species_en) || !Array.isArray(species_tet) || !Array.isArray(media))
    throw new Error("GET /api/bundle is missing a list");
  return { version: body.version, species_en, species_tet, media };
}

/**
 * GETs `${apiBase}/api/species/changes?since_version=<sinceVersion>`. The server counts species
 * and media changes only, so `upToDate` stays true after a change to anything else. A media
 * change always comes back with `forceBundle`.
 */
export async function fetchChanges(
  apiBase: string | undefined,
  sinceVersion: number,
  fetchFn: typeof fetch = fetch,
): Promise<Changes> {
  const path = "/api/species/changes";
  const url = `${apiUrl(apiBase, path)}?since_version=${encodeURIComponent(sinceVersion)}`;
  const body = await getJson<{ 
    up_to_date?: boolean; 
    force_bundle?: boolean; 
    latest_version?: number }>(url, path, fetchFn);
  if (typeof body.latest_version !== "number")
    throw new Error("GET /api/species/changes returned no latest_version");
  return {
    upToDate: body.up_to_date === true,
    forceBundle: body.force_bundle !== false,
    latestVersion: body.latest_version,
  };
}

/**
 * GETs `${apiBase}/api/species/incremental?since_version=<sinceVersion>`: the current rows of
 * the species that changed, and the ids of the ones that were deleted. It does not report media
 * changes, so ask `fetchChanges` first. Returns `forceBundle` when the server says too much
 * changed. Rejects when the answer has no version or is missing a list.
 */
export async function fetchIncremental(
  apiBase: string | undefined,
  sinceVersion: number,
  fetchFn: typeof fetch = fetch,
): Promise<Incremental> {
  const path = "/api/species/incremental";
  const url = `${apiUrl(apiBase, path)}?since_version=${encodeURIComponent(sinceVersion)}`;
  const body = await getJson<{
    force_bundle?: boolean;
    latest_version?: number;
    species_en?: Species[];
    species_tet?: Species[];
    deleted_species_ids?: number[];
  }>(url, path, fetchFn);
  if (body.force_bundle === true) return { forceBundle: true };
  if (typeof body.latest_version !== "number")
    throw new Error("GET /api/species/incremental returned no latest_version");
  const { species_en, species_tet, deleted_species_ids } = body;
  if (
    !Array.isArray(species_en) ||
    !Array.isArray(species_tet) ||
    !Array.isArray(deleted_species_ids)
  )
    throw new Error("GET /api/species/incremental is missing a list");
  return {
    forceBundle: false,
    version: body.latest_version,
    species_en,
    species_tet,
    deletedSpeciesIds: deleted_species_ids,
  };
}
