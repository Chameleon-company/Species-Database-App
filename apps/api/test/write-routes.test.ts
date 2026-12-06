import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db.ts";
import { media, species_en, species_tet } from "../src/db/schema.ts";
import type { Storage } from "../src/storage.ts";
import { LOCAL_DATABASE_URL, createLocalDb } from "./local-db.ts";

const local = createLocalDb();
afterAll(() => local.close());

const undo = new Error("undo");
const TEXT_FIELDS = [
  "scientific_name",
  "common_name",
  "etymology",
  "habitat",
  "identification_character",
  "leaf_type",
  "fruit_type",
  "phenology",
  "seed_germination",
  "pest",
  "definition",
];

/** What the admin sends for a species. */
const speciesBody = (changes: Record<string, unknown> = {}) => ({
  ...Object.fromEntries(TEXT_FIELDS.map((name) => [name, `${name} é`])),
  ...Object.fromEntries(TEXT_FIELDS.map((name) => [`${name}_tetum`, `${name} tet`])),
  ...changes,
});

type Call = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: unknown }>;

/** Runs `work` on an app whose database is one transaction on the local stack, then rolls it back. */
async function rolledBack(work: (call: Call, tx: Db) => Promise<void>) {
  const run = local.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const app = createApp({ db, guardAdmin: (_, next) => next() });
    const call: Call = async (method, path, body) => {
      const res = await app.request(path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    await work(call, db);
    throw undo;
  });
  await expect(run).rejects.toBe(undo);
}

const addSpecies = async (tx: Db, name: string) => {
  const row = { scientific_name: name, common_name: "c", leaf_type: "l", fruit_type: "f" };
  const [en] = await tx.insert(species_en).values(row).returning();
  if (!en) throw new Error("no row");
  await tx.insert(species_tet).values({ ...row, common_name: "ct", species_id: en.species_id });
  return en.species_id;
};

const addMedia = async (tx: Db, species_id: number, name: string) => {
  const [row] = await tx
    .insert(media)
    .values({
      species_id,
      species_name: name,
      media_type: "image",
      download_link: "http://old",
      streaming_link: "http://old",
      alt_text: "alt",
    })
    .returning();
  if (!row) throw new Error("no row");
  return row.media_id;
};

const inEnglish = (tx: Db, id: number) =>
  tx.select().from(species_en).where(eq(species_en.species_id, id));
const inTetum = (tx: Db, id: number) =>
  tx.select().from(species_tet).where(eq(species_tet.species_id, id));
const inMedia = async (tx: Db, id: number) =>
  (await tx.select().from(media).where(eq(media.media_id, id)))[0];

