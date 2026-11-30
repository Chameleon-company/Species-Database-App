import { eq, gt, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db.ts";
import { changelog, media, species_en, species_tet } from "../src/db/schema.ts";
import { LOCAL_DATABASE_URL, createLocalDb } from "./local-db.ts";

const local = createLocalDb();
afterAll(() => local.close());

const ORIGIN = "http://localhost:5173";
const undo = new Error("undo");

type Entry = Partial<typeof changelog.$inferInsert> & { version: number };

type Body = {
  version: number;
  latest_version: number;
  species_en: { species_id: number }[];
  species_tet: { species_id: number }[];
  media: { media_id: number }[];
  deleted_species_ids: number[];
};
type Get = <T = Body>(path: string) => Promise<{ status: number; body: T }>;

/**
 * Runs `work` on an app with `entries` as its whole changelog, then rolls back every write.
 * `arrange` edits the tables first.
 */
async function withChangelog(
  entries: Entry[],
  work: (get: Get, tx: Db) => Promise<void>,
  arrange?: (tx: Db) => Promise<unknown>,
) {
  const run = local.db.transaction(async (tx) => {
    await arrange?.(tx as unknown as Db);
    await tx.delete(changelog);
    if (entries.length) {
      const rows = entries.map((entry) => ({
        entity_type: "species",
        operation: "UPDATE",
        entity_id: 1,
        ...entry,
      }));
      await tx.insert(changelog).values(rows);
    }
    const db = tx as unknown as Db;
    const app = createApp({ db, guardAdmin: (_, next) => next() });
    const get: Get = async <T = Body>(path: string) => {
      const res = await app.request(path);
      return { status: res.status, body: (await res.json()) as T };
    };
    await work(get, db);
    throw undo;
  });
  await expect(run).rejects.toBe(undo);
}

const changes = (since: string | number) => `/api/species/changes?since_version=${since}`;
const incremental = (since: string | number) => `/api/species/incremental?since_version=${since}`;
const entries = (count: number, entry: (index: number) => Partial<Entry>) =>
  Array.from({ length: count }, (_, index) => ({ version: index + 2, ...entry(index) }));

const UNICODE = {
  scientific_name: 'é中🌳 "quoted" \\\\ \u2028',
  common_name: "x",
  leaf_type: "x",
  fruit_type: "x",
  habitat: null,
};

describe("GET /api/bundle", () => {
  it("returns every row of the three tables with all columns and nulls", () =>
    withChangelog(
      [{ version: 7 }, { version: 9 }, { version: 8 }],
      async (get, tx) => {
        const { status, body } = await get("/api/bundle");
        expect(status).toBe(200);
        expect(Object.keys(body).sort()).toEqual(["media", "species_en", "species_tet", "version"]);
        expect(body.version).toBe(9);
        expect(body.species_en).toEqual(await tx.select().from(species_en));
        expect(body.species_en).toContainEqual(expect.objectContaining(UNICODE));
        expect(body.species_tet).toEqual(await tx.select().from(species_tet));
        expect(body.media).toEqual(await tx.select().from(media));
      },
      (tx) => tx.insert(species_en).values(UNICODE),
    ));

  it("returns version 1 for an empty changelog", () =>
    withChangelog([], async (get) => expect((await get("/api/bundle")).body.version).toBe(1)));

  it("returns more than 1000 rows of a table", () =>
    withChangelog(
      [],
      async (get) =>
        expect((await get("/api/bundle")).body.species_en.length).toBeGreaterThan(1000),
      (tx) =>
        tx.insert(species_en).values(
          Array.from({ length: 1001 }, (_, i) => ({
            species_id: 10_000 + i,
            scientific_name: "x",
            common_name: "x",
            leaf_type: "x",
            fruit_type: "x",
          })),
        ),
    ));
});

describe("GET /api/species/changes", () => {
  it.each<[string, Entry[], number, object]>([
    ["nothing newer", [{ version: 5 }], 5, { up_to_date: true, latest_version: 5, row_count: 0 }],
    ["an empty changelog", [], 0, { up_to_date: true, latest_version: 0, row_count: 0 }],
    [
      "a media row",
      [{ version: 2 }, { version: 3, entity_id: null, entity_type: "media" }],
      1,
      { up_to_date: false, force_bundle: true, latest_version: 3, reason: "media_changed" },
    ],
    [
      "a bulk row",
      [{ version: 2, entity_id: null }],
      1,
      { up_to_date: false, force_bundle: true, latest_version: 2, reason: "bulk_change" },
    ],
    [
      "1000 rows",
      entries(1000, () => ({})),
      1,
      { up_to_date: false, force_bundle: true, latest_version: 1001, reason: "too_many_changes" },
    ],
    [
      "999 rows",
      entries(999, () => ({})),
      1,
      { up_to_date: false, force_bundle: false, latest_version: 1000, change_count: 1 },
    ],
    [
      "20 species",
      entries(20, (i) => ({ entity_id: i })),
      1,
      { up_to_date: false, force_bundle: false, latest_version: 21, change_count: 20 },
    ],
    [
      "21 species",
      entries(21, (i) => ({ entity_id: i })),
      1,
      { up_to_date: false, force_bundle: true, latest_version: 22, change_count: 21 },
    ],
    [
      "another entity type",
      [{ version: 3, entity_type: "user" }],
      1,
      { up_to_date: true, latest_version: 1, row_count: 0 },
    ],
    [
      "a negative version",
      [{ version: 3 }],
      -5,
      { up_to_date: false, force_bundle: false, latest_version: 3, change_count: 1 },
    ],
  ])("answers for %s", (_, rows, since, body) =>
    withChangelog(rows, async (get) => {
      expect(await get(changes(since))).toEqual({ status: 200, body });
    }),
  );
});

describe("GET /api/species/incremental", () => {
  it.each<[string, Entry[], object]>([
    [
      "a bulk row",
      [{ version: 2, entity_id: null }, { version: 3 }],
      { force_bundle: true, reason: "bulk_change", latest_version: 1 },
    ],
    [
      "21 species",
      entries(21, (i) => ({ entity_id: i })),
      { force_bundle: true, reason: "too_many_changes", latest_version: 1 },
    ],
    [
      "1000 rows",
      entries(1000, () => ({})),
      { force_bundle: true, reason: "too_many_changes", latest_version: 1 },
    ],
    [
      "only media rows",
      [{ version: 3, entity_type: "media" }],
      { species_en: [], species_tet: [], deleted_species_ids: [], latest_version: 1 },
    ],
  ])("answers for %s", (_, rows, body) =>
    withChangelog(rows, async (get) => {
      expect(await get(incremental(1))).toEqual({ status: 200, body });
    }),
  );

  it("returns the latest rows, and the ids of deleted and missing species in order", () =>
    withChangelog(
      [
        { version: 2, entity_id: 2, operation: "CREATE" },
        { version: 3, entity_id: 99, operation: "UPDATE" },
        { version: 3, entity_id: 3, operation: "DELETE" },
        { version: 4, entity_id: 2, operation: "UPDATE" },
        { version: 4, entity_id: 2, operation: "DELETE" },
        { version: 5, entity_id: 2, operation: "UPDATE" },
      ],
      async (get) => {
        const { body } = await get(incremental(1));
        expect(body.latest_version).toBe(5);
        expect(body.species_en.map((row) => row.species_id)).toEqual([2]);
        expect(body.species_tet.map((row) => row.species_id)).toEqual([2]);
        expect(body.deleted_species_ids).toEqual([3, 99]);
      },
    ));

  it("keeps a species that has only one language", () =>
    withChangelog(
      [{ version: 2, entity_id: 3 }],
      async (get) => {
        const { body } = await get(incremental(1));
        expect(body.species_en).toHaveLength(1);
        expect(body.species_tet).toEqual([]);
        expect(body.deleted_species_ids).toEqual([]);
      },
      (tx) => tx.delete(species_tet).where(eq(species_tet.species_id, 3)),
    ));

  it("does not read species rows when every change is a delete", () =>
    withChangelog([{ version: 2, entity_id: 3, operation: "DELETE" }], async (get) => {
      expect((await get(incremental(1))).body).toEqual({
        species_en: [],
        species_tet: [],
        deleted_species_ids: [3],
        latest_version: 2,
      });
    }));
});

describe("since_version", () => {
  const routes = [
    ["/api/species/changes", "since_version required"],
    ["/api/species/incremental", "sicne_version required"],
  ] as const;

  it.each(routes)("%s refuses text that Flask refuses", (path, error) =>
    withChangelog([{ version: 5 }], async (get) => {
      for (const text of ["", "abc", "1.5", "1e3", "1__0", "_1", "--1", "%00", "3%00"]) {
        expect(await get(`${path}?since_version=${text}`)).toEqual({
          status: 400,
          body: { error },
        });
      }
      expect(await get(path)).toEqual({ status: 400, body: { error } });
    }),
  );

  it.each(routes)("%s reads the spellings of a number that Flask reads", (path) =>
    withChangelog([{ version: 5 }], async (get) => {
      for (const text of ["5", "+5", "%205%20", "0_5", "005", "%2B5"]) {
        const { status, body } = await get(`${path}?since_version=${text}`);
        expect([text, status, body.latest_version]).toEqual([text, 200, 5]);
      }
    }),
  );

  it.each(routes)("%s uses the first of two values", (path) =>
    withChangelog([{ version: 5 }], async (get) => {
      expect((await get(`${path}?since_version=5&since_version=x`)).status).toBe(200);
      expect((await get(`${path}?since_version=x&since_version=5`)).status).toBe(400);
    }),
  );
});

describe("GET /upload-media", () => {
  it("returns every column of every row, newest first, for an admin", () =>
    withChangelog([], async (get, tx) => {
      const { status, body } = await get<unknown[]>("/upload-media");
      const rows = await tx.select().from(media);
      expect(status).toBe(200);
      expect(body).toEqual(rows.sort((a, b) => b.media_id - a.media_id));
      expect(body.length).toBeGreaterThan(0);
    }));

  const app = createApp({ db: local.db });
  it.each([
    ["no token", {}, "missing admin token"],
    ["an empty token", { Authorization: "" }, "missing admin token"],
    ["a token", { Authorization: "x" }, "invalid token"],
    ["a bearer token", { Authorization: "Bearer x" }, "invalid token"],
    ["the old user header", { "auth-user-id": "1" }, "missing admin token"],
  ])("refuses a real request with %s", async (_, headers, error) => {
    for (const method of ["GET", "HEAD"]) {
      const res = await app.request("/upload-media", { method, headers });
      expect(res.status).toBe(401);
      if (method === "GET") expect(await res.json()).toEqual({ error });
    }
  });
});

describe("a path or a method that no route has", () => {
  const app = createApp({ db: local.db });

  it.each(["/nope", "/api/bundle/", "/api/Bundle", "/api/species/1"])(
    "%s gets 404",
    async (path) => {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "endpoint not found" });
    },
  );

  it.each(["/api/bundle", "/api/species/changes", "/upload-media", "/health"])(
    "POST %s gets 405",
    async (path) => {
      const res = await app.request(path, { method: "POST" });
      expect(res.status).toBe(405);
      expect(await res.json()).toEqual({ error: "method not allowed" });
    },
  );

  it("OPTIONS lists the methods", async () => {
    const res = await app.request("/api/bundle", { method: "OPTIONS" });
    expect(res.status).toBe(200);
    expect(res.headers.get("allow")).toBe("OPTIONS, HEAD, GET");
  });
});

