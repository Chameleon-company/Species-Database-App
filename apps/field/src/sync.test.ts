import { afterEach, describe, expect, it, vi } from "vitest";
import {
  putPhoto,
  readPhoto,
  readPhotoVersions,
  readSpecies,
  readSyncMeta,
  saveBundle,
} from "./db.ts";
import { PHOTO_RETRY_DELAYS_MS, cachePhotos, syncOnce } from "./sync.ts";
import { bundle, freshDb, media, photoUrl, species } from "./test-fixtures.ts";

const API = "http://api.test";
const BEFORE = "2026-12-04T00:00:00.000Z";
const NOW = "2026-12-05T00:00:00.000Z";
const [FIRST, SECOND] = PHOTO_RETRY_DELAYS_MS as [number, number];

/** A fake server. Answers by path for the API and by full address for files. */
const server = (routes: Record<string, () => Response>) => {
  const requests: string[] = [];
  const fetchFn = async (url: string) => {
    const { origin, pathname } = new URL(url);
    const key = origin === API ? pathname : url;
    requests.push(key);
    const route = routes[key];
    if (!route) throw new TypeError(`no answer from ${key}`);
    return route();
  };
  return { requests, fetchFn: fetchFn as typeof fetch };
};

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status });
const file =
  (content: string, status = 200) =>
  () =>
    new Response(content, { status });

const sync = (db: IDBDatabase, fetchFn: typeof fetch, onData?: () => void) =>
  syncOnce({ db, apiBase: API, fetchFn, now: () => NOW, onData });

const storedDb = async (over: Parameters<typeof bundle>[0] = {}) => {
  const db = await freshDb();
  await saveBundle(db, bundle(over), BEFORE);
  return db;
};

const names = async (db: IDBDatabase) => (await readSpecies(db, "en")).map((s) => s.common_name);