describe("every admin write route", () => {
  const routes: [string, string][] = [
    ["POST", "/species"],
    ["PUT", "/api/species/1"],
    ["DELETE", "/api/species/1"],
    ["POST", "/upload-media/file"],
    ["PUT", "/upload-media/1"],
    ["DELETE", "/upload-media/1"],
  ];
  const untouchable = new Proxy({} as Db, {
    get: () => () => {
      throw new Error("the database was used");
    },
  });
  const storage = new Proxy({} as Storage, {
    get: () => () => {
      throw new Error("storage was used");
    },
  });

  it.each(routes)(
    "%s %s answers 401 with the real guard, and reads no body",
    async (method, path) => {
      const app = createApp({ db: untouchable, storage });
      for (const headers of [
        {},
        { Authorization: "" },
        { Authorization: "x" },
        { Authorization: "Bearer x" },
      ]) {
        let pulled = 0;
        const body = new ReadableStream({ pull: () => void (pulled += 1) }, { highWaterMark: 0 });
        const init = {
          method,
          body,
          duplex: "half",
          headers: {
            ...(path.endsWith("/file") && { "Content-Type": "multipart/form-data; boundary=x" }),
            ...headers,
          },
        };
        const res = await app.request(path, init as RequestInit);
        expect([path, res.status, pulled]).toEqual([path, 401, 0]);
      }
    },
  );

  const jsonRoutes = routes.filter(
    ([method, path]) => method !== "DELETE" && !path.endsWith("/file"),
  );
  const MB = 1024 * 1024;
  const json = { "Content-Type": "application/json" };

  it.each(jsonRoutes)(
    "%s %s answers 413 to a Content-Length over 1 MB, and reads no body",
    async (method, path) => {
      const app = createApp({ db: untouchable, guardAdmin: (_, next) => next() });
      let pulled = 0;
      const body = new ReadableStream({ pull: () => void (pulled += 1) }, { highWaterMark: 0 });
      const headers = { ...json, "Content-Length": String(MB + 1) };
      const init = { method, body, duplex: "half", headers } as RequestInit;
      const res = await app.request(path, init);
      expect([res.status, await res.json(), pulled]).toEqual([
        413,
        { error: "the JSON body is too large" },
        0,
      ]);
    },
  );

  it.each(
    jsonRoutes.flatMap(([method, path]) => [
      [method, path, "no Content-Length", {}],
      [method, path, "a Content-Length of 100", { "Content-Length": "100" }],
    ]),
  )("%s %s stops reading past 1 MB with %s and answers 413", async (method, path, _, length) => {
    const app = createApp({ db: untouchable, guardAdmin: (_, next) => next() });
    let sent = 0;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const body = new ReadableStream({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const headers = { ...json, ...length };
    const init = { method, body, duplex: "half", headers } as RequestInit;
    const res = await app.request(path, init);
    expect([res.status, await res.json()]).toEqual([413, { error: "the JSON body is too large" }]);
    expect(sent).toBeLessThan(2 * MB);
  });

  it.each([
    ["no Content-Length", {}],
    ["its Content-Length", { "Content-Length": String(MB) }],
  ])("reads a JSON body of exactly 1 MB with %s", async (_, length) => {
    const app = createApp({ db: untouchable, guardAdmin: (_, next) => next() });
    const text = '{"common_name":1}';
    const body = text + " ".repeat(MB - text.length);
    const headers = { ...json, ...length };
    const res = await app.request("/species", { method: "POST", body, headers });
    expect(res.status).toBe(400);
    expect(await res.json()).not.toEqual({ error: "missing Json body" });
  });

  it.each([
    ["/species", "OPTIONS, POST"],
    ["/api/species/1", "OPTIONS, PUT, DELETE"],
    ["/upload-media", "OPTIONS, HEAD, GET"],
    ["/upload-media/file", "OPTIONS, POST"],
    ["/upload-media/1", "OPTIONS, PUT, DELETE"],
  ])("%s lists %s for 405 and OPTIONS", async (path, allow) => {
    const app = createApp({ db: untouchable });
    for (const method of ["PATCH", "GET"]) {
      if (path === "/upload-media" && method === "GET") continue;
      const res = await app.request(path, { method });
      expect([path, method, res.status, res.headers.get("allow")]).toEqual([
        path,
        method,
        405,
        allow,
      ]);
    }
    const options = await app.request(path, { method: "OPTIONS" });
    expect([options.status, options.headers.get("allow")]).toEqual([200, allow]);
    const post = await app.request("/upload-media", { method: "POST" });
    expect([post.status, post.headers.get("allow")]).toEqual([405, "OPTIONS, HEAD, GET"]);
  });
});

describe("POST /species", () => {
  it("writes the English and the Tetum row, and the definition is empty by default", () =>
    rolledBack(async (call, tx) => {
      const body: Record<string, unknown> = speciesBody({ definition: "keep" });
      delete body.definition_tetum;
      expect(await call("POST", "/species", body)).toEqual({ status: 200, body: "Created" });
      const [en] = await tx
        .select()
        .from(species_en)
        .where(eq(species_en.scientific_name, "scientific_name é"));
      expect(en).toMatchObject({
        common_name: "common_name é",
        definition: "keep",
        pest: "pest é",
      });
      expect(await inTetum(tx, en?.species_id ?? 0)).toMatchObject([
        {
          species_id: en?.species_id,
          common_name: "common_name tet",
          definition: "",
          habitat: "habitat tet",
        },
      ]);
    }));

  it.each([
    ["a missing mandatory field", { leaf_type: undefined }, "leaf_type"],
    ["a missing optional field", { habitat_tetum: undefined }, "habitat_tetum"],
    ["an empty mandatory field", { common_name_tetum: "" }, "common_name_tetum"],
    ["a mandatory field with only spaces", { leaf_type: "  " }, "leaf_type"],
    ["a null mandatory field", { fruit_type: null }, "fruit_type"],
    ["a number", { habitat: 5 }, "habitat"],
    ["a list", { pest_tetum: ["x"] }, "pest_tetum"],
    ["a lone surrogate", { habitat: "\ud800" }, "habitat"],
    ["a NUL character", { pest: "a\0b" }, "pest"],
    ["a text one character too long", { common_name_tetum: "é".repeat(101) }, "common_name_tetum"],
  ])("answers 400 for %s, and writes nothing", (_, changes, field) =>
    rolledBack(async (call, tx) => {
      const before = await tx.$count(species_en);
      const { status, body } = await call("POST", "/species", speciesBody(changes));
      expect([status, body]).toEqual([
        400,
        { error: expect.stringContaining(`string: ${field}`) as string },
      ]);
      expect(await tx.$count(species_en)).toBe(before);
    }),
  );

  it.each(["{", "[1]", "null", '"x"', "{}"])("answers 400 for the body %s", (body) =>
    rolledBack(async (call) => {
      expect((await call("POST", "/species", body)).status).toBe(400);
    }),
  );

  it("answers 409 for a name that exists, and writes nothing", () =>
    rolledBack(async (call, tx) => {
      await addSpecies(tx, "Twice");
      const { status, body } = await call(
        "POST",
        "/species",
        speciesBody({ scientific_name: "Twice" }),
      );
      expect([status, body]).toEqual([
        409,
        { error: "Error the scientific name'Twice' is already there" },
      ]);
    }));
});

describe("a write that fails in the second language", () => {
  /** `db` where every write to species_tet fails. */
  const withoutTetum = (db: Db): Db =>
    new Proxy(db, {
      get: (target, key) => {
        if (key === "transaction") {
          return (work: (inner: Db) => Promise<unknown>) =>
            target.transaction((inner) => work(withoutTetum(inner as unknown as Db)));
        }
        if (key === "insert" || key === "update") {
          return (table: typeof species_tet) => {
            if (table === species_tet) throw new Error("secret database text");
            return target[key](table);
          };
        }
        return Reflect.get(target, key) as unknown;
      },
    });

  it.each([
    ["POST /species", "POST", () => "/species", speciesBody({ scientific_name: "Half" })],
    [
      "PUT /api/species/:id",
      "PUT",
      (id: number) => `/api/species/${id}`,
      { scientific_name: "Half", habitat: "half", habitat_tetum: "x" },
    ],
  ])("%s leaves neither row, and the answer has no database text", (_, method, path, body) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return rolledBack(async (_call, tx) => {
      const id = await addSpecies(tx, "Whole");
      const photo = await addMedia(tx, id, "Whole");
      const before = await tx.$count(species_en);
      const app = createApp({ db: withoutTetum(tx), guardAdmin: (_c, next) => next() });
      const res = await app.request(path(id), {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      expect([res.status, await res.json()]).toEqual([
        500,
        { error: "internal server error", type: "APIError" },
      ]);
      expect(await tx.$count(species_en)).toBe(before);
      expect((await inEnglish(tx, id))[0]).toMatchObject({
        scientific_name: "Whole",
        habitat: null,
      });
      expect((await inMedia(tx, photo))?.species_name).toBe("Whole");
    }).finally(() => log.mockRestore());
  });
});

describe("PUT /api/species/:id", () => {
  it("changes only the fields that are sent, in both languages", () =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Edited");
      const body = { habitat: "h", pest: null, common_name_tetum: "", habitat_tetum: "th" };
      expect(await call("PUT", `/api/species/${id}`, body)).toEqual({
        status: 200,
        body: { status: "updated", species_id: id },
      });
      expect((await inEnglish(tx, id))[0]).toMatchObject({
        scientific_name: "Edited",
        habitat: "h",
        pest: null,
      });
      expect((await inTetum(tx, id))[0]).toMatchObject({ common_name: "", habitat: "th" });
    }));

  it.each([
    ["no English field", { habitat_tetum: "x" }, "no english fields provided"],
    ["no Tetum field", { habitat: "x" }, "no tetum fields provided"],
  ])("with %s answers 400 before it writes", (_, body, error) =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Kept");
      const answer = await call("PUT", `/api/species/${id}`, body);
      expect(answer).toEqual({ status: 400, body: { error } });
      expect((await inEnglish(tx, id))[0]?.habitat).toBeNull();
    }),
  );

  it.each([
    ["null", { common_name: null, habitat_tetum: "x" }],
    ["a number", { habitat: 5, habitat_tetum: "x" }],
    ["an empty scientific name", { scientific_name: "", habitat_tetum: "x" }],
    ["a blank scientific name", { scientific_name: " \t", habitat_tetum: "x" }],
  ])("with %s in a field answers 400", (_, body) =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Kept");
      expect((await call("PUT", `/api/species/${id}`, body)).status).toBe(400);
    }),
  );

  it("answers 404 for a missing English or Tetum row, and writes nothing", () =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Half");
      await tx.delete(species_tet).where(eq(species_tet.species_id, id));
      const body = { habitat: "x", habitat_tetum: "x" };
      expect(await call("PUT", `/api/species/${id}`, body)).toEqual({
        status: 404,
        body: { error: "tetum species not found" },
      });
      expect((await inEnglish(tx, id))[0]?.habitat).toBeNull();
      expect((await call("PUT", "/api/species/987654321", body)).status).toBe(404);
    }));

  it("holds a text at the column limit, counted in characters", () =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Long");
      const body = { common_name: "😀".repeat(100), habitat_tetum: "x" };
      expect((await call("PUT", `/api/species/${id}`, body)).status).toBe(200);
      expect((await inEnglish(tx, id))[0]?.common_name).toBe(body.common_name);
    }));

  it("a new scientific name also goes to the media rows of the species, and to no other", () =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Old name");
      const photo = await addMedia(tx, id, "Old name");
      const other = await addMedia(tx, await addSpecies(tx, "Other"), "Other");
      const body = { scientific_name: "New name", habitat_tetum: "x" };
      expect((await call("PUT", `/api/species/${id}`, body)).status).toBe(200);
      expect((await inMedia(tx, photo))?.species_name).toBe("New name");
      expect((await inMedia(tx, other))?.species_name).toBe("Other");
    }));

  it("repairs a media row that still has an old name, also when the name does not change", () =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Same");
      const photo = await addMedia(tx, id, "Before the rename in Flask");
      const body = { scientific_name: "Same", habitat_tetum: "x" };
      expect((await call("PUT", `/api/species/${id}`, body)).status).toBe(200);
      expect((await inMedia(tx, photo))?.species_name).toBe("Same");
    }));

  it("edits a species whose name differs from another one only in case", () =>
    rolledBack(async (call, tx) => {
      await addSpecies(tx, "Acacia");
      const id = await addSpecies(tx, "acacia");
      const body = { scientific_name: "acacia", habitat: "h", habitat_tetum: "x" };
      expect((await call("PUT", `/api/species/${id}`, body)).status).toBe(200);
      expect((await inEnglish(tx, id))[0]?.habitat).toBe("h");
    }));

  it("answers 409 for the name of another species, and writes nothing", () =>
    rolledBack(async (call, tx) => {
      await addSpecies(tx, "Taken");
      const id = await addSpecies(tx, "Mine");
      const body = { scientific_name: "Taken", habitat: "h", habitat_tetum: "x" };
      expect((await call("PUT", `/api/species/${id}`, body)).status).toBe(409);
      const other = { ...body, scientific_name: "tAKEN" };
      expect((await call("PUT", `/api/species/${id}`, other)).status).toBe(409);
      const count = await tx.$count(species_en);
      expect(
        (await call("POST", "/species", speciesBody({ scientific_name: "TAKEN" }))).status,
      ).toBe(409);
      expect(await tx.$count(species_en)).toBe(count);
      expect((await inEnglish(tx, id))[0]).toMatchObject({
        scientific_name: "Mine",
        habitat: null,
      });
      const same = { ...body, scientific_name: "MINE" };
      expect((await call("PUT", `/api/species/${id}`, same)).status).toBe(200);
    }));
});

