import type { Species } from "@sda/shared/species";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBundle, fetchChanges, fetchIncremental } from "./bundle.ts";

const API = "http://api.test";

const species = (species_id: number): Species => ({
  species_id,
  scientific_name: `Scientific ${species_id}`,
  common_name: `Common ${species_id}`,
  leaf_type: "Simple",
  fruit_type: "Drupe",
  definition: null,
  etymology: null,
  habitat: null,
  identification_character: null,
  phenology: null,
  seed_germination: null,
  pest: null,
});

const bundle = { version: 3, species_en: [species(4)], species_tet: [species(4)], media: [] };

/** A fake server that gives one answer, and remembers what it was asked. */
const server = (body: unknown, status = 200) => {
  const requests: { url: string; signal: AbortSignal | null | undefined }[] = [];
  const fetchFn = (url: string, init?: RequestInit) => {
    requests.push({ url, signal: init?.signal });
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return { requests, fetchFn: fetchFn as typeof fetch };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchBundle", () => {
  it("requests /api/bundle once, without a doubled slash", async () => {
    const { requests, fetchFn } = server(bundle);
    await fetchBundle(`${API}/`, undefined, fetchFn);
    expect(requests.map((r) => r.url)).toEqual([`${API}/api/bundle`]);
  });

  it("returns the version and every list", async () => {
    const { fetchFn } = server(bundle);
    expect(await fetchBundle(API, undefined, fetchFn)).toEqual(bundle);
  });

  it("accepts lists that are empty", async () => {
    const empty = { version: 1, species_en: [], species_tet: [], media: [] };
    const { fetchFn } = server(empty);
    expect(await fetchBundle(API, undefined, fetchFn)).toEqual(empty);
  });

  it.each(["species_en", "species_tet", "media"])("rejects an answer without %s", async (list) => {
    const { fetchFn } = server({ ...bundle, [list]: undefined });
    await expect(fetchBundle(API, undefined, fetchFn)).rejects.toThrow("is missing a list");
  });

  it("rejects an answer without a version", async () => {
    const { fetchFn } = server({ ...bundle, version: undefined });
    await expect(fetchBundle(API, undefined, fetchFn)).rejects.toThrow("returned no version");
  });

  it("rejects without a request when the API base is missing", async () => {
    const { requests, fetchFn } = server(bundle);
    await expect(fetchBundle(undefined, undefined, fetchFn)).rejects.toThrow(
      "VITE_API_BASE is not set",
    );
    expect(requests).toEqual([]);
  });

  it("rejects with the status when the response is not OK", async () => {
    const { fetchFn } = server({}, 503);
    await expect(fetchBundle(API, undefined, fetchFn)).rejects.toThrow(
      "GET /api/bundle failed with 503",
    );
  });
});

describe("fetchChanges", () => {
  it("sends the stored version", async () => {
    const { requests, fetchFn } = server({ latest_version: 5 });
    await fetchChanges(API, 5, fetchFn);
    expect(requests.map((r) => r.url)).toEqual([`${API}/api/species/changes?since_version=5`]);
  });

  it("returns the latest version", async () => {
    const { fetchFn } = server({ up_to_date: false, force_bundle: false, latest_version: 7 });
    expect(await fetchChanges(API, 5, fetchFn)).toEqual({
      upToDate: false,
      forceBundle: false,
      latestVersion: 7,
    });
  });

  it("asks for the bundle unless the server says the change is small", async () => {
    const { fetchFn } = server({ up_to_date: false, latest_version: 7 });
    expect((await fetchChanges(API, 5, fetchFn)).forceBundle).toBe(true);
  });

  it("rejects an answer without a latest version", async () => {
    const { fetchFn } = server({ up_to_date: true });
    await expect(fetchChanges(API, 5, fetchFn)).rejects.toThrow("returned no latest_version");
  });
});

describe("fetchIncremental", () => {
  const change = {
    latest_version: 7,
    species_en: [species(2)],
    species_tet: [species(2)],
    deleted_species_ids: [9],
  };

  it("returns the changed rows and the deleted ids", async () => {
    const { fetchFn } = server(change);
    expect(await fetchIncremental(API, 5, fetchFn)).toEqual({
      forceBundle: false,
      version: 7,
      species_en: [species(2)],
      species_tet: [species(2)],
      deletedSpeciesIds: [9],
    });
  });

  it("reports when the server asks for the full bundle", async () => {
    const { fetchFn } = server({ force_bundle: true });
    expect(await fetchIncremental(API, 5, fetchFn)).toEqual({ forceBundle: true });
  });

  it.each(["species_en", "species_tet", "deleted_species_ids"])(
    "rejects an answer without %s",
    async (list) => {
      const { fetchFn } = server({ ...change, [list]: undefined });
      await expect(fetchIncremental(API, 5, fetchFn)).rejects.toThrow("is missing a list");
    },
  );

  it("rejects an answer without a latest version", async () => {
    const { fetchFn } = server({ ...change, latest_version: undefined });
    await expect(fetchIncremental(API, 5, fetchFn)).rejects.toThrow("returned no latest_version");
  });
});

describe("timeouts", () => {
  it.each([
    ["the bundle", (f: typeof fetch) => fetchBundle(API, undefined, f), bundle],
    ["changes", (f: typeof fetch) => fetchChanges(API, 1, f), { latest_version: 1 }],
    ["incremental", (f: typeof fetch) => fetchIncremental(API, 1, f), { force_bundle: true }],
  ])("gives up on %s after 30 seconds", async (_name, call, body) => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { requests, fetchFn } = server(body);
    await call(fetchFn);
    expect(timeout).toHaveBeenCalledWith(30_000);
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
  });
});
