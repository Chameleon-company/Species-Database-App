import { spawnSync } from "node:child_process";
import { asc, desc, gt, min, sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  copy,
  copyFile,
  devApiOrigin,
  devDatabaseUrl,
  filesOf,
  parseBundle,
  readRows,
  replaceRows,
  rewriteLink,
  rewriteRows,
  type Rows,
} from "../scripts/copy-prod-to-dev.ts";
import { changelog } from "../src/db/schema.ts";
import { createLocalDb } from "./local-db.ts";

const DEV = "tdiquvydwzxmtludjmpe";
const PROD = "oppcngtkhywxsazeqqet";
const POOLER = "aws-0-ap-southeast-1.pooler.supabase.com";
const DEV_ORIGIN = `https://${DEV}.supabase.co`;
const PROD_PUBLIC = `https://${PROD}.supabase.co/storage/v1/object/public/`;
const DEV_PUBLIC = `${DEV_ORIGIN}/storage/v1/object/public/`;

const local = createLocalDb();
afterAll(() => local.close());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("devApiOrigin", () => {
  it("accepts the dev project", () => {
    expect(devApiOrigin(DEV_ORIGIN)).toBe(DEV_ORIGIN);
    expect(devApiOrigin(`${DEV_ORIGIN}/`)).toBe(DEV_ORIGIN);
  });

  it.each([
    ["production", `https://${PROD}.supabase.co`],
    ["an unknown project", "https://abcdefghijklmnopqrst.supabase.co"],
    ["a lookalike suffix", `https://${DEV}.supabase.co.evil.com`],
    ["a lookalike prefix", `https://evil-${DEV}.supabase.co`],
    ["a lookalike domain", `https://${DEV}.supabase.com`],
    ["the dev ref as a user", `https://${DEV}.supabase.co@${PROD}.supabase.co`],
    ["the dev ref in the path", `https://${PROD}.supabase.co/${DEV}.supabase.co`],
    ["the dev ref in the query", `https://${PROD}.supabase.co?x=${DEV}.supabase.co`],
    ["plain http", `http://${DEV}.supabase.co`],
    ["another port", `https://${DEV}.supabase.co:8443`],
    ["the local stack", "http://127.0.0.1:54321"],
    ["text that is not a URL", DEV],
    ["an empty value", ""],
    ["no value", undefined],
  ])("refuses %s", (_, value) => {
    expect(() => devApiOrigin(value)).toThrow("DEV_SUPABASE_URL must be");
  });
});

describe("devDatabaseUrl", () => {
  const pooler = (user: string, host = POOLER, rest = ":5432/postgres") =>
    `postgresql://${user}:p%40ss@${host}${rest}`;

  it("rebuilds the dev session pooler URL and keeps the password encoding", () => {
    const url = `postgresql://postgres.${DEV}:p%40ss@${POOLER}:5432/postgres`;
    expect(devDatabaseUrl(pooler(`postgres.${DEV}`))).toBe(url);
  });

  it.each([
    ["production", pooler(`postgres.${PROD}`)],
    ["the production direct host", `postgresql://postgres:p@db.${PROD}.supabase.co:5432/postgres`],
    ["an unknown project", pooler("postgres.abcdefghijklmnopqrst")],
    ["another role", pooler(`service_role.${DEV}`)],
    ["a user with the dev ref inside", pooler(`postgres.${DEV}.${PROD}`)],
    ["a lookalike host", pooler(`postgres.${DEV}`, `${POOLER}.evil.com`)],
    ["a lookalike host prefix", pooler(`postgres.${DEV}`, `evil-${POOLER}`)],
    ["two hosts", pooler(`postgres.${DEV}`, `${POOLER},${PROD}.evil.com`)],
    ["a host query", pooler(`postgres.${DEV}`, POOLER, ":5432/postgres?host=evil.com")],
    ["a user query", pooler(`postgres.${DEV}`, POOLER, `:5432/postgres?user=postgres.${PROD}`)],
    ["an sslmode query", pooler(`postgres.${DEV}`, POOLER, ":5432/postgres?sslmode=disable")],
    ["no port", pooler(`postgres.${DEV}`, POOLER, "/postgres")],
    ["the transaction pooler", pooler(`postgres.${DEV}`, POOLER, ":6543/postgres")],
    ["another database", pooler(`postgres.${DEV}`, POOLER, ":5432/other")],
    ["the local stack", "postgresql://postgres:postgres@127.0.0.1:54322/postgres"],
    ["an https URL", `https://postgres.${DEV}:p@${POOLER}:5432/postgres`],
    ["an empty value", ""],
    ["no value", undefined],
  ])("refuses %s", (_, value) => {
    expect(() => devDatabaseUrl(value)).toThrow("DEV_DATABASE_URL must be");
  });

  it("does not repeat the value in the error", () => {
    try {
      devDatabaseUrl(`postgresql://postgres.${PROD}:hunter2@${POOLER}:5432/postgres`);
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("hunter2");
    }
  });
});