describe("an id that no row can have", () => {
  it.each(["abc", "1x", "-1", "2147483648", "99999999999999999999"])(
    "answers 404 for the id %s",
    (id) =>
      rolledBack(async (call) => {
        for (const [method, path, body] of [
          ["PUT", `/api/species/${id}`, speciesBody()],
          ["DELETE", `/api/species/${id}`],
          ["PUT", `/upload-media/${id}`, { alt_text: "x" }],
          ["DELETE", `/upload-media/${id}`],
        ] as const) {
          expect([path, (await call(method, path, body)).status]).toEqual([path, 404]);
        }
      }),
  );
});

describe("DELETE /api/species/:id", () => {
  it("removes the media rows, the Tetum row and the English row", () =>
    rolledBack(async (call, tx) => {
      const id = await addSpecies(tx, "Gone");
      const keep = await addSpecies(tx, "Kept");
      const file = await addMedia(tx, id, "Gone");
      const other = await addMedia(tx, keep, "Kept");
      expect(await call("DELETE", `/api/species/${id}`)).toEqual({
        status: 200,
        body: { status: "deleted" },
      });
      expect([await inEnglish(tx, id), await inTetum(tx, id), await inMedia(tx, file)]).toEqual([
        [],
        [],
        undefined,
      ]);
      expect([(await inEnglish(tx, keep)).length, await inMedia(tx, other)]).toMatchObject([
        1,
        { alt_text: "alt" },
      ]);
    }));

  it("answers 404 for an id that has no row", () =>
    rolledBack(async (call) => {
      expect(await call("DELETE", "/api/species/987654321")).toEqual({
        status: 404,
        body: { error: "species not found" },
      });
    }));
});

