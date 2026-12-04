import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { crc32 } from "node:zlib";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import type { Db } from "../src/db.ts";
import { media, species_en } from "../src/db/schema.ts";
import { createStorage, type Storage } from "../src/storage.ts";
import { createLocalDb } from "./local-db.ts";

const local = createLocalDb();
afterAll(() => local.close());

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
const JPEG = bytes(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAKBueIx4ZKCMgoy0qqC+8P//8Nzc8P//////////////////////////////////////////////////////////2wBDAaq0tPDS8P//////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCGiiigD//Z",
);
const PNG = bytes(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=",
);
const WEBP = bytes("UklGRhoAAABXRUJQVlA4TA4AAAAvAUAAAAcQEf0PRET/Aw==");
const GIF = bytes("R0lGODdhAgACAIEAAAAAAAAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7");
const MP4 = bytes(
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAABt9tZGF0AAACrQYF//+p3EXpvebZSA==",
);
const MOV = bytes(
  "AAAAFGZ0eXBxdCAgAAACAHF0ICAAAAAId2lkZQAABt9tZGF0AAACrQYF//+p3EXpvebZSLeWLNgg2SPu73gyNg==",
);
const WEBM = bytes(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAcaEU2bdLpNu4tTq4QVSalmUw==",
);
const text = (value: string) => new TextEncoder().encode(value);
const undo = new Error("undo");

type Stored = { bucket: string; path: string; type: string; size: number };

const PUBLIC_BASE = "http://storage.test/storage/v1/object/public";

/** A Storage that records calls. `fail` makes uploads fail, `onUpload` runs inside an upload. */
function fakeStorage({
  fail = false,
  onUpload,
}: { fail?: boolean; onUpload?: () => Promise<unknown> } = {}) {
  const stored: Stored[] = [];
  const removed: string[] = [];
  const storage: Storage = {
    upload: async (bucket, path, body, type) => {
      await onUpload?.();
      if (fail) throw new Error("storage is down");
      stored.push({ bucket, path, type, size: body.size });
    },
    remove: async (bucket, path) => void removed.push(`${bucket}/${path}`),
    publicUrl: (bucket, path) => `${PUBLIC_BASE}/${bucket}/${path}`,
  };
  return { storage, stored, removed };
}

type Form = { name?: string; mediaType?: string; alt?: string; filename?: string };

const formOf = (
  data: Uint8Array<ArrayBuffer>,
  { name = "Upload species", mediaType = "image", alt = " Teak é ", filename = "x.bin" }: Form = {},
) => {
  const form = new FormData();
  form.set("file", new File([data], filename));
  form.set("species_name", name);
  form.set("media_type", mediaType);
  form.set("alt_text", alt);
  return form;
};