describe("the command", () => {
  it("refuses a production target before it does anything else", () => {
    const run = spawnSync(process.execPath, ["scripts/copy-prod-to-dev.ts"], {
      cwd: new URL("..", import.meta.url),
      env: {
        ...Object.fromEntries(
          ["PATH", "Path", "SystemRoot"].flatMap((name) =>
            process.env[name] === undefined ? [] : [[name, process.env[name]]],
          ),
        ),
        DEV_SUPABASE_URL: `https://${PROD}.supabase.co`,
        DEV_SUPABASE_KEY: "key",
        DEV_DATABASE_URL: `postgresql://postgres.${PROD}:hunter2@${POOLER}:5432/postgres`,
      },
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr.trim()).toBe(`DEV_SUPABASE_URL must be https://${DEV}.supabase.co.`);
    expect(run.stdout).toBe("");
  });
});

describe("rewriteLink", () => {
  it("points production Storage at dev and keeps the path encoding", () => {
    expect(rewriteLink(`${PROD_PUBLIC}media/videos/Alstonia%20scholaris.mp4`, DEV_ORIGIN)).toBe(
      `${DEV_PUBLIC}media/videos/Alstonia%20scholaris.mp4`,
    );
  });

  it("keeps a link to another host", () => {
    const link = "https://www.youtube.com/watch?v=abc";
    expect(rewriteLink(link, DEV_ORIGIN)).toBe(link);
  });

  it.each([
    ["a signed URL", `https://${PROD}.supabase.co/storage/v1/object/sign/media/a.mp4?token=x`],
    ["another bucket", `${PROD_PUBLIC}backups/a.sql`],
    ["a bucket with no file", `${PROD_PUBLIC}media/`],
    ["a path that leaves the bucket", `${PROD_PUBLIC}media/../../../auth/v1/x`],
    ["an encoded path that leaves the bucket", `${PROD_PUBLIC}media/%2e%2e/x`],
    ["a query", `${PROD_PUBLIC}media/a.mp4?download=1`],
    ["a trailing dot on the host", `${PROD_PUBLIC}media/a.mp4`.replace(".co/", ".co./")],
    ["a bad escape", `${PROD_PUBLIC}media/a%zz.mp4`],
    ["plain http", `${PROD_PUBLIC}media/a.mp4`.replace("https", "http")],
  ])("refuses %s", (_, link) => {
    expect(() => rewriteLink(link, DEV_ORIGIN)).toThrow("is a production URL, but not");
  });
});

const species = (species_id: number, common_name = "Ai-Teka") => ({
  species_id,
  scientific_name: "Tectona grandis",
  common_name,
  etymology: null,
  habitat: null,
  identification_character: null,
  leaf_type: "Simple",
  fruit_type: "Drupe",
  phenology: null,
  seed_germination: null,
  pest: null,
  definition: null,
});
const photo = (media_id: number, species_id: number, file = "a.webp") => ({
  media_id,
  species_id,
  species_name: "Tectona grandis",
  media_type: "image",
  download_link: `${PROD_PUBLIC}species_images/${file}`,
  streaming_link: `${PROD_PUBLIC}species_images/${file}`,
  alt_text: "",
  storage_version: 1,
});
const bundle = (): Rows => ({
  species_en: [species(2), species(1)],
  species_tet: [species(1)],
  media: [photo(7, 1), photo(3, 2, "b.webp")],
});

describe("parseBundle", () => {
  it("returns the rows in id order and drops the version", () => {
    const rows = parseBundle({ version: 529, ...bundle() });
    expect(rows.species_en.map((row) => row.species_id)).toEqual([1, 2]);
    expect(rows.media.map((row) => row.media_id)).toEqual([3, 7]);
    expect(rows).not.toHaveProperty("version");
  });

  it.each([
    ["null", null, "not an object"],
    ["an error answer", { error: "reading version failure" }, "no species_en rows"],
    ["an empty table", { ...bundle(), media: [] }, "no media rows"],
    [
      "a table at the API row limit",
      { ...bundle(), media: Array.from({ length: 1000 }, (_, id) => photo(id, 1)) },
      "may have cut some off",
    ],
    [
      "a column that dev does not have",
      { ...bundle(), species_en: [{ ...species(1), colour: "red" }] },
      "columns of the dev table",
    ],
    ["a null row", { ...bundle(), species_en: [null] }, "columns of the dev table"],
    [
      "an id as text",
      { ...bundle(), species_tet: [{ ...species(1), species_id: "1" }] },
      "whole number",
    ],
    ["a null id", { ...bundle(), media: [{ ...photo(1, 1), media_id: null }] }, "whole number"],
    ["media with no species", { ...bundle(), media: [photo(1, 99)] }, "no English species"],
    ["Tetum with no English", { ...bundle(), species_tet: [species(99)] }, "no English species"],
  ])("refuses %s", (_, value, message) => {
    expect(() => parseBundle(value)).toThrow(message);
  });
});

describe("rewriteRows and filesOf", () => {
  it("rewrites both links of every media row and lists each file once", () => {
    const rows = parseBundle(bundle());
    expect(JSON.stringify(rewriteRows(rows, DEV_ORIGIN))).not.toContain(PROD);
    expect(filesOf(rows)).toEqual(["species_images/b.webp", "species_images/a.webp"]);
  });
});

describe("copyFile", () => {
  const PATH = "species_images/a.webp";
  const info = (more = {}) => ({
    etag: '"abc"',
    size: 4,
    content_type: "image/webp",
    cache_control: "no-cache",
    metadata: {},
    ...more,
  });
  const missing = () => Response.json({ statusCode: "404", error: "not_found" }, { status: 400 });

  function stubStorage(dev: () => Response, body = "data") {
    const calls: Request[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const request = new Request(url, init);
      calls.push(request);
      if (request.url === `https://${PROD}.supabase.co/storage/v1/object/info/public/${PATH}`) {
        return Response.json(info());
      }
      if (request.url === `${DEV_ORIGIN}/storage/v1/object/info/public/${PATH}`) return dev();
      if (request.url === PROD_PUBLIC + PATH) {
        return new Response(body, { headers: { etag: 'W/"abc"' } });
      }
      return Response.json({ Key: PATH });
    });
    return calls;
  }
  const run = () => copyFile(PATH, { origin: DEV_ORIGIN, key: "dev-key" });

  it("uploads a missing file to dev and sends the key only there", async () => {
    const calls = stubStorage(missing);
    expect(await run()).toBe(true);

    const keyed = calls.filter((call) => call.headers.has("apikey"));
    expect(keyed.map((call) => `${call.method} ${call.url}`)).toEqual([
      `POST ${DEV_ORIGIN}/storage/v1/object/${PATH}`,
    ]);
    expect(calls.filter((call) => call.url.includes(PROD)).every((c) => c.method === "GET")).toBe(
      true,
    );
    expect(keyed[0]?.headers.get("content-type")).toBe("image/webp");
    expect(await keyed[0]?.text()).toBe("data");
  });

  it("skips the download and the upload when dev holds the same file", async () => {
    const calls = stubStorage(() => Response.json(info({ metadata: { source_etag: '"abc"' } })));
    expect(await run()).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("uploads again when dev holds an older version", async () => {
    stubStorage(() => Response.json(info({ metadata: { source_etag: '"old"' } })));
    expect(await run()).toBe(true);
  });

  it("fails when the download is not the file that production described", async () => {
    stubStorage(missing, "shorter or longer");
    await expect(run()).rejects.toThrow("changed in production during the copy");
  });
});

describe("copy and replaceRows", () => {
  const undo = new Error("undo");
  type Tx = Parameters<Parameters<typeof local.db.transaction>[0]>[0];

  /** Runs `work` in a transaction on the local database, then rolls it back. */
  async function rolledBack(work: (tx: Tx) => Promise<void>) {
    const run = local.db.transaction(async (tx) => {
      await work(tx);
      throw undo;
    });
    await expect(run).rejects.toBe(undo);
  }
  const latest = (tx: Tx) =>
    tx
      .select()
      .from(changelog)
      .orderBy(desc(changelog.version), desc(changelog.change_id))
      .limit(1);
  const next = () => rewriteRows(parseBundle(bundle()), DEV_ORIGIN);

  function stubNetwork({ isPublic = false, saveStatus = 200 } = {}) {
    const saves: { path: string; rows: unknown }[] = [];
    const keyedHosts = new Set<string>();
    let hasBucket = false;
    const info = { etag: '"abc"', size: 4, content_type: "image/webp", cache_control: "no-cache" };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const request = new Request(url, init);
      const { host, pathname } = new URL(request.url);
      if (request.headers.has("apikey")) keyedHosts.add(host);
      if (host === "species-database-api.onrender.com") return Response.json(bundle());
      if (pathname.includes("/object/info/public/")) {
        return Response.json({ ...info, metadata: { source_etag: '"abc"' } });
      }
      if (pathname === "/storage/v1/bucket") {
        hasBucket = true;
        return Response.json(await request.json());
      }
      if (pathname.startsWith("/storage/v1/bucket/")) {
        return hasBucket || isPublic
          ? Response.json({ public: isPublic })
          : Response.json({ statusCode: "404" }, { status: 400 });
      }
      saves.push({ path: pathname, rows: await request.json() });
      return Response.json({}, { status: saveStatus });
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    return { saves, keyedHosts };
  }
  const run = (tx: Tx) => copy(tx, { origin: DEV_ORIGIN, key: "dev-key" });

  it("saves the old rows, replaces them and forces a full bundle on every device", () =>
    rolledBack(async (tx) => {
      const before = await readRows(tx);
      const version = (await latest(tx))[0]?.version ?? 1;
      const { saves, keyedHosts } = stubNetwork();

      await run(tx);

      expect(saves).toHaveLength(1);
      expect(saves[0]?.path).toMatch(/^\/storage\/v1\/object\/dev-row-saves\/[\dTZ.-]+\.json$/);
      expect(saves[0]?.rows).toEqual(before);
      expect([...keyedHosts]).toEqual([`${DEV}.supabase.co`]);
      expect(await readRows(tx)).toEqual(next());

      const logged = await tx
        .select()
        .from(changelog)
        .where(gt(changelog.version, version))
        .orderBy(asc(changelog.version));
      // Only the database triggers write rows: one version each, and none without an id.
      expect(logged.map((row) => row.version)).toEqual(logged.map((_, i) => version + 1 + i));
      expect(logged.filter((row) => row.entity_id === null)).toEqual([]);
      // A media row makes /api/species/changes answer force_bundle.
      expect(logged.filter((row) => row.entity_type === "media")).toEqual(
        expect.arrayContaining(
          [3, 7].map((id) => expect.objectContaining({ entity_id: id, operation: "CREATE" })),
        ),
      );
    }));

  it("starts above version 1, which a device holds when the changelog is empty", () =>
    rolledBack(async (tx) => {
      await tx.delete(changelog);
      stubNetwork();
      await run(tx);
      const [first] = await tx.select({ version: min(changelog.version) }).from(changelog);
      expect(first?.version).toBe(2);
    }));

  it("leaves the rows as they were when the database logs no media change", () =>
    rolledBack(async (tx) => {
      // As on a database without migration 004. The rollback turns the trigger back on.
      await tx.execute(sql`alter table public.media disable trigger media_sync_change`);
      const before = await readRows(tx);
      const version = await latest(tx);

      await expect(replaceRows(tx, next(), before)).rejects.toThrow("Apply migration 004");
      expect(await readRows(tx)).toEqual(before);
      expect(await latest(tx)).toEqual(version);
    }));

  it("stops before it reads production when the media change trigger is off", () =>
    rolledBack(async (tx) => {
      await tx.execute(sql`alter table public.media disable trigger media_sync_change`);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);

      await expect(run(tx)).rejects.toThrow("no media change trigger");
      expect(fetch).not.toHaveBeenCalled();
    }));

  it("saves and writes nothing on a second run", () =>
    rolledBack(async (tx) => {
      const { saves } = stubNetwork();
      await run(tx);
      const after = await latest(tx);

      await run(tx);

      expect(saves).toHaveLength(1);
      expect(await latest(tx)).toEqual(after);
      expect(await readRows(tx)).toEqual(next());
    }));

  it.each([
    ["the save fails", { saveStatus: 500 }, "The save of the dev rows failed with HTTP 500"],
    ["the save bucket is public", { isPublic: true }, "bucket must be private"],
  ])("leaves the rows as they were when %s", (_, network, message) =>
    rolledBack(async (tx) => {
      const before = await readRows(tx);
      stubNetwork(network);
      await expect(run(tx)).rejects.toThrow(message);
      expect(await readRows(tx)).toEqual(before);
    }),
  );

  it("leaves the rows as they were when a write fails", () =>
    rolledBack(async (tx) => {
      const before = await readRows(tx);
      const version = await latest(tx);
      const bad = next();
      bad.media = [{ ...photo(1, 1), media_type: "audio" }];

      await expect(replaceRows(tx, bad, before)).rejects.toThrow();
      expect(await readRows(tx)).toEqual(before);
      expect(await latest(tx)).toEqual(version);
    }));

  it("refuses when the save does not hold the current rows", () =>
    rolledBack(async (tx) => {
      const before = await readRows(tx);
      await expect(replaceRows(tx, next(), next())).rejects.toThrow("changed after the save");
      expect(await readRows(tx)).toEqual(before);
    }));
});