describe("PUT /upload-media/:id", () => {
  it("raises storage_version when the link changes, and sets streaming_link to it", () =>
    rolledBack(async (call, tx) => {
      const id = await addMedia(tx, await addSpecies(tx, "Media"), "Media");
      const put = (body: object) => call("PUT", `/upload-media/${id}`, body);
      expect(await put({ download_link: "http://new" })).toEqual({
        status: 200,
        body: { status: "updated" },
      });
      expect(await inMedia(tx, id)).toMatchObject({
        download_link: "http://new",
        streaming_link: "http://new",
        storage_version: 2,
      });
      await put({ alt_text: "caption", download_link: "http://new" });
      expect(await inMedia(tx, id)).toMatchObject({ alt_text: "caption", storage_version: 2 });
      await put({ alt_text: null });
      expect(await inMedia(tx, id)).toMatchObject({ alt_text: null, storage_version: 2 });
    }));

  it.each(["TECTONA%", "T_ctona grandis", "Tectona*"])(
    "species_name %s matches no species",
    (name) =>
      rolledBack(async (call, tx) => {
        const id = await addMedia(tx, await addSpecies(tx, "Wild"), "Wild");
        const answer = await call("PUT", `/upload-media/${id}`, { species_name: name });
        expect(answer).toEqual({ status: 400, body: { error: `Species '${name}' not found` } });
        expect(await inMedia(tx, id)).toMatchObject({ species_name: "Wild" });
      }),
  );

  it("species_name matches without case, and moves the row to that species and its name", () =>
    rolledBack(async (call, tx) => {
      const species_id = await addSpecies(tx, "Tectona Case");
      const id = await addMedia(tx, await addSpecies(tx, "Before"), "Before");
      expect(
        (await call("PUT", `/upload-media/${id}`, { species_name: "tectona CASE" })).status,
      ).toBe(200);
      expect(await inMedia(tx, id)).toMatchObject({ species_id, species_name: "Tectona Case" });
    }));

  it.each([
    ["media_type", "pdf"],
    ["media_type", null],
    ["alt_text", 5],
    ["alt_text", "a\0b"],
    ["download_link", 5],
    ["download_link", null],
    ["species_name", 5],
  ])("answers 400 for %s of %j", (key, value) =>
    rolledBack(async (call, tx) => {
      const id = await addMedia(tx, await addSpecies(tx, "Bad"), "Bad");
      const answer = await call("PUT", `/upload-media/${id}`, { [key]: value });
      expect(answer).toEqual({ status: 400, body: { error: `${key} is not valid` } });
    }),
  );

  it("answers 400 for no body, an empty body and no known key", () =>
    rolledBack(async (call) => {
      expect(await call("PUT", "/upload-media/1", "{")).toEqual({
        status: 400,
        body: { error: "missing JSON body" },
      });
      expect(await call("PUT", "/upload-media/1", {})).toEqual({
        status: 400,
        body: { error: "missing JSON body" },
      });
      expect((await call("PUT", "/upload-media/1", { x: 1 })).body).toEqual({
        error: "no fields given to update",
      });
    }));

  it.each([{ alt_text: "x" }, { download_link: "x" }])(
    "answers 404 for a missing row with %j",
    (body) =>
      rolledBack(async (call) => {
        expect(await call("PUT", "/upload-media/987654321", body)).toEqual({
          status: 404,
          body: { error: "media not found" },
        });
      }),
  );
});

