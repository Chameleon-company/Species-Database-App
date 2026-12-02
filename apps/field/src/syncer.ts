import type { SyncResult } from "./sync.ts";

export type SyncState = {
  running: boolean;
  /** When the stored data was last confirmed current. */
  syncedAt: string | undefined;
  /** Why the last attempt failed. Cleared by the next success. */
  error: string | undefined;
  /** Photos still to download after the last attempt. */
  photosPending: number;
};

type SyncerOptions = {
  run: () => Promise<SyncResult>;
  onState: (state: SyncState) => void;
  /** Called after a sync that replaced the stored data. */
  onUpdated?: () => void;
  syncedAt?: string;
  /** Waits before each retry; the last one repeats. */
  retryDelaysMs?: number[];
  /** Fires `online`. */
  win?: EventTarget;
  /** Fires `visibilitychange`, and has `visibilityState`. */
  doc?: EventTarget & { visibilityState: string };
};

export const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];

/**
 * Runs `run` now, again when the device comes back online or the app comes back to the
 * foreground, and after a failure on a backoff timer. A failure, or photos left to download,
 * schedules a retry; a full success resets the backoff. Only one sync runs at a time.
 */
export function createSyncer({
  run,
  onState,
  onUpdated,
  syncedAt,
  retryDelaysMs = RETRY_DELAYS_MS,
  win = window,
  doc = document,
}: SyncerOptions) {
  let state: SyncState = { running: false, syncedAt, error: undefined, photosPending: 0 };
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const set = (next: Partial<SyncState>) => {
    state = { ...state, ...next };
    if (!stopped) onState(state);
  };

  const scheduleRetry = () => {
    const delay = retryDelaysMs[Math.min(failures, retryDelaysMs.length) - 1];
    if (delay !== undefined) timer = setTimeout(() => void sync(), delay);
  };

  async function sync() {
    if (stopped || state.running) return;
    clearTimeout(timer);
    timer = undefined;
    set({ running: true });
    try {
      const result = await run();
      if (stopped) return;
      failures = result.photosFailed > 0 ? failures + 1 : 0;
      set({
        running: false,
        syncedAt: result.syncedAt,
        error: undefined,
        photosPending: result.photosFailed,
      });
      if (result.updated) onUpdated?.();
    } catch (error) {
      if (stopped) return;
      console.error(error);
      failures += 1;
      set({ running: false, error: error instanceof Error ? error.message : String(error) });
    }
    if (failures > 0) scheduleRetry();
  }

  const onOnline = () => void sync();
  const onVisible = () => {
    if (doc.visibilityState === "visible") void sync();
  };

  return {
    start() {
      win.addEventListener("online", onOnline);
      doc.addEventListener("visibilitychange", onVisible);
      void sync();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      win.removeEventListener("online", onOnline);
      doc.removeEventListener("visibilitychange", onVisible);
    },
    sync,
    getState: () => state,
  };
}
