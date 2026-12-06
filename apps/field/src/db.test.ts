import { describe, expect, it } from "vitest";
import {
  applyIncremental,
  clearOfflineData,
  deletePhotos,
  isStorageFull,
  markSynced,
  putPhoto,
  readMedia,
  readPhoto,
  readPhotoFailures,
  readPhotoVersions,
  readSpecies,
  readSyncMeta,
  saveBundle,
  savePhotoFailures,
} from "./db.ts";
import { bundle, freshDb, media, species } from "./test-fixtures.ts";

const AT = "2026-12-04T00:00:00.000Z";
const LATER = "2026-12-05T00:00:00.000Z";

const photo = (media_id: number) => ({ media_id, storage_version: 1, blob: new Blob(["file"]) });

const ids = (rows: { species_id: number }[]) => rows.map((row) => row.species_id);

describe("saveBundle", () => {
  it("stores both languages, the media rows and the version", async () => {
    const db = await freshDb();
    await saveBundle(db, bundle({ version: 4, media: [media(7)] }), AT);
    expect(ids(await readSpecies(db, "en"))).toEqual([1, 2]);
    expect(ids(await readSpecies(db, "tet"))).toEqual([1, 2]);
    expect(await readMedia(db)).toEqual([media(7)]);
    expect(await readSyncMeta(db)).toEqual({ version: 4, syncedAt: AT });
  });

  it("replaces the rows from the bundle before", async () => {
    const db = await freshDb();
    await saveBundle(db, bundle({ media: [media(7)] }), AT);
    await saveBundle(db, bundle({ species_en: [species(3)], species_tet: [species(3)] }), LATER);
    expect(ids(await readSpecies(db, "en"))).toEqual([3]);
    expect(await readMedia(db)).toEqual([]);
  });

  it("keeps the old data when a row cannot be saved", async () => {
    const db = await freshDb();
    await saveBundle(db, bundle(), AT);
    const broken = bundle({ version: 2, media: [{ ...media(7), media_id: undefined as never }] });
    await expect(saveBundle(db, broken, LATER)).rejects.toThrow();
    expect(ids(await readSpecies(db, "en"))).toEqual([1, 2]);
    expect(await readSyncMeta(db)).toEqual({ version: 1, syncedAt: AT });
  });
});

describe("applyIncremental", () => {
  it("replaces changed species and removes deleted ones with their media", async () => {
    const db = await freshDb();
    await saveBundle(db, bundle({ media: [media(7), media(8, { species_id: 2 })] }), AT);
    await applyIncremental(
      db,
      {
        version: 2,
        species_en: [species(1, "Renamed")],
        species_tet: [species(1, "Naran foun")],
        deletedSpeciesIds: [2],
      },
      LATER,
    );
    expect((await readSpecies(db, "en")).map((s) => s.common_name)).toEqual(["Renamed"]);
    expect((await readSpecies(db, "tet")).map((s) => s.common_name)).toEqual(["Naran foun"]);
    expect(await readMedia(db)).toEqual([media(7)]);
    expect(await readSyncMeta(db)).toEqual({ version: 2, syncedAt: LATER });
  });
});

describe("markSynced", () => {
  it("moves the time and keeps the version", async () => {
    const db = await freshDb();
    await saveBundle(db, bundle({ version: 4 }), AT);
    await markSynced(db, LATER);
    expect(await readSyncMeta(db)).toEqual({ version: 4, syncedAt: LATER });
  });

  it("does nothing before the first sync", async () => {
    const db = await freshDb();
    await markSynced(db, AT);
    expect(await readSyncMeta(db)).toBeUndefined();
  });
});

describe("photos", () => {
  it("stores a file and reports its version", async () => {
    const db = await freshDb();
    await putPhoto(db, photo(7));
    expect(await (await readPhoto(db, 7))?.blob.text()).toBe("file");
    expect(await readPhotoVersions(db)).toEqual(new Map([[7, 1]]));
  });

  it("deletes only the files named", async () => {
    const db = await freshDb();
    await putPhoto(db, photo(7));
    await putPhoto(db, photo(8));
    await deletePhotos(db, [7]);
    expect([...(await readPhotoVersions(db)).keys()]).toEqual([8]);
  });

  it("remembers the photos that failed", async () => {
    const db = await freshDb();
    expect(await readPhotoFailures(db)).toEqual({});
    const failures = { 7: { storage_version: 1, attempts: 2, retryAt: 500 } };
    await savePhotoFailures(db, failures);
    expect(await readPhotoFailures(db)).toEqual(failures);
  });
});

describe("clearOfflineData", () => {
  it("removes everything, so the next sync starts over", async () => {
    const db = await freshDb();
    await saveBundle(db, bundle({ media: [media(7)] }), AT);
    await putPhoto(db, photo(7));
    await savePhotoFailures(db, { 8: { storage_version: 1, attempts: 1, retryAt: 0 } });
    await clearOfflineData(db);
    expect(await readSpecies(db, "en")).toEqual([]);
    expect(await readSpecies(db, "tet")).toEqual([]);
    expect(await readMedia(db)).toEqual([]);
    expect(await readPhotoVersions(db)).toEqual(new Map());
    expect(await readPhotoFailures(db)).toEqual({});
    expect(await readSyncMeta(db)).toBeUndefined();
  });
});

describe("isStorageFull", () => {
  it("is true only for a full device", () => {
    expect(isStorageFull(new DOMException("full", "QuotaExceededError"))).toBe(true);
    expect(isStorageFull(new DOMException("gone", "AbortError"))).toBe(false);
    expect(isStorageFull(new Error("QuotaExceededError"))).toBe(false);
  });
});