const changed = { up_to_date: false, force_bundle: false, latest_version: 2 };
const increment = {
  latest_version: 2,
  species_en: [species(1, "Renamed")],
  species_tet: [species(1)],
  deleted_species_ids: [],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("syncOnce", () => {
  it("downloads the bundle on the first launch", async () => {
    const db = await freshDb();
    const { requests, fetchFn } = server({ "/api/bundle": json(bundle({ version: 3 })) });
    expect(await sync(db, fetchFn)).toMatchObject({ updated: true, version: 3 });
    expect(requests).toEqual(["/api/bundle"]);
    expect(await readSyncMeta(db)).toEqual({ version: 3, syncedAt: NOW });
  });

  it("only checks for changes when nothing is new", async () => {
    const db = await storedDb();
    const onData = vi.fn();
    const { requests, fetchFn } = server({
      "/api/species/changes": json({ up_to_date: true, latest_version: 1 }),
    });
    expect(await sync(db, fetchFn, onData)).toMatchObject({ updated: false, version: 1 });
    expect(requests).toEqual(["/api/species/changes"]);
    expect(onData).not.toHaveBeenCalled();
    expect(await readSyncMeta(db)).toEqual({ version: 1, syncedAt: NOW });
  });

  it("applies a small change without the bundle", async () => {
    const db = await storedDb();
    const { requests, fetchFn } = server({
      "/api/species/changes": json(changed),
      "/api/species/incremental": json(increment),
    });
    expect(await sync(db, fetchFn)).toMatchObject({ updated: true, version: 2 });
    expect(requests).toEqual(["/api/species/changes", "/api/species/incremental"]);
    expect(await names(db)).toEqual(["Renamed", "Common 2"]);
  });

  it("downloads the bundle when the server asks for it", async () => {
    const db = await storedDb();
    const { requests, fetchFn } = server({
      "/api/species/changes": json({ ...changed, force_bundle: true }),
      "/api/bundle": json(bundle({ version: 2 })),
    });
    await sync(db, fetchFn);
    expect(requests).toEqual(["/api/species/changes", "/api/bundle"]);
  });

  it("downloads the bundle when the version moves during the sync", async () => {
    const db = await storedDb();
    const { requests, fetchFn } = server({
      "/api/species/changes": json(changed),
      "/api/species/incremental": json({ ...increment, latest_version: 3 }),
      "/api/bundle": json(bundle({ version: 3 })),
    });
    expect(await sync(db, fetchFn)).toMatchObject({ version: 3 });
    expect(requests[requests.length - 1]).toBe("/api/bundle");
  });

  it("keeps the old data when the server fails", async () => {
    const db = await storedDb();
    const { fetchFn } = server({ "/api/species/changes": json({}, 503) });
    await expect(sync(db, fetchFn)).rejects.toThrow("failed with 503");
    expect(await names(db)).toEqual(["Common 1", "Common 2"]);
    expect(await readSyncMeta(db)).toEqual({ version: 1, syncedAt: BEFORE });
  });

  it("reports the new species before any photo is requested", async () => {
    const db = await freshDb();
    const { requests, fetchFn } = server({
      "/api/bundle": json(bundle({ media: [media(7)] })),
      [photoUrl(7)]: file("photo"),
    });
    let requestsAtData: string[] = [];
    await sync(db, fetchFn, () => {
      requestsAtData = [...requests];
    });
    expect(requestsAtData).toEqual(["/api/bundle"]);
    expect(requests).toEqual(["/api/bundle", photoUrl(7)]);
  });
});

describe("cachePhotos", () => {
  it("downloads each photo once, and no videos", async () => {
    const db = await storedDb({ media: [media(7), media(8, { media_type: "video" })] });
    const { requests, fetchFn } = server({ [photoUrl(7)]: file("photo") });
    expect(await cachePhotos(db, fetchFn, 0)).toEqual({ failed: 0, storageFull: false });
    await cachePhotos(db, fetchFn, 0);
    expect(requests).toEqual([photoUrl(7)]);
    expect(await (await readPhoto(db, 7))?.blob.text()).toBe("photo");
  });

  it("downloads a photo again when its storage_version changes", async () => {
    const db = await storedDb({ media: [media(7, { storage_version: 2 })] });
    await putPhoto(db, { media_id: 7, storage_version: 1, blob: new Blob(["old"]) });
    await cachePhotos(db, server({ [photoUrl(7)]: file("new") }).fetchFn, 0);
    expect(await (await readPhoto(db, 7))?.blob.text()).toBe("new");
  });

  it("keeps the old file when the new one fails", async () => {
    const db = await storedDb({ media: [media(7, { storage_version: 2 })] });
    await putPhoto(db, { media_id: 7, storage_version: 1, blob: new Blob(["old"]) });
    await cachePhotos(db, server({ [photoUrl(7)]: file("", 404) }).fetchFn, 0);
    expect(await (await readPhoto(db, 7))?.blob.text()).toBe("old");
  });

  it("removes photos whose media row is gone", async () => {
    const db = await storedDb();
    await putPhoto(db, { media_id: 7, storage_version: 1, blob: new Blob(["old"]) });
    await cachePhotos(db, server({}).fetchFn, 0);
    expect(await readPhotoVersions(db)).toEqual(new Map());
  });

  it("waits longer each time the server will not give a photo", async () => {
    const db = await storedDb({ media: [media(7)] });
    const { requests, fetchFn } = server({ [photoUrl(7)]: file("", 404) });
    const requestsAt = async (now: number) => {
      expect((await cachePhotos(db, fetchFn, now)).failed).toBe(1);
      return requests.length;
    };
    expect(await requestsAt(0)).toBe(1);
    expect(await requestsAt(FIRST - 1)).toBe(1);
    expect(await requestsAt(FIRST)).toBe(2);
    expect(await requestsAt(FIRST + SECOND - 1)).toBe(2);
    expect(await requestsAt(FIRST + SECOND)).toBe(3);
  });

  it("treats an empty file as a failure", async () => {
    const db = await storedDb({ media: [media(7)] });
    const { requests, fetchFn } = server({ [photoUrl(7)]: file("") });
    await cachePhotos(db, fetchFn, 0);
    await cachePhotos(db, fetchFn, 0);
    expect(requests).toHaveLength(1);
    expect(await readPhotoVersions(db)).toEqual(new Map());
  });

  it("tries again straight away when there was no answer", async () => {
    const db = await storedDb({ media: [media(7)] });
    const { requests, fetchFn } = server({});
    await cachePhotos(db, fetchFn, 0);
    await cachePhotos(db, fetchFn, 0);
    expect(requests).toHaveLength(2);
  });

  it("stops waiting when the photo gets a new storage_version", async () => {
    const db = await storedDb({ media: [media(7)] });
    const { requests, fetchFn } = server({ [photoUrl(7)]: file("", 404) });
    await cachePhotos(db, fetchFn, 0);
    await saveBundle(db, bundle({ media: [media(7, { storage_version: 2 })] }), NOW);
    await cachePhotos(db, fetchFn, 0);
    expect(requests).toHaveLength(2);
  });

  it("stops downloading when the device is full", async () => {
    const db = await storedDb({ media: [media(7), media(8)] });
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, "transaction").mockImplementation((stores, mode, options) => {
      if (stores === "photos" && mode === "readwrite")
        throw new DOMException("full", "QuotaExceededError");
      return transaction(stores, mode, options);
    });
    const { requests, fetchFn } = server({
      [photoUrl(7)]: file("photo"),
      [photoUrl(8)]: file("photo"),
    });
    expect(await cachePhotos(db, fetchFn, 0)).toEqual({ failed: 2, storageFull: true });
    expect(requests).toEqual([photoUrl(7)]);
  });
});
