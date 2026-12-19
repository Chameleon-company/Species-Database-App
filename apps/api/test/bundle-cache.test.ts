import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { bundleEtag, createBundleCache, matchesEtag } from "../src/bundle-cache.ts";
import type { Db } from "../src/db.ts";
import { changelog, model_releases, species_en } from "../src/db/schema.ts";
import { createLocalDb } from "./local-db.ts";
import { asBundleModel, release } from "./model-release.ts";

const local = createLocalDb();
afterAll(() => local.close());

const undo = new Error("undo");

type App = ReturnType<typeof createApp>;

/**
 * Runs `work` on one app whose whole changelog is `versions`, then rolls every write back. The app
 * is the same for every request in `work`, because the cache lives in the app.
 * `reads` counts how many times the app read the three tables, which `readBundle` does in one
 * transaction. A request that the cache answers does not add to it.
 */
async function withApp(
  versions: number[],
  work: (app: App, tx: Db, reads: () => number) => Promise<void>,
) {
  const run = local.db.transaction(async (tx) => {
    await tx.delete(changelog);
    if (versions.length) {
      await tx.insert(changelog).values(
        versions.map((version) => ({
          version,
          entity_type: "species",
          operation: "UPDATE",
          entity_id: 1,
        })),
      );
    }
    const db = tx as unknown as Db;
    const reads = vi.spyOn(db, "transaction");
    await work(createApp({ db }), db, () => reads.mock.calls.length);
    throw undo;
  });
  await expect(run).rejects.toBe(undo);
}

const request = (app: App, ifNoneMatch?: string) =>
  Promise.resolve(
    app.request("/api/bundle", ifNoneMatch ? { headers: { "If-None-Match": ifNoneMatch } } : {}),
  );

describe("GET /api/bundle ETag", () => {
  it("answers with the changelog version as a weak ETag", () =>
    withApp([7, 9, 8], async (app) => {
      const res = await request(app);
      expect(res.status).toBe(200);
      expect(res.headers.get("ETag")).toBe('W/"v9"');
      expect(res.headers.get("Cache-Control")).toBe("no-cache");
      expect(res.headers.get("Content-Type")).toContain("application/json");
      expect(await res.json()).toMatchObject({ version: 9 });
    }));

  it("uses version 1 for an empty changelog", () =>
    withApp([], async (app) => {
      const res = await request(app);
      expect(res.headers.get("ETag")).toBe(bundleEtag(1));
      expect(await res.json()).toMatchObject({ version: 1 });
    }));

  it("answers 304 with no body when the client has this version, and reads no table", () =>
    withApp([4], async (app, _tx, reads) => {
      const first = await request(app);
      const etag = first.headers.get("ETag") ?? "";
      const before = reads();

      const res = await request(app, etag);
      expect(res.status).toBe(304);
      expect(await res.text()).toBe("");
      expect(res.headers.get("ETag")).toBe(etag);
      expect(res.headers.get("Cache-Control")).toBe("no-cache");
      expect(reads()).toBe(before);
    }));

  it("answers 304 on a fresh app too, without reading a table", () =>
    withApp([4], async (app, _tx, reads) => {
      const res = await request(app, bundleEtag(4));
      expect(res.status).toBe(304);
      expect(reads()).toBe(0);
    }));

  it("answers 200 with the full bundle when the client has an older version", () =>
    withApp([4, 5], async (app) => {
      const res = await request(app, bundleEtag(4));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ version: 5 });
    }));

  it("serves the same bundle from memory while the version stays the same", () =>
    withApp([4], async (app, _tx, reads) => {
      const first = await (await request(app)).text();
      expect(reads()).toBe(1);
      const second = await (await request(app)).text();
      expect(second).toBe(first);
      expect(reads()).toBe(1);
    }));

  it("reads the tables again when a change raises the version", () =>
    withApp([4], async (app, tx, reads) => {
      const first = await request(app);
      const oldTag = first.headers.get("ETag") ?? "";
      const oldBody = (await first.json()) as { version: number };

      // The SDA-A12 trigger logs this insert in the same transaction, with the next version.
      await tx.insert(species_en).values({
        scientific_name: "Cache test tree",
        common_name: "x",
        leaf_type: "x",
        fruit_type: "x",
      });

      const res = await request(app, oldTag);
      expect(res.status).toBe(200);
      expect(res.headers.get("ETag")).not.toBe(oldTag);
      const body = (await res.json()) as { version: number; species_en: unknown[] };
      expect(body.version).toBe(oldBody.version + 1);
      expect(body.species_en).toContainEqual(
        expect.objectContaining({ scientific_name: "Cache test tree" }),
      );
      expect(reads()).toBe(2);
    }));

  // SDA-B21: without this, a phone that holds the bundle gets 304 and never sees a new model.
  it("changes the ETag and sends the model when a release is published", () =>
    withApp([4], async (app, tx) => {
      // Start with no release, whatever the local stack holds. The delete is rolled back.
      await tx.delete(model_releases);
      const first = await request(app);
      const oldTag = first.headers.get("ETag") ?? "";
      expect(((await first.json()) as { model: unknown }).model).toBeNull();

      const [species] = await tx.select({ id: species_en.species_id }).from(species_en).limit(1);
      const row = release("etag-test", "e", [species?.id ?? 1, species?.id ?? 1]);
      await tx.insert(model_releases).values(row);

      const res = await request(app, oldTag);
      expect(res.status).toBe(200);
      expect(res.headers.get("ETag")).not.toBe(oldTag);
      expect(((await res.json()) as { model: unknown }).model).toEqual(asBundleModel(row));
    }));

  it("reads the tables once for requests that arrive together", () =>
    withApp([4], async (app, _tx, reads) => {
      const answers = await Promise.all(Array.from({ length: 5 }, () => request(app)));
      const bodies = await Promise.all(answers.map((res) => res.text()));
      expect(answers.map((res) => res.status)).toEqual([200, 200, 200, 200, 200]);
      expect(new Set(bodies).size).toBe(1);
      expect(reads()).toBe(1);
    }));
});

