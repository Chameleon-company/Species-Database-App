import { desc } from "drizzle-orm";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { allowOrigins } from "./cors.ts";
import type { Db } from "./db.ts";
import { media, species_en } from "./db/schema.ts";
import { failure, send, withObject } from "./json.ts";
import { deleteMedia, updateMedia } from "./media.ts";
import { createRequireAdmin, requireAdmin, type AdminAuth } from "./require-admin.ts";
import type { ImageResolver } from "./resolve-image.ts";
import { createSpecies, deleteSpecies, updateSpecies } from "./species.ts";
import type { Storage } from "./storage.ts";
import { parseVersion, readBundle, readChanges, readIncremental } from "./sync.ts";
import { createQueue, uploadFile } from "./upload.ts";

const HEALTH_TIMEOUT_MS = 3000;

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const ROUTE_METHODS = ["GET", "POST", "PUT", "DELETE"];

/** The value of `Allow` for each path of `app`. */
function allowedMethods(app: Hono) {
  const paths = new Map<string, string[]>();
  for (const { method, path } of app.routes) {
    if (!ROUTE_METHODS.includes(method)) continue;
    const methods = paths.get(path) ?? ["OPTIONS"];
    if (method === "GET" && !methods.includes("HEAD")) methods.push("HEAD");
    if (!methods.includes(method)) methods.push(method);
    paths.set(path, methods);
  }
  return new Map([...paths].map(([path, methods]) => [path, methods.join(", ")]));
}

const SPECIES = "/api/species/:id{[0-9]+}";
const MEDIA = "/upload-media/:id{[0-9]+}";

const MAX_INTEGER = 2 ** 31 - 1;
const NO_ROW = 0;

/** The id in the path. An id that no `integer` column can hold becomes one that no row has. */
const idOf = (c: Context) => {
  const id = Number(c.req.param("id"));
  return id > MAX_INTEGER ? NO_ROW : id;
};

/**
 * The API as a runtime-neutral Hono app. Adapters such as server.ts serve it.
 * `guardAdmin` runs before each admin route. Only tests replace it. By default it checks a
 * Supabase Auth session against `auth` (see createRequireAdmin), and without `auth` it refuses
 * every request with 401. Without `storage`, a file
 * upload answers 503. One upload runs at a time, because its file is in memory. Without
 * `resolveImage`, `/api/resolve-image` answers 503, and without `privacyPage`, `/privacy` does.
 */
export function createApp({
  db,
  corsOrigins = [],
  storage = null,
  auth = null,
  guardAdmin = auth ? createRequireAdmin(db, auth) : requireAdmin,
  resolveImage = null,
  privacyPage = null,
}: {
  db: Db;
  corsOrigins?: string[];
  storage?: Storage | null;
  auth?: AdminAuth | null;
  guardAdmin?: MiddlewareHandler;
  resolveImage?: ImageResolver | null;
  privacyPage?: string | null;
}) {
  const app = new Hono();
  const oneUpload = createQueue();

  app.use(allowOrigins(corsOrigins));
  app.notFound((c) => c.json({ error: "endpoint not found" }, 404));
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: "internal server error", type: "APIError" }, 500);
  });

  app.get("/api/health", (c) => c.json({ status: "ok" }));

  app.get("/privacy", (c) =>
    privacyPage === null
      ? c.json({ error: "privacy page is not configured" }, 503)
      : c.html(privacyPage),
  );

  app.get("/health", async (c) => {
    try {
      await within(
        HEALTH_TIMEOUT_MS,
        db.select({ species_id: species_en.species_id }).from(species_en).limit(1).execute(),
      );
    } catch (error) {
      console.error("health check failed:", error);
      return c.json({ status: "unhealthy", database: "disconnected" }, 500);
    }
    return c.json({ status: "healthy", database: "connected" });
  });

  app.get("/api/bundle", async (c) => c.json(await readBundle(db)));

  app.get("/api/species/changes", async (c) => {
    const since = parseVersion(c.req.query("since_version"));
    if (since === null) return c.json({ error: "since_version required" }, 400);
    return c.json(await readChanges(db, since));
  });

  app.get("/api/species/incremental", async (c) => {
    const since = parseVersion(c.req.query("since_version"));
    if (since === null) return c.json({ error: "sicne_version required" }, 400);
    return c.json(await readIncremental(db, since));
  });

  app.get("/upload-media", guardAdmin, async (c) =>
    c.json(await db.select().from(media).orderBy(desc(media.media_id))),
  );

  app.post("/species", guardAdmin, async (c) =>
    send(c, await withObject(c, "missing Json body", (body) => createSpecies(db, body))),
  );

  app.put(SPECIES, guardAdmin, async (c) =>
    send(c, await withObject(c, "missing Json body", (body) => updateSpecies(db, idOf(c), body))),
  );

  app.delete(SPECIES, guardAdmin, async (c) => send(c, await deleteSpecies(db, idOf(c))));

  app.post("/upload-media/file", guardAdmin, async (c) =>
    send(
      c,
      storage
        ? await oneUpload(() => uploadFile(db, storage, c.req.raw))
        : failure(503, "file upload is not configured"),
    ),
  );

  app.put(MEDIA, guardAdmin, async (c) =>
    send(c, await withObject(c, "missing JSON body", (body) => updateMedia(db, idOf(c), body))),
  );

  app.delete(MEDIA, guardAdmin, async (c) => send(c, await deleteMedia(db, idOf(c))));

  app.get("/api/resolve-image", guardAdmin, async (c) =>
    send(
      c,
      resolveImage
        ? await resolveImage(c.req.query("url"))
        : failure(503, "image lookup is not configured"),
    ),
  );

  for (const [path, allow] of allowedMethods(app)) {
    app.options(path, (c) => c.html("", 200, { Allow: allow }));
    app.all(path, (c) => c.json({ error: "method not allowed" }, 405, { Allow: allow }));
  }

  return app;
}
