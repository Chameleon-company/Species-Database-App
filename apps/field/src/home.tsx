import {
  type Locale,
  type MessageKey,
  defaultLocale,
  isLocale,
  locales,
  translate,
} from "@sda/i18n/translate";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  type StoredSpecies,
  clearOfflineData,
  openDb,
  readSpecies,
  readSyncMeta,
  requestPersistentStorage,
} from "./db.ts";
import { syncOnce } from "./sync.ts";
import { type SyncState, createSyncer } from "./syncer.ts";

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; species: Record<Locale, StoredSpecies[]> };

const byCommonName = (a: StoredSpecies, b: StoredSpecies) =>
  a.common_name.localeCompare(b.common_name);

const formatTime = (iso: string) => new Date(iso).toLocaleString();

const LOCALE_KEY = "locale";

// localStorage can throw, in a private window for example. The choice is then not remembered.
const readLocale = (): Locale => {
  try {
    const stored = localStorage.getItem(LOCALE_KEY);
    return isLocale(stored) ? stored : defaultLocale;
  } catch {
    return defaultLocale;
  }
};

const saveLocale = (locale: Locale) => {
  try {
    localStorage.setItem(LOCALE_KEY, locale);
  } catch {
    // Nothing to do: the language still changes for this visit.
  }
};

export function Home() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [sync, setSync] = useState<SyncState | undefined>();
  const [notice, setNotice] = useState<MessageKey | undefined>();
  const [locale, setLocale] = useState<Locale>(readLocale);
  const offline = useRef<{ db: IDBDatabase; syncer: ReturnType<typeof createSyncer> } | undefined>(
    undefined,
  );

  async function deleteData() {
    if (!offline.current) return;
    if (!confirm(translate(locale, "deleteOfflineConfirm"))) return;
    const { db, syncer } = offline.current;
    // A running sync would write the data back after the delete.
    if (syncer.getState().running) return;
    // Stopped until the next launch, or the next tab switch would download everything again.
    syncer.stop();
    try {
      await clearOfflineData(db);
      setLoad({ status: "ready", species: { en: [], tet: [] } });
      setSync(undefined);
      setNotice("offlineDataDeleted");
    } catch (error) {
      console.error(error);
      setNotice("offlineDeleteFailed");
    }
  }

  useEffect(() => {
    let db: IDBDatabase | undefined;
    let stopSyncer: (() => void) | undefined;
    let cancelled = false;

    const showStored = async (database: IDBDatabase) => {
      // Both languages, so switching needs no new read.
      const [en, tet] = await Promise.all([
        readSpecies(database, "en"),
        readSpecies(database, "tet"),
      ]);
      if (cancelled) return;
      setLoad({
        status: "ready",
        species: { en: en.sort(byCommonName), tet: tet.sort(byCommonName) },
      });
    };

    (async () => {
      db = await openDb();
      if (cancelled) return db.close();

      const database = db;
      void requestPersistentStorage();
      await showStored(database);

      const meta = await readSyncMeta(database);
      if (cancelled) return;

      const syncer = createSyncer({
        run: () =>
          syncOnce({
            db: database,
            apiBase: import.meta.env.VITE_API_BASE,
            onData: () => void showStored(database),
          }),
        onState: setSync,
        syncedAt: meta?.syncedAt,
      });
      offline.current = { db: database, syncer };
      stopSyncer = () => syncer.stop();
      syncer.start();
    })().catch((error: unknown) => {
      if (cancelled) return;
      console.error(error);
      setLoad({ status: "error" });
    });

    return () => {
      cancelled = true;
      stopSyncer?.();
      db?.close();
    };
  }, []);

  if (load.status === "loading") return <p>{translate(locale, "loading")}</p>;
  if (load.status === "error") return <p role="alert">{translate(locale, "offlineOpenFailed")}</p>;

  const species = load.species[locale];

  return (
    <main lang={locale}>
      <nav class="flex gap-2 py-2">
        {locales.map((option) => (
          <button
            key={option}
            type="button"
            class="min-h-11 px-4 border border-border bg-card rounded aria-pressed:font-bold aria-pressed:underline disabled:opacity-50"
            lang={option}
            aria-pressed={option === locale}
            onClick={() => {
              setLocale(option);
              saveLocale(option);
            }}
          >
            {translate(option, option === "en" ? "english" : "tetum")}
          </button>
        ))}
      </nav>
      <h1 class="text-2xl/tight font-bold">{translate(locale, "species")}</h1>
      {notice ? (
        <p role="status">{translate(locale, notice)}</p>
      ) : (
        <SyncStatus sync={sync} hasData={species.length > 0} locale={locale} />
      )}
      {species.length > 0 && (
        <>
          <ul class="list-disc py-2 pl-6">
            {species.map((s) => (
              <li key={s.species_id}>
                {s.common_name} <i>{s.scientific_name}</i>
              </li>
            ))}
          </ul>
          <button
            type="button"
            class="min-h-11 px-4 border border-border bg-card rounded disabled:opacity-50"
            disabled={sync?.running}
            onClick={() => void deleteData()}
          >
            {translate(locale, "deleteOfflineData")}
          </button>
        </>
      )}
    </main>
  );
}

type SyncStatusProps = { sync: SyncState | undefined; hasData: boolean; locale: Locale };

export function SyncStatus({ sync, hasData, locale }: SyncStatusProps) {
  const lastSynced =
    sync?.syncedAt && translate(locale, "lastSynced", { time: formatTime(sync.syncedAt) });
  const parts: string[] = [];
  if (sync?.running) {
    parts.push(translate(locale, hasData ? "syncing" : "downloadingSpecies"));
    if (lastSynced) parts.push(lastSynced);
  } else {
    parts.push(lastSynced || translate(locale, "notSyncedYet"));
    // Neither "will retry" message applies to a full phone.
    if (sync?.storageFull) parts.push(translate(locale, "storageFull"));
    else {
      if (sync?.error) parts.push(translate(locale, "syncFailed"));
      if (sync?.photosPending)
        parts.push(translate(locale, "photosPending", { count: sync.photosPending }));
    }
  }
  return <p role="status">{parts.join(" ")}</p>;
}