describe("DELETE /upload-media/:id", () => {
  it("removes one row, then answers 404", () =>
    rolledBack(async (call, tx) => {
      const id = await addMedia(tx, await addSpecies(tx, "Gone"), "Gone");
      expect(await call("DELETE", `/upload-media/${id}`)).toEqual({
        status: 200,
        body: { status: "deleted", message: "Media removed" },
      });
      expect((await call("DELETE", `/upload-media/${id}`)).body).toEqual({
        error: "media not found",
      });
    }));
});

/** Runs only in GitHub Actions, because it commits rows. They go to a schema of its own, which it drops. */
describe.runIf(process.env.GITHUB_ACTIONS)("writes that run at the same time", () => {
  const schema = `write_test_${process.pid}`;
  const url = new URL(LOCAL_DATABASE_URL);
  url.searchParams.set("search_path", schema);
  const copy = createDb(url.href);
  const app = createApp({ db: copy.db, guardAdmin: (_, next) => next() });
  const run = (text: string) => copy.db.execute(sql.raw(text));
  const put = (path: string, body: object) =>
    app.request(path, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    await run(`create schema ${schema}`);
    for (const table of ["species_en", "species_tet", "media", "changelog"]) {
      await run(`create table ${schema}.${table} (like public.${table} including defaults)`);
    }
  });
  afterAll(async () => {
    await run(`drop schema if exists ${schema} cascade`);
    await copy.close();
  });
  beforeEach(async () => {
    await run(
      `truncate ${schema}.species_en, ${schema}.species_tet, ${schema}.media, ${schema}.changelog`,
    );
    await copy.db.insert(species_en).values(
      [1, 2].map((species_id) => ({
        species_id,
        scientific_name: `s${species_id}`,
        common_name: "c",
        leaf_type: "l",
        fruit_type: "f",
      })),
    );
    await copy.db.insert(species_tet).values(
      [1, 2].map((species_id) => ({
        species_id,
        scientific_name: "t",
        common_name: "c",
        leaf_type: "l",
        fruit_type: "f",
      })),
    );
    await copy.db.insert(media).values(
      [1, 2].map((media_id) => ({
        media_id,
        species_id: media_id,
        species_name: "x",
        download_link: "x",
        storage_version: 1,
      })),
    );
  });

  it("keeps every storage_version step of parallel link changes", async () => {
    const changes = Array.from({ length: 8 }, (_, i) =>
      Promise.resolve(put("/upload-media/1", { download_link: `http://${i}` })),
    );
    expect((await Promise.all(changes)).map((res) => res.status)).toEqual(Array(8).fill(200));
    const [row] = await copy.db.select().from(media).where(eq(media.media_id, 1));
    expect(row?.storage_version).toBe(9);
  });

  it("lets one save wait for the changelog before it touches any row", async () => {
    let waiting: Promise<Response> | undefined;
    await copy.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`lock table ${schema}.changelog in exclusive mode`));
      waiting = Promise.resolve(app.request("/api/species/1", { method: "DELETE" }));
      await expect
        .poll(
          async () =>
            (
              await tx.execute(
                sql.raw(
                  `select 1 from pg_locks where relation = '${schema}.changelog'::regclass and not granted`,
                ),
              )
            ).length,
          { timeout: 5000 },
        )
        .toBe(1);
      expect(await tx.select().from(species_en).where(eq(species_en.species_id, 1))).toHaveLength(
        1,
      );
      await tx.update(species_en).set({ habitat: "held" }).where(eq(species_en.species_id, 1));
    });
    expect((await (await waiting)?.json()) as unknown).toEqual({ status: "deleted" });
    expect(await copy.db.select().from(species_en).where(eq(species_en.species_id, 1))).toEqual([]);
  });

  it("DELETE removes the media rows without a foreign key", async () => {
    expect((await app.request("/api/species/1", { method: "DELETE" })).status).toBe(200);
    expect(await copy.db.select().from(media)).toMatchObject([{ media_id: 2 }]);
  });
});
