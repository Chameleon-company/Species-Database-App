import type { Bundle } from "@sda/shared/bundle";
import type { Media } from "@sda/shared/media";
import type { Species } from "@sda/shared/species";

/**
 * Stores:
 * - `species`: key `[language, species_id]`, index `language`. Each row is a bundle row plus
 *   `language` ("en" or "tet").
 * - `media`: key `media_id`. The bundle's media rows.
 * - `photos`: key `media_id`. A cached file with the `storage_version` it was downloaded at.
 * - `meta`: key `key`. Row `sync` has the data version and the last sync time. Row
 *   `photoFailures` has the photos the server would not give.
 */
export const DB_NAME = "fini_field";
const DB_VERSION = 1;

export type Language = "en" | "tet";
export type StoredSpecies = Species & { language: Language };
export type Photo = { media_id: number; storage_version: number; blob: Blob };
export type SyncMeta = { version: number; syncedAt: string };
export type PhotoFailure = { storage_version: number; attempts: number; retryAt: number };
/** By `media_id`. */
export type PhotoFailures = Record<number, PhotoFailure>;

const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const complete = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });

/** Opens the database, creating the stores on first use. */
export function openDb(factory: IDBFactory = indexedDB, name = DB_NAME): Promise<IDBDatabase> {
  const req = factory.open(name, DB_VERSION);
  req.onupgradeneeded = () => {
    const db = req.result;
    const species = db.createObjectStore("species", { keyPath: ["language", "species_id"] });
    species.createIndex("language", "language");
    db.createObjectStore("media", { keyPath: "media_id" });
    db.createObjectStore("photos", { keyPath: "media_id" });
    db.createObjectStore("meta", { keyPath: "key" });
  };
  return request(req).then((db) => {
    // Let a newer version of the app upgrade the schema instead of blocking it.
    db.onversionchange = () => db.close();
    return db;
  });
}

/** True when a write failed because the device has no room left. */
export const isStorageFull = (error: unknown) =>
  error instanceof DOMException && error.name === "QuotaExceededError";

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}

/**
 * Runs `write` in one read-write transaction over `stores`. If `write` throws, the transaction
 * aborts, so nothing it did is kept. A put that throws (a row with no key, say) does not abort
 * the transaction by itself, and an earlier `clear` or `delete` would still commit.
 */
async function writeAtomically(
  db: IDBDatabase,
  stores: string[],
  write: (tx: IDBTransaction) => void,
) {
  const tx = db.transaction(stores, "readwrite");
  const done = complete(tx);
  try {
    write(tx);
  } catch (error) {
    done.catch(() => {});
    tx.abort();
    throw error;
  }
  await done;
}

/**
 * Replaces every species and media row with the bundle's, and records its version, in one
 * transaction. If anything fails, the previous data stays exactly as it was.
 */
export async function saveBundle(db: IDBDatabase, bundle: Bundle, syncedAt: string) {
  await writeAtomically(db, ["species", "media", "meta"], (tx) => {
    const species = tx.objectStore("species");
    const media = tx.objectStore("media");
    species.clear();
    media.clear();
    bundle.species_en.forEach((row) => species.put({ ...row, language: "en" }));
    bundle.species_tet.forEach((row) => species.put({ ...row, language: "tet" }));
    bundle.media.forEach((row) => media.put(row));
    tx.objectStore("meta").put({ key: "sync", version: bundle.version, syncedAt });
  });
}

export async function clearOfflineData(db: IDBDatabase) {
  await writeAtomically(db, ["species", "media", "photos", "meta"], (tx) => {
    tx.objectStore("species").clear();
    tx.objectStore("media").clear();
    tx.objectStore("photos").clear();
    tx.objectStore("meta").clear();
  });
}

export type IncrementalChange = {
  version: number;
  species_en: Species[];
  species_tet: Species[];
  deletedSpeciesIds: number[];
};

