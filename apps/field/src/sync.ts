import { fetchBundle, fetchChanges, fetchIncremental } from "./bundle.ts";
import {
  type PhotoFailures,
  applyIncremental,
  deletePhotos,
  markSynced,
  putPhoto,
  readMedia,
  readPhotoFailures,
  readPhotoVersions,
  readSyncMeta,
  saveBundle,
  savePhotoFailures,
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

  const photosFailed = await cachePhotos(db, fetchFn, Date.parse(syncedAt));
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

/** Long, because some photos are many megabytes and connections can be slow. */
const PHOTO_TIMEOUT_MS = 5 * 60_000;

/** How long to leave a photo the server would not give. The last delay repeats. */
export const PHOTO_RETRY_DELAYS_MS = [10 * 60_000, 60 * 60_000, 24 * 60 * 60_000];

/**
 * Downloads every photo that is not cached, or whose `storage_version` differs from the cached
 * copy, and drops cached photos whose media row is gone. A cached photo is replaced only after
 * its new file has downloaded, so a failure keeps the old file. Downloads run one at a time to
 * go easy on slow connections.
 *
 * A photo the server answers with an error or an empty file is left alone for longer each time,
 * until its `storage_version` changes. A request that gets no answer is not counted, because the
 * phone may just be offline. `failed` counts every photo still missing, waiting ones included.
 */
export async function cachePhotos(
  db: IDBDatabase,
  fetchFn: typeof fetch = fetch,
  now = Date.now(),
) {
  const photos = (await readMedia(db)).filter((m) => isPhoto(m.media_type) && m.download_link);
  const cached = await readPhotoVersions(db);
  const previous = await readPhotoFailures(db);
  const failures: PhotoFailures = {};

  const wanted = new Set(photos.map((m) => m.media_id));
  await deletePhotos(
    db,
    [...cached.keys()].filter((id) => !wanted.has(id)),
  );

  let storageFull = false;
  let failed = 0;
  for (const media of photos) {
    const { media_id: id, storage_version } = media;
    if (cached.get(id) === storage_version) continue;
    // A new file gets a fresh start.
    const earlier = previous[id]?.storage_version === storage_version ? previous[id] : undefined;
    if (earlier) failures[id] = earlier;
    if (storageFull || (earlier && now < earlier.retryAt)) {
      failed += 1;
      continue;
    }
    try {
      const res = await fetchFn(media.download_link, {
        signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
      });
      const blob = res.ok ? await res.blob() : undefined;
      if (!blob || blob.size === 0) {
        const attempts = (earlier?.attempts ?? 0) + 1;
        const step = Math.min(attempts, PHOTO_RETRY_DELAYS_MS.length) - 1;
        failures[id] = { storage_version, attempts, retryAt: now + PHOTO_RETRY_DELAYS_MS[step]! };
        failed += 1;
        continue;
      }
      await putPhoto(db, { media_id: id, storage_version, blob });
      delete failures[id];
    } catch (error) {
      failed += 1;
      // Every later photo would download and then fail to save too.
      if (isStorageFull(error)) storageFull = true;
    }
  }
  // A full phone has no room for this either, and nothing is lost by trying those photos again.
  if (!storageFull) await savePhotoFailures(db, failures);
  return { failed, storageFull };
}
