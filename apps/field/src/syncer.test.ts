import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncResult } from "./sync.ts";
import { type SyncState, createSyncer } from "./syncer.ts";

const result = (over: Partial<SyncResult> = {}): SyncResult => ({
  updated: false,
  version: 1,
  syncedAt: "2026-12-03T00:00:00.000Z",
  photosFailed: 0,
  storageFull: false,
  ...over,
});

const quotaError = () => new DOMException("full", "QuotaExceededError");

/** A syncer with a fake sync, window and document, so no browser or network is needed. */
const setup = (run: () => Promise<SyncResult>) => {
  const runs = vi.fn(run);
  const states: SyncState[] = [];
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const syncer = createSyncer({
    run: runs,
    onState: (state) => states.push(state),
    retryDelaysMs: [100, 200],
    win,
    doc,
  });
  return { syncer, runs, states, win, doc };
};

/** Moves the fake clock on, and lets any sync that starts finish. */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createSyncer", () => {
  it("syncs when it starts, and reports the time", async () => {
    const { syncer, runs, states } = setup(async () => result());
    syncer.start();
    await wait(0);
    expect(runs).toHaveBeenCalledTimes(1);
    expect(states[0]?.running).toBe(true);
    expect(syncer.getState()).toMatchObject({
      running: false,
      syncedAt: "2026-12-03T00:00:00.000Z",
      error: undefined,
    });
  });

  it("does not retry after a full success", async () => {
    const { syncer, runs } = setup(async () => result());
    syncer.start();
    await wait(10_000);
    expect(runs).toHaveBeenCalledTimes(1);
  });

  it("retries a failure, waiting longer and then repeating the last delay", async () => {
    const { syncer, runs } = setup(async () => {
      throw new Error("offline");
    });
    syncer.start();
    await wait(99);
    expect(runs).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(runs).toHaveBeenCalledTimes(2);
    await wait(200);
    expect(runs).toHaveBeenCalledTimes(3);
    await wait(200);
    expect(runs).toHaveBeenCalledTimes(4);
    expect(syncer.getState().error).toBe("offline");
  });

  it("retries while photos are still missing", async () => {
    const { syncer, runs } = setup(async () => result({ photosFailed: 2 }));
    syncer.start();
    await wait(100);
    expect(runs).toHaveBeenCalledTimes(2);
    expect(syncer.getState().photosPending).toBe(2);
  });

  it("does not retry on a timer when the phone filled up while saving photos", async () => {
    const { syncer, runs } = setup(async () => result({ photosFailed: 1, storageFull: true }));
    syncer.start();
    await wait(10_000);
    expect(runs).toHaveBeenCalledTimes(1);
    expect(syncer.getState().storageFull).toBe(true);
  });

  it("does not retry on a timer when the phone is too full to save the species", async () => {
    const { syncer, runs } = setup(async () => {
      throw quotaError();
    });
    syncer.start();
    await wait(10_000);
    expect(runs).toHaveBeenCalledTimes(1);
    expect(syncer.getState().storageFull).toBe(true);
  });

  it("clears the error and the full phone after a success", async () => {
    let fail = true;
    const { syncer } = setup(async () => {
      if (fail) throw quotaError();
      return result();
    });
    syncer.start();
    await wait(0);
    fail = false;
    await syncer.sync();
    expect(syncer.getState()).toMatchObject({ error: undefined, storageFull: false });
  });

  it("syncs when the device comes back online", async () => {
    const { syncer, runs, win } = setup(async () => result());
    syncer.start();
    await wait(0);
    win.dispatchEvent(new Event("online"));
    await wait(0);
    expect(runs).toHaveBeenCalledTimes(2);
  });

  it("syncs when the app becomes visible, but not when it is hidden", async () => {
    const { syncer, runs, doc } = setup(async () => result());
    syncer.start();
    await wait(0);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    await wait(0);
    expect(runs).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    await wait(0);
    expect(runs).toHaveBeenCalledTimes(2);
  });

  it("runs only one sync at a time", async () => {
    const { syncer, runs, win } = setup(() => new Promise(() => {}));
    syncer.start();
    win.dispatchEvent(new Event("online"));
    void syncer.sync();
    await wait(0);
    expect(runs).toHaveBeenCalledTimes(1);
  });

  it("does nothing more once stopped", async () => {
    const { syncer, runs, win } = setup(async () => {
      throw new Error("offline");
    });
    syncer.start();
    await wait(0);
    syncer.stop();
    win.dispatchEvent(new Event("online"));
    await wait(10_000);
    expect(runs).toHaveBeenCalledTimes(1);
  });
});
