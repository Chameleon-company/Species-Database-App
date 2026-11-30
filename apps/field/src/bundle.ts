/** A species row as `/api/bundle` returns it. Rows carry more columns than these; they are kept. */
export type Species = {
  species_id: number;
  scientific_name: string;
  common_name: string;
  [column: string]: unknown;
};

export type Media = {
  media_id: number;
  species_id: number;
  media_type: string | null;
  download_link: string;
  alt_text: string | null;
  /** Starts at 1 and goes up whenever the file behind `download_link` changes. */
  storage_version: number;
};

export type Bundle = {
  version: number;
  species_en: Species[];
  species_tet: Species[];
  media: Media[];
};

/** `/api/bundle`, or nothing new when the server answers 304 to a stored ETag. */
export type BundleResult =
  | { status: "not-modified" }
  | { status: "ok"; bundle: Bundle; etag: string | undefined };

/**
 * The `/api/species/changes` answer. `forceBundle` is true unless the server says the change is
 * small enough for `/api/species/incremental`, so an unknown answer falls back to the bundle.
 */
export type Changes = { upToDate: boolean; forceBundle: boolean };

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

async function getJson<T>(url: string, path: string, fetchFn: typeof fetch) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`);
  return (await res.json()) as T;
}

/**
 * GETs `${apiBase}/api/bundle`. Rejects when `apiBase` is empty, and with the HTTP status when
 * the response is not OK.
 */
export async function fetchBundle(
  apiBase: string | undefined,
  etag?: string,
  fetchFn: typeof fetch = fetch,
): Promise<BundleResult> {
  const path = "/api/bundle";
  const url = apiUrl(apiBase, path);
  const res = await (etag ? fetchFn(url, { headers: { "If-None-Match": etag } }) : fetchFn(url));
  if (etag && res.status === 304) return { status: "not-modified" };
  if (!res.ok) throw new Error(`GET ${path} failed with ${res.status}`);
  const body = (await res.json()) as Partial<Bundle>;
  if (typeof body.version !== "number") throw new Error("GET /api/bundle returned no version");
  return {
    status: "ok",
    etag: res.headers.get("ETag") ?? undefined,
    bundle: {
      version: body.version,
      species_en: body.species_en ?? [],
      species_tet: body.species_tet ?? [],
      media: body.media ?? [],
    },
  };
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
  const body = await getJson<{ up_to_date?: boolean; force_bundle?: boolean }>(url, path, fetchFn);
  return { upToDate: body.up_to_date === true, forceBundle: body.force_bundle !== false };
}

/**
 * GETs `${apiBase}/api/species/incremental?since_version=<sinceVersion>`: the current rows of
 * the species that changed, and the ids of the ones that were deleted. It does not report media
 * changes, so ask `fetchChanges` first. Returns `forceBundle` when the server says too much
 * changed.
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
  return {
    forceBundle: false,
    version: body.latest_version,
    species_en: body.species_en ?? [],
    species_tet: body.species_tet ?? [],
    deletedSpeciesIds: body.deleted_species_ids ?? [],
  };
}
