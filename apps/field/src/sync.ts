import { fetchBundle, fetchChanges, fetchIncremental } from "./bundle.ts";
import {
  applyIncremental,
  deletePhotos,
  markSynced,
  putPhoto,
  readMedia,
  readPhotoVersions,
  readSyncMeta,
  saveBundle,
  isStorageFull,
} from "./db.ts";

export type SyncResult = {
  /** True when the stored species or media changed. */
  updated: boolean;
  version: number;
  syncedAt: string;
  /** Photos that are missing or out of date because their download failed. */
  photosFailed: number;
  /** True when the device ran out of room while saving photos. */
  storageFull: boolean;
};

type SyncOptions = {
  db: IDBDatabase;
  apiBase: string | undefined;
  fetchFn?: typeof fetch;
  now?: () => string;
  /** Called once the new species and media are stored, before any photo downloads. */
  onData?: () => void;
};

export async function syncOnce({
  db,
  apiBase,
  fetchFn = fetch,
  now = () => new Date().toISOString(),
  onData,
}: SyncOptions): Promise<SyncResult> {
  const meta = await readSyncMeta(db);
  const syncedAt = now();
  let updated = false;
  let version = meta?.version ?? 0;

  const downloadBundle = async () => {
    const bundle = await fetchBundle(apiBase, undefined, fetchFn);
    await saveBundle(db, bundle, syncedAt);
    updated = true;
    version = bundle.version;
  };

  if (!meta) {
    await downloadBundle();
  } else {
    const changes = await fetchChanges(apiBase, meta.version, fetchFn);
    if (changes.upToDate) {
      await markSynced(db, syncedAt);
    } else if (changes.forceBundle) {
      await downloadBundle();
    } else {
      const incremental = await fetchIncremental(apiBase, meta.version, fetchFn);
      if (incremental.forceBundle || incremental.version > changes.latestVersion) {
        await downloadBundle();
      } else {
        await applyIncremental(db, incremental, syncedAt);
        updated =
          incremental.species_en.length +
            incremental.species_tet.length +
            incremental.deletedSpeciesIds.length >
          0;
        version = incremental.version;
      }
    }
  }

  // Photos can take minutes on a slow connection, so the list must not wait for them.
  if (updated) onData?.();

  const photosFailed = await cachePhotos(db, fetchFn);
  return {
    updated,
    version,
    syncedAt,
    photosFailed: photosFailed.failed,
    storageFull: photosFailed.storageFull,
  };
}

/** Videos are left out until the app needs them offline. */
const isPhoto = (mediaType: string | null) => mediaType !== "video";

/**
 * Downloads every photo that is not cached, or whose `storage_version` differs from the cached
 * copy, and drops cached photos whose media row is gone. A cached photo is replaced only after
 * its new file has downloaded, so a failure keeps the old file. Downloads run one at a time to
 * go easy on slow connections. Returns the number of downloads that failed.
 */
export async function cachePhotos(db: IDBDatabase, fetchFn: typeof fetch = fetch) {
  const photos = (await readMedia(db)).filter((m) => isPhoto(m.media_type) && m.download_link);
  const cached = await readPhotoVersions(db);

  const wanted = new Set(photos.map((m) => m.media_id));
  await deletePhotos(
    db,
    [...cached.keys()].filter((id) => !wanted.has(id)),
  );

  let storageFull = false;
  let failed = 0;
  const PHOTO_TIMEOUT_MS = 5 * 60_000;
  for (const media of photos) {
    if (cached.get(media.media_id) === media.storage_version) continue;
    try {
      const res = await fetchFn(media.download_link, {
        signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Photo ${media.media_id} failed with ${res.status}`);
      const blob = await res.blob();
      if (blob.size === 0) throw new Error(`Photo ${media.media_id} is empty`);
      await putPhoto(db, {
        media_id: media.media_id,
        storage_version: media.storage_version,
        blob,
      });
    } catch (error) {
      failed += 1;
      if (isStorageFull(error)) {
        // Every later photo would download and then fail to save too.
        storageFull = true;
        break;
      }
    }
  }
  return { failed, storageFull };
}
