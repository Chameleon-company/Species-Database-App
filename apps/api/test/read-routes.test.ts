import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db.ts";
import { changelog, media, model_releases, species_en, species_tet } from "../src/db/schema.ts";
import { parseOrigins } from "../src/cors.ts";
import { LOCAL_DATABASE_URL, createLocalDb } from "./local-db.ts";
import { asBundleModel, release } from "./model-release.ts";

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
  model: unknown;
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
        expect(Object.keys(body).sort()).toEqual([
          "media",
          "model",
          "species_en",
          "species_tet",
          "version",
        ]);
        expect(body.version).toBe(9);
        expect(body.species_en).toEqual(await tx.select().from(species_en));
        expect(body.species_en).toContainEqual(expect.objectContaining(UNICODE));
        expect(body.species_tet).toEqual(await tx.select().from(species_tet));
        expect(body.media).toEqual(await tx.select().from(media));
        expect(body.model).toBeNull();
      },
      async (tx) => {
        // A release published on the local stack must not change what this test sees.
        await tx.delete(model_releases);
        await tx.insert(species_en).values(UNICODE);
      },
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

// SDA-B21: the bundle carries the model that phones should run.
describe("GET /api/bundle model", () => {
  /** The ids of the first two species, which the test labels point at. */
  async function twoSpecies(tx: Db): Promise<[number, number]> {
    const rows = await tx
      .select({ id: species_en.species_id })
      .from(species_en)
      .orderBy(species_en.species_id)
      .limit(2);
    const [first, second] = rows.map((row) => row.id);
    if (first === undefined || second === undefined) {
      throw new Error("The local database needs two species. Run `pnpm supabase db reset`.");
    }
    return [first, second];
  }

  it("is null when no release exists", () =>
    withChangelog(
      [],
      async (get) => expect((await get("/api/bundle")).body.model).toBeNull(),
      (tx) => tx.delete(model_releases),
    ));

  it("is the newest active release, with labels in output order", async () => {
    let newest: typeof model_releases.$inferInsert | undefined;
    await withChangelog(
      [],
      async (get) => {
        const { status, body } = await get("/api/bundle");
        expect(status).toBe(200);
        expect(newest).toBeDefined();
        expect(body.model).toEqual(newest && asBundleModel(newest));
      },
      async (tx) => {
        await tx.delete(model_releases);
        const ids = await twoSpecies(tx);
        newest = release("2026.12.2", "b", ids);
        await tx.insert(model_releases).values(release("2026.12.1", "a", ids));
        await tx.insert(model_releases).values(newest);
      },
    );
  });

  it("falls back to the release before when the newest one is retired", async () => {
    let older: typeof model_releases.$inferInsert | undefined;
    await withChangelog(
      [],
      async (get) => {
        expect(older).toBeDefined();
        expect((await get("/api/bundle")).body.model).toEqual(older && asBundleModel(older));
      },
      async (tx) => {
        await tx.delete(model_releases);
        const ids = await twoSpecies(tx);
        older = release("2026.12.1", "a", ids);
        await tx.insert(model_releases).values(older);
        await tx.insert(model_releases).values(release("2026.12.2", "b", ids, { active: false }));
      },
    );
  });

  it("is null when every release is retired", () =>
    withChangelog(
      [],
      async (get) => expect((await get("/api/bundle")).body.model).toBeNull(),
      async (tx) => {
        await tx.delete(model_releases);
        await tx
          .insert(model_releases)
          .values(release("2026.12.1", "a", await twoSpecies(tx), { active: false }));
      },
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
      "a model row",
      [{ version: 2 }, { version: 3, entity_id: 1, entity_type: "model", operation: "CREATE" }],
      1,
      { up_to_date: false, force_bundle: true, latest_version: 3, reason: "model_changed" },
    ],
    [
      "only a model row",
      [{ version: 4, entity_id: 2, entity_type: "model", operation: "UPDATE" }],
      3,
      { up_to_date: false, force_bundle: true, latest_version: 4, reason: "model_changed" },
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
      for (const text of [
        "",
        "abc",
        "1.5",
        "1e3",
        "1__0",
        "_1",
        "--1",
        "%00",
        "3%00",
        "%EF%BB%BF5",
      ]) {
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
      for (const text of [
        "5",
        "+5",
        "%205%20",
        "%095%0A",
        "%C2%A05",
        "%E3%80%805",
        "%C2%855",
        "0_5",
        "005",
        "%2B5",
      ]) {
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

  it("returns more than 1000 rows", () =>
    withChangelog(
      [],
      async (get) => {
        expect((await get<unknown[]>("/upload-media")).body.length).toBeGreaterThan(1000);
      },
      (tx) =>
        tx.insert(media).values(
          Array.from({ length: 1001 }, () => ({
            species_id: 3,
            species_name: "x",
            media_type: "image",
            download_link: "x",
          })),
        ),
    ));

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

describe("a path that no route has", () => {
  const app = createApp({ db: local.db });

  it.each([
    "/nope",
    "/api/bundle/",
    "/api/Bundle",
    "/api/species/abc",
    "//api/bundle",
    "/api//bundle",
  ])("%s gets 404", async (path) => {
    const res = await app.request(`http://localhost${path}`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "endpoint not found" });
  });
  it("answers 404 to every method", async () => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
      expect([method, (await app.request("/nope", { method })).status]).toEqual([method, 404]);
    }
  });

  it("answers a preflight on a path that no route has with 204", async () => {
    const allowed = createApp({ db: local.db, corsOrigins: [ORIGIN] });
    const res = await allowed.request("/nope", {
      method: "OPTIONS",
      headers: { Origin: ORIGIN, "Access-Control-Request-Method": "GET" },
    });
    expect(res.status).toBe(204);
  });
});

/** The HEAD status of each GET route. The sync routes answer 400 without `since_version`. */
const HEAD_STATUS: Record<string, number> = {
  "/api/bundle": 200,
  "/api/health": 200,
  "/api/resolve-image": 401,
  "/api/species/changes": 400,
  "/api/species/incremental": 400,
  "/health": 200,
  "/privacy": 200,
  "/upload-media": 401,
};

describe("every GET route", () => {
  it("answers 405 with Allow to other methods, and lists the methods for OPTIONS", async () => {
    const app = createApp({ db: local.db, privacyPage: "" });
    const paths = [...new Set(app.routes.filter((r) => r.method === "GET").map((r) => r.path))];
    expect(paths.sort()).toEqual([
      "/api/bundle",
      "/api/health",
      "/api/resolve-image",
      "/api/species/changes",
      "/api/species/incremental",
      "/health",
      "/privacy",
      "/upload-media",
    ]);
    const allow = "OPTIONS, HEAD, GET";
    for (const path of paths) {
      for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
        const res = await app.request(path, { method });
        expect([path, method, res.status, res.headers.get("allow"), await res.json()]).toEqual([
          path,
          method,
          405,
          allow,
          { error: "method not allowed" },
        ]);
      }
      const status = HEAD_STATUS[path];
      const head = await app.request(path, { method: "HEAD" });
      expect([path, head.status, await head.text()]).toEqual([path, status, ""]);
      const options = await app.request(path, { method: "OPTIONS" });
      expect([path, options.status, options.headers.get("allow")]).toEqual([path, 200, allow]);
    }
  });
});

describe("GET /health", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits 3 seconds for the database, then answers 500", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = vi.fn(() => new Promise(() => {}));
    const never = { select: () => never, from: () => never, limit: () => never, execute };
    let answer: Response | undefined;
    const request = Promise.resolve(createApp({ db: never as unknown as Db }).request("/health"));
    void request.then((res) => (answer = res));
    await vi.advanceTimersByTimeAsync(2999);
    // The species read and the trigger check start together and share the 3 seconds.
    expect(execute).toHaveBeenCalledTimes(2);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    const res = await request;
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ status: "unhealthy", database: "disconnected" });
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(
      "health check failed:",
      expect.objectContaining({ message: "no answer in 3000 ms" }),
    );
  });

  /** Runs `work` on an app after `change` ran in a transaction, then rolls the change back. */
  async function afterChange(
    change: string,
    work: (app: ReturnType<typeof createApp>) => Promise<void>,
  ) {
    const run = local.db.transaction(async (tx) => {
      await tx.execute(sql.raw(change));
      await work(createApp({ db: tx as unknown as Db }));
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  }

  it("answers 200 when all eight sync triggers work", async () => {
    await afterChange("select 1", async (app) => {
      const res = await app.request("/health");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "healthy", database: "connected" });
    });
  });

  it.each([
    [
      "a dropped trigger",
      "drop trigger species_en_sync_change on public.species_en",
      "species_en_sync_change",
    ],
    [
      "a dropped model trigger",
      "drop trigger model_releases_sync_change on public.model_releases",
      "model_releases_sync_change",
    ],
    [
      "a disabled trigger",
      "alter table public.media disable trigger media_sync_truncate",
      "media_sync_truncate",
    ],
    [
      "a replica-only trigger",
      "alter table public.species_tet enable replica trigger species_tet_sync_change",
      "species_tet_sync_change",
    ],
  ])(
    "answers 503 for %s, and the log names it but the answer does not",
    async (_, change, name) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await afterChange(change, async (app) => {
        const res = await app.request("/health");
        expect(res.status).toBe(503);
        const body = await res.json();
        expect(body).toEqual({
          status: "unhealthy",
          database: "connected",
          sync_triggers: "missing",
        });
        expect(JSON.stringify(body)).not.toContain(name);
      });
      expect(log).toHaveBeenCalledWith(
        "health check failed: sync triggers missing or disabled:",
        name,
      );
    },
  );
});