describe("createBundleCache when reads finish out of order", () => {
  /** A reader whose every call waits until the test finishes it with `finish(call, version)`. */
  function controlledReader() {
    const waiting: ((version: number) => void)[] = [];
    const read = () =>
      new Promise<{ version: number }>((resolve) => {
        waiting.push((version) => resolve({ version }));
      });
    return {
      read,
      calls: () => waiting.length,
      finish: (call: number, version: number) => waiting[call - 1]?.(version),
    };
  }

  it("keeps the newest bundle when an older read finishes last", async () => {
    const reader = controlledReader();
    const cache = createBundleCache(undefined as unknown as Db, reader.read);

    const first = cache.get(5); // read 1 (shared)
    const second = cache.get(6); // waits for read 1
    reader.finish(1, 5); // read 1 is too old for `second`, so `second` starts read 2
    expect((await first).version).toBe(5);
    await vi.waitFor(() => expect(reader.calls()).toBe(2));

    const third = cache.get(7); // the cache holds version 5, so read 3 starts
    await vi.waitFor(() => expect(reader.calls()).toBe(3));
    reader.finish(3, 7);
    expect((await third).version).toBe(7);

    reader.finish(2, 6); // the older read finishes last
    expect((await second).version).toBe(6); // its own caller still gets what it read
    expect((await cache.get(7)).version).toBe(7); // from memory, not from a fourth read
    expect(reader.calls()).toBe(3);
  });
});

describe("matchesEtag", () => {
  const etag = 'W/"v3"';

  it.each([
    ['W/"v3"', true],
    ['"v3"', true],
    ['W/"v2", W/"v3"', true],
    ['"v1",W/"v3"', true],
    ["*", true],
    ['W/"v2"', false],
    ['"v33"', false],
    ["", false],
    [undefined, false],
  ])("If-None-Match %j gives %s", (header, expected) => {
    expect(matchesEtag(header, etag)).toBe(expected);
  });
});
