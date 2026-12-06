import { renderToString } from "preact-render-to-string";
import { describe, expect, it } from "vitest";
import { SyncStatus } from "./home.tsx";
import type { SyncState } from "./syncer.ts";

const AT = "2026-12-04T00:00:00.000Z";

const state = (over: Partial<SyncState> = {}): SyncState => ({
  running: false,
  syncedAt: undefined,
  error: undefined,
  photosPending: 0,
  storageFull: false,
  ...over,
});

const status = (sync: SyncState | undefined, hasData = true, locale: "en" | "tet" = "en") =>
  renderToString(<SyncStatus sync={sync} hasData={hasData} locale={locale} />);

describe("SyncStatus", () => {
  it("says nothing has synced before the first sync", () => {
    expect(status(undefined)).toContain("Not synced yet.");
  });

  it("shows the last sync time", () => {
    expect(status(state({ syncedAt: AT }))).toContain("Last synced");
  });

  it("says that the species are downloading when there is nothing to show yet", () => {
    expect(status(state({ running: true }), false)).toContain("Downloading species");
  });

  it("says syncing while the stored list is on screen", () => {
    const html = status(state({ running: true, syncedAt: AT }));
    expect(html).toContain("Syncing");
    expect(html).toContain("Last synced");
  });

  it("says a failed sync will retry, without the error text", () => {
    const html = status(state({ error: "Failed to fetch" }));
    expect(html).toContain("Sync failed. Will retry.");
    expect(html).not.toContain("Failed to fetch");
  });

  it("counts the photos still missing", () => {
    expect(status(state({ photosPending: 3 }))).toContain("3 photos not downloaded yet");
  });

  it("says the phone is full instead of promising a retry", () => {
    const html = status(state({ storageFull: true, error: "full", photosPending: 2 }));
    expect(html).toContain("The phone is full");
    expect(html).not.toContain("Will retry");
  });

  it("shows the text in Tetum", () => {
    expect(status(undefined, true, "tet")).not.toContain("Not synced yet.");
  });
});