describe("database errors", () => {
  const offline = createDb("postgresql://postgres:postgres@%2Fnonexistent-socket-dir/postgres");
  afterAll(() => offline.close());
  const failure = { error: "internal server error", type: "APIError" };

  it.each<[string, object]>([
    ["/api/bundle", failure],
    [changes(1), failure],
    [incremental(1), failure],
    ["/upload-media", failure],
    ["/health", { status: "unhealthy", database: "disconnected" }],
  ])("%s answers 500 with fixed text, and the log has the error", async (path, body) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const app = createApp({
        db: offline.db,
        corsOrigins: [ORIGIN],
        guardAdmin: (_, next) => next(),
      });
      for (const origin of [ORIGIN, "https://evil.example", undefined]) {
        log.mockClear();
        const res = await app.request(path, { headers: origin ? { Origin: origin } : {} });
        expect(res.status).toBe(500);
        expect(await res.json()).toEqual(body);
        const allowed = origin === ORIGIN ? ORIGIN : null;
        expect(res.headers.get("access-control-allow-origin")).toBe(allowed);
        expect(res.headers.get("vary")).toContain("Origin");
        expect(log).toHaveBeenCalledOnce();
        expect(log.mock.calls[0]?.[1]).toBeInstanceOf(Error);
      }
    } finally {
      log.mockRestore();
    }
  });

  it.each(["2147483648", "-2147483649", "9".repeat(400)])(
    "a since_version of %s, outside the integer range, returns 500",
    async (text) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        for (const path of [changes(text), incremental(text)]) {
          const res = await createApp({ db: local.db }).request(path);
          expect(res.status).toBe(500);
          expect(await res.json()).toEqual(failure);
        }
        expect(log).toHaveBeenCalledTimes(2);
      } finally {
        log.mockRestore();
      }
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

  it("an allowed origin can read the ETag of the bundle, and a refused one gets no header", async () => {
    const allowed = await app.request("/api/bundle", { headers: { Origin: ORIGIN } });
    expect(allowed.headers.get("access-control-expose-headers")).toBe("ETag");
    expect(allowed.headers.get("etag")).toMatch(/^W\/"v\d+"$/);
    const refused = await app.request("/api/bundle", {
      headers: { Origin: "https://evil.example" },
    });
    expect(refused.headers.get("access-control-expose-headers")).toBeNull();
  });

  it("a 304 also exposes the ETag", async () => {
    const first = await app.request("/api/bundle");
    const etag = first.headers.get("etag") ?? "";
    const res = await app.request("/api/bundle", {
      headers: { Origin: ORIGIN, "If-None-Match": etag },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get("access-control-expose-headers")).toBe("ETag");
  });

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

  /** The Vary header of GET and POST `path` on `target`, for an allowed, a refused and a missing origin. */
  async function varies(target: typeof app, path: string) {
    const vary: [string, string | undefined, string | null][] = [];
    for (const origin of [ORIGIN, "https://evil.example", undefined]) {
      for (const method of ["GET", "POST"]) {
        const headers = origin ? { Origin: origin } : new Headers();
        const res = await target.request(path, { method, headers });
        vary.push([method, origin, res.headers.get("vary")]);
      }
    }
    return vary;
  }

  it.each(["/api/health", "/nope", "/upload-media", "/api/species/changes"])(
    "%s has Vary: Origin for every origin",
    async (path) => {
      for (const [method, origin, vary] of await varies(app, path)) {
        expect([method, origin, vary]).toEqual([method, origin, expect.stringContaining("Origin")]);
      }
    },
  );

  it("the allow-list ignores case", async () => {
    const res = await app.request("/api/health", { headers: { Origin: "HTTP://LOCALHOST:5173" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("HTTP://LOCALHOST:5173");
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

  it.each([
    ["", []],
    [undefined, []],
    [" https://a.test , https://b.test/,,", ["https://a.test", "https://b.test/"]],
  ])("parseOrigins(%j) gives %j", (list, origins) => {
    expect(parseOrigins(list)).toEqual(origins);
  });

  it("no origin is allowed when the list is empty", async () => {
    const closed = createApp({ db: local.db, corsOrigins: [] });
    const res = await closed.request("/api/health", { headers: { Origin: ORIGIN } });
    expect(corsHeaders(res)).toEqual([]);
  });
});

/** Runs only in GitHub Actions, because it commits rows. They go to a schema of its own, which it drops. */
describe.runIf(process.env.GITHUB_ACTIONS)("a write during a read", () => {
  const schema = `read_test_${process.pid}`;
  const url = new URL(LOCAL_DATABASE_URL);
  url.searchParams.set("search_path", schema);
  const copy = createDb(url.href);
  const app = createApp({ db: copy.db });
  const run = (text: string) => copy.db.execute(sql.raw(text));

  beforeAll(async () => {
    await run(`create schema ${schema}`);
    // Every table that `readBundle` reads, including the model releases of SDA-B21.
    for (const table of ["species_en", "species_tet", "media", "changelog", "model_releases"]) {
      await run(`create table ${schema}.${table} (like public.${table} including defaults)`);
    }
  });
  afterAll(async () => {
    await run(`drop schema if exists ${schema} cascade`);
    await copy.close();
  });
  beforeEach(async () => {
    await run(
      `truncate ${schema}.species_en, ${schema}.species_tet, ${schema}.media, ${schema}.changelog, ${schema}.model_releases`,
    );
    await copy.db
      .insert(changelog)
      .values({ version: 5, entity_id: 1, entity_type: "species", operation: "UPDATE" });
    await copy.db.insert(species_en).values({
      species_id: 1,
      scientific_name: "old",
      common_name: "x",
      leaf_type: "x",
      fruit_type: "x",
    });
  });

  /** Requests `path`, then runs `write` while the request waits for a lock on `table`. */
  async function during(
    table: string,
    path: string,
    write: (tx: Parameters<Parameters<typeof copy.db.transaction>[0]>[0]) => Promise<unknown>,
  ) {
    let answer: Promise<Response> | undefined;
    await copy.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`lock table ${schema}.${table} in access exclusive mode`));
      answer = Promise.resolve(app.request(path));
      const waiting = async () =>
        (
          await tx.execute(
            sql.raw(
              `select 1 from pg_locks where relation = '${schema}.${table}'::regclass and not granted`,
            ),
          )
        ).length;
      await expect.poll(waiting, { timeout: 5000 }).toBe(1);
      await write(tx);
    });
    if (!answer) throw new Error("no answer");
    return (await answer).json();
  }

  it("GET /api/bundle does not mix the old and the new data", async () => {
    const body = await during("media", "/api/bundle", async (tx) => {
      await tx
        .insert(media)
        .values({ media_id: 1, species_id: 1, species_name: "x", download_link: "x" });
      await tx.insert(changelog).values({ version: 6, entity_type: "media", operation: "CREATE" });
    });
    expect(body).toMatchObject({
      version: 5,
      species_en: [{ species_id: 1 }],
      media: [],
      model: null,
    });
    const next = await (await app.request("/api/bundle")).json();
    expect(next).toMatchObject({ version: 6, media: [{ media_id: 1 }] });
  });

  it("GET /api/species/incremental does not mix the old and the new data", async () => {
    const body = await during(
      "species_en",
      "/api/species/incremental?since_version=0",
      async (tx) => {
        await tx
          .update(species_en)
          .set({ scientific_name: "new" })
          .where(eq(species_en.species_id, 1));
        await tx
          .insert(changelog)
          .values({ version: 6, entity_id: 1, entity_type: "species", operation: "UPDATE" });
      },
    );
    expect(body).toMatchObject({
      latest_version: 5,
      species_en: [{ species_id: 1, scientific_name: "old" }],
    });
  });
});