export async function applyIncremental(
  db: IDBDatabase,
  change: IncrementalChange,
  syncedAt: string,
) {
  await writeAtomically(db, ["species", "media", "meta"], (tx) => {
    const species = tx.objectStore("species");
    const replaced = [...change.species_en, ...change.species_tet].map((row) => row.species_id);
    for (const id of [...replaced, ...change.deletedSpeciesIds]) {
      species.delete(["en", id]);
      species.delete(["tet", id]);
    }
    change.species_en.forEach((row) => species.put({ ...row, language: "en" }));
    change.species_tet.forEach((row) => species.put({ ...row, language: "tet" }));

    const deleted = new Set(change.deletedSpeciesIds);
    if (deleted.size > 0) {
      const cursorReq = tx.objectStore("media").openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        if (deleted.has((cursor.value as Media).species_id)) cursor.delete();
        cursor.continue();
      };
    }
    tx.objectStore("meta").put({ key: "sync", version: change.version, syncedAt });
  });
}

export async function readSyncMeta(db: IDBDatabase): Promise<SyncMeta | undefined> {
  const tx = db.transaction("meta", "readonly");
  const row = await request<SyncMeta | undefined>(tx.objectStore("meta").get("sync"));
  return row && { version: row.version, syncedAt: row.syncedAt };
}

/** Records a successful check that found nothing new. Does nothing before the first sync. */
export async function markSynced(db: IDBDatabase, syncedAt: string) {
  const tx = db.transaction("meta", "readwrite");
  const done = complete(tx);
  const store = tx.objectStore("meta");
  const get = store.get("sync");
  // Put from the callback, not after an await, so the transaction is still active.
  get.onsuccess = () => {
    if (get.result) store.put({ ...get.result, syncedAt });
  };
  await done;
}

export async function readSpecies(db: IDBDatabase, language: Language) {
  const tx = db.transaction("species", "readonly");
  const index = tx.objectStore("species").index("language");
  return request<StoredSpecies[]>(index.getAll(language));
}

export async function readMedia(db: IDBDatabase) {
  const tx = db.transaction("media", "readonly");
  return request<Media[]>(tx.objectStore("media").getAll());
}

export async function readPhoto(db: IDBDatabase, mediaId: number) {
  const tx = db.transaction("photos", "readonly");
  return request<Photo | undefined>(tx.objectStore("photos").get(mediaId));
}

/** The `storage_version` of every cached photo, by `media_id`. */
export async function readPhotoVersions(db: IDBDatabase) {
  const tx = db.transaction("photos", "readonly");
  const versions = new Map<number, number>();
  const cursorReq = tx.objectStore("photos").openCursor();
  await new Promise<void>((resolve, reject) => {
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return resolve();
      const photo = cursor.value as Photo;
      versions.set(photo.media_id, photo.storage_version);
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
  return versions;
}

export async function putPhoto(db: IDBDatabase, photo: Photo) {
  const tx = db.transaction("photos", "readwrite");
  const done = complete(tx);
  tx.objectStore("photos").put(photo);
  await done;
}

export async function readPhotoFailures(db: IDBDatabase): Promise<PhotoFailures> {
  const tx = db.transaction("meta", "readonly");
  const row = await request<{ failures: PhotoFailures } | undefined>(
    tx.objectStore("meta").get("photoFailures"),
  );
  return row?.failures ?? {};
}

export async function savePhotoFailures(db: IDBDatabase, failures: PhotoFailures) {
  const tx = db.transaction("meta", "readwrite");
  const done = complete(tx);
  tx.objectStore("meta").put({ key: "photoFailures", failures });
  await done;
}

export async function deletePhotos(db: IDBDatabase, mediaIds: number[]) {
  if (mediaIds.length === 0) return;
  const tx = db.transaction("photos", "readwrite");
  const done = complete(tx);
  const store = tx.objectStore("photos");
  mediaIds.forEach((id) => store.delete(id));
  await done;
}