describe("database errors", () => {
  const offline = createDb("postgresql://postgres:postgres@%2Fnonexistent-socket-dir/postgres");
  afterAll(() => offline.close());
  const failure = { error: "internal server error", type: "APIError" };

  it.each(["/api/bundle", changes(1), incremental(1), "/upload-media"])(
    "%s returns 500 with no database message, and the log has it",
    async (path) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const app = createApp({
        db: offline.db,
        corsOrigins: [ORIGIN],
        guardAdmin: (_, next) => next(),
      });
      const res = await app.request(path, { headers: { Origin: ORIGIN } });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual(failure);
      expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0]?.[1]).toBeInstanceOf(Error);
      log.mockRestore();
    },
  );

  it.each(["2147483648", "-2147483649", "9".repeat(400)])(
    "a since_version of %s, outside the integer range, returns 500",
    async (text) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      for (const path of [changes(text), incremental(text)]) {
        const res = await createApp({ db: local.db }).request(path);
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual(failure);
      }
      log.mockRestore();
    },
  );
});

describe("CORS", () => {
  const app = createApp({ db: local.db, corsOrigins: [ORIGIN, "https://localhost"] });
  const corsHeaders = (res: Response) =>
    [...res.headers.keys()].filter((name) => name.startsWith("access-control-"));

  it.each(["/api/health", "/nope", "/upload-media"])(
    "an allowed origin gets credentials and Vary on %s",
    async (path) => {
      const res = await app.request(path, { headers: { Origin: "https://localhost" } });
      expect(res.headers.get("access-control-allow-origin")).toBe("https://localhost");
      expect(res.headers.get("access-control-allow-credentials")).toBe("true");
      expect(res.headers.get("vary")).toContain("Origin");
    },
  );

  it("a preflight allows the methods and headers that the two apps send", async () => {
    const res = await app.request("/upload-media", {
      method: "OPTIONS",
      headers: {
        Origin: ORIGIN,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(res.headers.get("access-control-allow-headers")).toBe("Content-Type,Authorization");
    expect(res.headers.get("access-control-allow-methods")).toBe("GET,POST,PUT,DELETE,OPTIONS");
  });

  it.each([
    "https://evil.example",
    "http://localhost:5174",
    "http://localhost:5173.evil.example",
    "null",
    "*",
  ])("the origin %s gets no CORS header", async (origin) => {
    for (const method of ["GET", "OPTIONS"]) {
      const res = await app.request("/api/health", { method, headers: { Origin: origin } });
      expect(corsHeaders(res)).toEqual([]);
    }
  });

  it("no origin is allowed when the list is empty", async () => {
    const closed = createApp({ db: local.db, corsOrigins: [] });
    const res = await closed.request("/api/health", { headers: { Origin: ORIGIN } });
    expect(corsHeaders(res)).toEqual([]);
  });
});

/** Runs only in CI, because it commits rows. They go to a schema of its own, which it drops. */
describe.runIf(process.env.CI)("a write during GET /api/bundle", () => {
  it("does not mix the old and the new data", async () => {
    const schema = `bundle_test_${process.pid}`;
    const url = new URL(LOCAL_DATABASE_URL);
    url.searchParams.set("search_path", schema);
    const copy = createDb(url.href);
    try {
      await copy.db.execute(sql.raw(`create schema ${schema}`));
      for (const table of ["species_en", "species_tet", "media", "changelog"]) {
        await copy.db.execute(
          sql.raw(`create table ${schema}.${table} (like public.${table} including defaults)`),
        );
      }
      await copy.db
        .insert(changelog)
        .values({ version: 5, entity_type: "species", operation: "UPDATE" });
      const app = createApp({ db: copy.db });
      let bundle: Promise<Response> | undefined;
      await copy.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`lock table ${schema}.media in access exclusive mode`));
        bundle = Promise.resolve(app.request("/api/bundle"));
        const waiting = () =>
          tx.execute(
            sql.raw(
              `select 1 from pg_locks where relation = '${schema}.media'::regclass and not granted`,
            ),
          );
        await expect.poll(async () => (await waiting()).length, { timeout: 5000 }).toBe(1);
        await tx
          .insert(media)
          .values({ media_id: 1, species_id: 1, species_name: "x", download_link: "x" });
        await tx
          .insert(changelog)
          .values({ version: 6, entity_type: "media", operation: "CREATE" });
      });
      expect(await (await bundle)?.json()).toEqual({
        version: 5,
        species_en: [],
        species_tet: [],
        media: [],
      });
      const next = await (await app.request("/api/bundle")).json();
      expect(next).toMatchObject({ version: 6, media: [{ media_id: 1 }] });
      expect(await copy.db.select().from(changelog).where(gt(changelog.version, 5))).toHaveLength(
        1,
      );
    } finally {
      await copy.db.execute(sql.raw(`drop schema if exists ${schema} cascade`));
      await copy.close();
    }
  });
});