/** Runs `work` on an app with species "Upload species" in one transaction on the local stack, then rolls it back. */
async function withUploads(
  work: (kit: {
    post: (
      data: Uint8Array<ArrayBuffer>,
      form?: Form,
    ) => Promise<{ status: number; body: Record<string, unknown> }>;
    raw: (body: string, headers: Record<string, string>) => Promise<Response>;
    fake: ReturnType<typeof fakeStorage>;
    tx: Db;
    app: ReturnType<typeof createApp>;
  }) => Promise<void>,
  fake: ReturnType<typeof fakeStorage> = fakeStorage(),
  prepare?: (tx: Db) => Db,
) {
  const run = local.db.transaction(async (tx) => {
    const plain = tx as unknown as Db;
    const row = { common_name: "c", leaf_type: "l", fruit_type: "f" };
    for (const scientific_name of ["Upload species", "Upload é species"]) {
      await plain.insert(species_en).values({ ...row, scientific_name });
    }
    const app = createApp({
      db: prepare?.(plain) ?? plain,
      storage: fake.storage,
      guardAdmin: (_, next) => next(),
    });
    const raw = (body: string, headers: Record<string, string>) =>
      Promise.resolve(app.request("/upload-media/file", { method: "POST", body, headers }));
    const post = async (data: Uint8Array<ArrayBuffer>, form?: Form) => {
      const res = await app.request("/upload-media/file", {
        method: "POST",
        body: formOf(data, form),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    await work({ post, raw, fake, tx: plain, app });
    throw undo;
  });
  await expect(run).rejects.toBe(undo);
}

const mediaRows = (tx: Db) =>
  tx
    .select()
    .from(media)
    .where(sql`${media.species_name} like 'Upload%'`);

describe("POST /upload-media/file", () => {
  it.each([
    ["a JPEG", JPEG, "image", "species_images/Photos/Upload_species", "jpg", "image/jpeg"],
    ["a PNG", PNG, "image", "species_images/Photos/Upload_species", "png", "image/png"],
    ["a WEBP", WEBP, "image", "species_images/Photos/Upload_species", "webp", "image/webp"],
    ["a GIF", GIF, "image", "species_images/Photos/Upload_species", "gif", "image/gif"],
    ["an MP4", MP4, "video", "media/videos/Upload_species", "mp4", "video/mp4"],
    ["a MOV", MOV, "video", "media/videos/Upload_species", "mov", "video/quicktime"],
    ["a WEBM", WEBM, "video", "media/videos/Upload_species", "webm", "video/webm"],
  ])(
    "stores %s under a random name, whatever its file name",
    (_, data, mediaType, folder, extension, type) =>
      withUploads(async ({ post, fake, tx }) => {
        const { status, body } = await post(data, { mediaType, filename: "../../evil.php" });
        expect(status).toBe(201);
        const path = String(body.path);
        expect(path).toMatch(new RegExp(`^${folder}/[0-9a-f]{32}\\.${extension}$`));
        const url = `${PUBLIC_BASE}/${path}`;
        expect(body).toEqual({
          status: "success",
          media_id: expect.any(Number) as number,
          path,
          url,
        });
        expect(fake.stored).toEqual([
          {
            bucket: path.split("/")[0],
            path: path.split("/").slice(1).join("/"),
            type,
            size: data.length,
          },
        ]);
        expect(await mediaRows(tx)).toMatchObject([
          {
            species_name: "Upload species",
            media_type: mediaType,
            download_link: url,
            streaming_link: url,
            alt_text: "Teak é",
            storage_version: 1,
          },
        ]);
      }),
  );

  it("drops the unsafe characters of a name from its folder", () =>
    withUploads(async ({ post }) => {
      expect(String((await post(JPEG, { name: "upload é SPECIES" })).body.path)).toMatch(
        /^species_images\/Photos\/Upload__species\/[0-9a-f]{32}\.jpg$/,
      );
    }));

  it.each([
    ["HTML", text("<html><script>1</script>"), "image", 400],
    ["SVG", text("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image", 400],
    ["SVG as a video", text("<svg xmlns='http://www.w3.org/2000/svg'/>"), "video", 415],
    ["a GIF that is HTML", text("GIF89a<script>alert(1)</script>"), "image", 400],
    ["an empty file", new Uint8Array(0), "image", 400],
    ["a video as an image", MP4, "image", 400],
    ["an image as a video", JPEG, "video", 415],
    ["a BMP", text("BM" + "x".repeat(60)), "image", 415],
    ["a truncated PNG", PNG.slice(0, -14), "image", 400],
    ["a truncated WEBP", WEBP.slice(0, 20), "image", 400],
    ["a truncated GIF", GIF.slice(0, 13), "image", 400],
    ["a HEIC photo", text("\0\0\0\x18ftypheic" + "\0".repeat(40)), "video", 415],
  ])("refuses %s with the right status, and stores nothing", (_, data, mediaType, status) =>
    withUploads(async ({ post, fake, tx }) => {
      expect((await post(data, { mediaType })).status).toBe(status);
      expect([fake.stored, await mediaRows(tx)]).toEqual([[], []]);
    }),
  );

  it.each([
    ["species_name", { name: "  " }],
    ["media_type", { mediaType: "pdf" }],
    ["file name", { filename: "" }],
  ])("answers 400 when %s is missing or wrong", (_, form) =>
    withUploads(async ({ post }) => {
      expect(await post(JPEG, form)).toEqual({
        status: 400,
        body: { error: "file, species_name and media_type (image or video) are required" },
      });
    }),
  );

  it.each(["Nothing", "Upload%", "Upload_species", "upload_%"])(
    "answers 400 for the unknown species %s",
    (name) =>
      withUploads(async ({ post, fake }) => {
        expect(await post(JPEG, { name })).toEqual({
          status: 400,
          body: { error: `species '${name}' not found` },
        });
        expect(fake.stored).toEqual([]);
      }),
  );

  const MB = 1024 * 1024;
  it.each([
    ["an image at the limit", JPEG, "image", 10 * MB, 201],
    ["an image over the limit", JPEG, "image", 10 * MB + 1, 413],
    ["a video at the limit", MP4, "video", 50 * MB, 201],
    ["a video over the limit", MP4, "video", 50 * MB + 1, 413],
  ])(
    "%s",
    (_, head, mediaType, size, status) =>
      withUploads(async ({ post, fake }) => {
        const data = new Uint8Array(size);
        data.set(head);
        expect((await post(data, { mediaType })).status).toBe(status);
        expect(fake.stored).toHaveLength(status === 201 ? 1 : 0);
      }),
    30_000,
  );

  it.each([
    ["8000 x 5000 pixels", 8000, 5000, 201],
    ["8001 x 5000 pixels", 8001, 5000, 413],
    ["65535 x 65535 pixels", 65535, 65535, 413],
  ])("answers for a small PNG of %s", (_, width, height, status) =>
    withUploads(async ({ post }) => {
      const bomb = new Uint8Array(PNG);
      const view = new DataView(bomb.buffer);
      view.setUint32(16, width);
      view.setUint32(20, height);
      view.setUint32(29, crc32(bomb.subarray(12, 29)));
      expect((await post(bomb)).status).toBe(status);
    }),
  );

  it.each([
    [
      "JPEG",
      JPEG,
      (view: DataView, width: number, at: number) => (
        view.setUint16(at + 5, width),
        view.setUint16(at + 7, 5000)
      ),
      [0xff, 0xc0],
    ],
    [
      "GIF",
      GIF,
      (view: DataView, width: number) => (
        view.setUint16(6, width, true),
        view.setUint16(8, 5000, true)
      ),
      [],
    ],
    [
      "WEBP",
      WEBP,
      (view: DataView, width: number) => view.setUint32(21, (width - 1) | (4999 << 14), true),
      [],
    ],
  ])("checks the pixels of a small %s", (_, file, grow, marker) =>
    withUploads(async ({ post, fake }) => {
      const big = new Uint8Array(file);
      const at = big.findIndex((byte, i) => byte === marker[0] && big[i + 1] === marker[1]);
      const answers = [];
      for (const width of [8000, 8001]) {
        grow(new DataView(big.buffer), width, at);
        answers.push((await post(big)).status);
      }
      expect(answers).toEqual([201, 413]);
      expect(fake.stored).toHaveLength(1);
    }),
  );

  it.each([
    ["JPEG", JPEG, 100],
    ["GIF", GIF, 14],
    ["WEBP", WEBP, 30],
    ["PNG", PNG, 40],
  ])("answers 400 for a %s that ends early", (_, file, length) =>
    withUploads(async ({ post, fake }) => {
      expect((await post(file.slice(0, length))).status).toBe(400);
      expect(fake.stored).toEqual([]);
    }),
  );

  it.each([
    ["chunked, with no length", {}],
    ["with a Content-Length that is too small", { "Content-Length": "10" }],
  ])("stops a body over the limit %s, before all of it is in memory", (_, headers) =>
    withUploads(async ({ app, fake }) => {
      let sent = 0;
      let cancelled = false;
      const chunk = new Uint8Array(MB);
      const body = new ReadableStream({
        pull(controller) {
          sent += 1;
          controller.enqueue(chunk);
          if (sent > 400) controller.close();
        },
        cancel: () => void (cancelled = true),
      });
      const res = await app.request("/upload-media/file", {
        method: "POST",
        body,
        duplex: "half",
        headers: { "Content-Type": "multipart/form-data; boundary=x", ...headers },
      } as RequestInit);
      expect([res.status, await res.json()]).toEqual([413, { error: "the file is too large" }]);
      expect(sent).toBeLessThan(80);
      expect(cancelled).toBe(true);
      expect(fake.stored).toEqual([]);
    }),
  );

  it("refuses a Content-Length over the limit before it reads the body", () =>
    withUploads(async ({ raw }) => {
      const res = await raw("x", {
        "Content-Type": "multipart/form-data; boundary=x",
        "Content-Length": String(60 * MB),
      });
      expect(res.status).toBe(413);
    }));

  it.each(["", "text/plain", "application/json", "multipart/form-data"])(
    "answers 400 for the content type %j",
    (type) =>
      withUploads(async ({ raw }) => {
        expect((await raw("abc", { "Content-Type": type })).status).toBe(400);
      }),
  );

  it("answers 502 when storage fails, and tries to remove the file", () => {
    const fake = fakeStorage({ fail: true });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return withUploads(async ({ post, tx }) => {
      expect(await post(JPEG)).toEqual({
        status: 502,
        body: { error: "the file could not be stored" },
      });
      expect([fake.removed.length, await mediaRows(tx)]).toEqual([1, []]);
    }, fake).finally(() => log.mockRestore());
  });

  /** The database, with `onTransaction` in place of the transaction that has this number. */
  const atTransaction =
    (number: number, onTransaction: (run: () => Promise<unknown>) => Promise<unknown>) =>
    (tx: Db) => {
      let count = 0;
      return new Proxy(tx, {
        get: (target, key) =>
          key === "transaction"
            ? (work: (inner: Db) => Promise<unknown>) => {
                const run = () => target.transaction((inner) => work(inner as unknown as Db));
                count += 1;
                return count === number ? onTransaction(run) : run();
              }
            : (Reflect.get(target, key) as unknown),
      });
    };
  const lost = new Error("the connection was lost: secret database text");

  it("removes the stored file when the row cannot be written, and hides the database text", () => {
    const fake = fakeStorage();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return withUploads(
      async ({ post, tx }) => {
        const { status, body } = await post(JPEG);
        expect([status, body]).toEqual([500, { error: "internal server error", type: "APIError" }]);
        expect(fake.stored).toHaveLength(1);
        expect(fake.removed).toEqual(fake.stored.map(({ bucket, path }) => `${bucket}/${path}`));
        expect(await mediaRows(tx)).toEqual([]);
      },
      fake,
      atTransaction(1, () => Promise.reject(lost)),
    ).finally(() => log.mockRestore());
  });

  it("removes the stored file when the commit fails and no row is left", () => {
    const fake = fakeStorage();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return withUploads(
      async ({ post, tx }) => {
        expect((await post(JPEG)).status).toBe(500);
        expect(fake.removed).toEqual(fake.stored.map(({ bucket, path }) => `${bucket}/${path}`));
        expect(await mediaRows(tx)).toEqual([]);
      },
      fake,
      (tx) => {
        const broken = atTransaction(1, async (run) => {
          await run();
          await tx.delete(media);
          throw lost;
        });
        return broken(tx);
      },
    ).finally(() => log.mockRestore());
  });

  it("keeps the file and logs its path when the commit and the check after it both fail", () => {
    const fake = fakeStorage();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return withUploads(
      async ({ post }) => {
        expect((await post(JPEG)).status).toBe(500);
        expect(fake.removed).toEqual([]);
        const [first] = fake.stored;
        expect(log.mock.calls.map(([message]) => String(message)).join()).toContain(
          `${first?.bucket}/${first?.path}`,
        );
      },
      fake,
      (tx) =>
        atTransaction(2, () => Promise.reject(lost))(
          atTransaction(1, async (run) => {
            await run();
            throw lost;
          })(tx),
        ),
    ).finally(() => log.mockRestore());
  });

  it("answers 400 for a NUL character in alt_text, before it stores the file", () => {
    const fake = fakeStorage();
    return withUploads(async ({ post }) => {
      expect(await post(JPEG, { alt: "nul\0" })).toEqual({
        status: 400,
        body: { error: "alt_text is not valid" },
      });
      expect(fake.stored).toEqual([]);
    }, fake);
  });

  it("removes the stored file when the species is deleted during the upload", () => {
    let db: Db | undefined;
    const fake = fakeStorage({
      onUpload: async () =>
        db?.execute(sql`delete from species_en where scientific_name = 'Upload species'`),
    });
    return withUploads(async ({ post, tx }) => {
      db = tx;
      const { status } = await post(JPEG);
      expect(status).toBe(400);
      expect(fake.removed).toEqual(fake.stored.map(({ bucket, path }) => `${bucket}/${path}`));
    }, fake);
  });

  it("keeps the file when the commit result is lost but the row exists", () => {
    const fake = fakeStorage();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    return withUploads(
      async ({ post, tx }) => {
        expect((await post(JPEG)).status).toBe(500);
        expect(fake.removed).toEqual([]);
        expect(await mediaRows(tx)).toHaveLength(1);
      },
      fake,
      atTransaction(1, async (run) => {
        await run();
        throw lost;
      }),
    ).finally(() => log.mockRestore());
  });

  it("runs one upload at a time, reads no body that waits, and lets other routes answer", () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let running = 0;
    let most = 0;
    const fake = fakeStorage({
      onUpload: async () => {
        most = Math.max(most, (running += 1));
        if (fake.stored.length === 0) await held;
        running -= 1;
      },
    });
    return withUploads(async ({ post, app }) => {
      const first = post(JPEG);
      await expect.poll(() => running).toBe(1);
      const second = post(PNG);
      let pulled = 0;
      const body = new ReadableStream(
        { pull: (controller) => ((pulled += 1), controller.close()) },
        { highWaterMark: 0 },
      );
      const headers = { "Content-Type": "multipart/form-data; boundary=x" };
      const init = { method: "POST", body, duplex: "half", headers } as RequestInit;
      const third = app.request("/upload-media/file", init);
      expect((await app.request("/api/health")).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect([pulled, fake.stored.length, most]).toEqual([0, 0, 1]);
      release();
      expect([(await first).status, (await second).status, (await third).status]).toEqual([
        201, 201, 400,
      ]);
      expect([pulled, most]).toEqual([1, 1]);
    }, fake);
  });

  it("runs the next upload after one that fails", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeStorage();
    return withUploads(
      async ({ post }) => {
        const answers = await Promise.all([post(JPEG), post(PNG)]);
        expect(answers.map(({ status }) => status)).toEqual([500, 201]);
      },
      fake,
      atTransaction(1, () => Promise.reject(lost)),
    ).finally(() => log.mockRestore());
  });

  it("answers 503 when storage is not configured, and reads no body", async () => {
    const app = createApp({ db: local.db, guardAdmin: (_, next) => next() });
    let pulled = 0;
    const body = new ReadableStream({ pull: () => void (pulled += 1) }, { highWaterMark: 0 });
    const init = { method: "POST", body, duplex: "half" };
    const res = await app.request("/upload-media/file", init as RequestInit);
    expect([res.status, await res.json(), pulled]).toEqual([
      503,
      { error: "file upload is not configured" },
      0,
    ]);
  });
});

describe("createStorage", () => {
  const KEY = "sb_secret_test";

  /** A server that answers each request, and records what it got. */
  async function serve(
    answer: (req: IncomingMessage) => {
      status: number;
      headers?: Record<string, string>;
      body?: string;
    },
  ) {
    const got: {
      method: string;
      url: string;
      headers: IncomingMessage["headers"];
      body: Buffer;
    }[] = [];
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        got.push({
          method: req.method ?? "",
          url: req.url ?? "",
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        const { status, headers = {}, body = "{}" } = answer(req);
        res.writeHead(status, headers).end(body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}`, got, close: () => server.close() };
  }

  it("uploads and removes over the Storage API with the key in both headers", async () => {
    const server = await serve(() => ({ status: 200 }));
    const storage = createStorage({ url: `${server.url}/`, key: KEY });
    await storage?.upload("media", "videos/a/b.mp4", new Blob([MP4]), "video/mp4");
    await storage?.remove("media", "videos/a/b.mp4");
    expect(server.got.map(({ method, url }) => [method, url])).toEqual([
      ["POST", "/storage/v1/object/media/videos/a/b.mp4"],
      ["DELETE", "/storage/v1/object/media"],
    ]);
    const [upload, remove] = server.got;
    expect(upload?.headers).toMatchObject({
      apikey: KEY,
      authorization: `Bearer ${KEY}`,
      "content-type": "video/mp4",
      "x-upsert": "false",
    });
    expect(upload?.headers).not.toHaveProperty("cache-control");
    expect(new Uint8Array(upload?.body ?? Buffer.alloc(0))).toEqual(MP4);
    expect(remove?.body.toString()).toBe('{"prefixes":["videos/a/b.mp4"]}');
    server.close();
  });

  it("sends the key and the file to the URL, and nothing to the public URL", async () => {
    const server = await serve(() => ({ status: 200 }));
    const shown = await serve(() => ({ status: 200 }));
    const storage = createStorage({ url: server.url, key: KEY, publicUrl: shown.url });
    await storage?.upload("media", "a.mp4", new Blob([MP4]), "video/mp4");
    await storage?.remove("media", "a.mp4");
    expect([server.got.length, shown.got.length]).toEqual([2, 0]);
    server.close();
    shown.close();
  });

  it("does not follow a redirect with the key", async () => {
    const other = await serve(() => ({ status: 200 }));
    const server = await serve(() => ({ status: 302, headers: { Location: `${other.url}/x` } }));
    const storage = createStorage({ url: server.url, key: KEY });
    await expect(storage?.upload("b", "p", new Blob([]), "image/png")).rejects.toThrow();
    expect(other.got).toEqual([]);
    server.close();
    other.close();
  });

  it("throws an error with the status, and never with the key, when Storage refuses", async () => {
    const server = await serve(() => ({ status: 400, body: '{"message":"bad"}' }));
    const storage = createStorage({ url: server.url, key: KEY });
    const error: unknown = await storage
      ?.upload("b", "p", new Blob([]), "image/png")
      .catch((e: unknown) => e);
    expect(String(error)).toContain("Storage answered 400");
    expect(String(error)).not.toContain(KEY);
    server.close();
  });

  it.each([
    ["no URL", { key: KEY }],
    ["no key", { url: "http://x" }],
    ["an invalid URL", { url: "not a url", key: KEY }],
    ["a non-HTTP URL", { url: "ftp://x", key: KEY }],
    ["a key with a line break", { url: "http://x", key: "a\nb" }],
    ["an invalid public URL", { url: "http://x", key: KEY, publicUrl: "javascript:1" }],
  ])("gives null for %s", (_, settings) => {
    expect(createStorage(settings)).toBeNull();
  });

  it("builds links from the public URL, and from the URL without one", () => {
    expect(
      createStorage({ url: "http://in", key: KEY, publicUrl: "http://out/" })?.publicUrl("b", "p"),
    ).toBe("http://out/storage/v1/object/public/b/p");
    expect(createStorage({ url: "http://in", key: KEY })?.publicUrl("b", "p")).toBe(
      "http://in/storage/v1/object/public/b/p",
    );
  });
});
