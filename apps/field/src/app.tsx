import { useEffect, useState } from "preact/hooks";
import { type StoredSpecies, openDb, readSpecies, readSyncMeta } from "./db.ts";
import { syncOnce } from "./sync.ts";
import { type SyncState, createSyncer } from "./syncer.ts";

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; species: StoredSpecies[] };

const byCommonName = (a: StoredSpecies, b: StoredSpecies) =>
  a.common_name.localeCompare(b.common_name);

const formatTime = (iso: string) => new Date(iso).toLocaleString();

export function App() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [sync, setSync] = useState<SyncState | undefined>();

  useEffect(() => {
    let db: IDBDatabase | undefined;
    let stopSyncer: (() => void) | undefined;
    let cancelled = false;

    const showStored = async (database: IDBDatabase) => {
      const species = (await readSpecies(database, "en")).sort(byCommonName);
      if (!cancelled) setLoad({ status: "ready", species });
    };

    (async () => {
      db = await openDb();
      if (cancelled) return db.close();
      const database = db;
      // Show what is stored before touching the network, so the app works with no signal.
      await showStored(database);
      const meta = await readSyncMeta(database);
      if (cancelled) return;
      const syncer = createSyncer({
        run: () => syncOnce({ db: database, apiBase: import.meta.env.VITE_API_BASE }),
        onState: setSync,
        onUpdated: () => void showStored(database),
        syncedAt: meta?.syncedAt,
      });
      stopSyncer = () => syncer.stop();
      syncer.start();
    })().catch((error: unknown) => {
      if (cancelled) return;
      setLoad({
        status: "error",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    });

    return () => {
      cancelled = true;
      stopSyncer?.();
      db?.close();
    };
  }, []);

  if (load.status === "loading") return <p>Loading species…</p>;
  if (load.status === "error")
    return <p role="alert">Could not open the offline store. {load.message}</p>;

  return (
    <main>
      <h1>Species</h1>
      <SyncStatus sync={sync} hasData={load.species.length > 0} />
      {load.species.length > 0 && (
        <ul>
          {load.species.map((s) => (
            <li key={s.species_id}>
              {s.common_name} <i>{s.scientific_name}</i>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function SyncStatus({ sync, hasData }: { sync: SyncState | undefined; hasData: boolean }) {
  const parts: string[] = [];
  if (sync?.running) parts.push(hasData ? "Syncing…" : "Downloading species…");
  else if (sync?.syncedAt) parts.push(`Last synced ${formatTime(sync.syncedAt)}.`);
  else parts.push("Not synced yet.");
  if (sync?.running && sync.syncedAt) parts.push(`Last synced ${formatTime(sync.syncedAt)}.`);
  if (!sync?.running && sync?.error) parts.push(`Sync failed (${sync.error}). Will retry.`);
  if (!sync?.running && sync?.photosPending)
    parts.push(`${sync.photosPending} photos not downloaded yet. Will retry.`);
  return <p role="status">{parts.join(" ")}</p>;
}
