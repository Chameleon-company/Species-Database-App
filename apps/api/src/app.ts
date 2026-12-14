import { desc } from "drizzle-orm";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bundleEtag, createBundleCache, matchesEtag } from "./bundle-cache.ts";
import { allowOrigins } from "./cors.ts";
import type { Db } from "./db.ts";
import { media, species_en } from "./db/schema.ts";
import {
  createPasswordChecks,
  login,
  logout,
  type PasswordChecks,
  userState,
} from "./field-auth.ts";
import { failure, send, withObject } from "./json.ts";
import { createLoginLimit, type LoginLimit } from "./login-limit.ts";
import { deleteMedia, updateMedia } from "./media.ts";
import { requireAdmin } from "./require-admin.ts";
import type { ImageResolver } from "./resolve-image.ts";
import { createSpecies, deleteSpecies, updateSpecies } from "./species.ts";
import type { Storage } from "./storage.ts";
import { parseVersion, readChanges, readIncremental } from "./sync.ts";
import { missingSyncTriggers } from "./sync-triggers.ts";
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
 * `guardAdmin` runs before each admin route. Only tests replace it. Without `storage`, a file
 * upload answers 503. One upload runs at a time, because its file is in memory. Without
 * `resolveImage`, `/api/resolve-image` answers 503, and without `privacyPage`, `/privacy` does.
 * `loginLimit` holds the wrong-password counts of field sign-in, and `passwordChecks` runs its
 * bcrypt compares one at a time. Answers under `/api/auth/` carry `Cache-Control: no-store`.
 */
export function createApp({
  db,
  corsOrigins = [],
  storage = null,
  guardAdmin = requireAdmin,
  resolveImage = null,
  privacyPage = null,
  loginLimit = createLoginLimit(),
  passwordChecks = createPasswordChecks(),
}: {
  db: Db;
  corsOrigins?: string[];
  storage?: Storage | null;
  guardAdmin?: MiddlewareHandler;
  resolveImage?: ImageResolver | null;
  privacyPage?: string | null;
  loginLimit?: LoginLimit;
  passwordChecks?: PasswordChecks;
}) {
  const app = new Hono();
  const oneUpload = createQueue();
  const bundle = createBundleCache(db);

  app.use(allowOrigins(corsOrigins));
  app.notFound((c) => c.json({ error: "endpoint not found" }, 404));
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: "internal server error", type: "APIError" }, 500);
  });

  app.get("/api/health", (c) => c.json({ status: "ok" }));

  app.use("/api/auth/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.post("/api/auth/login", async (c) =>
    send(
      c,
      await withObject(c, "name and password required", (body) =>
        login(db, loginLimit, passwordChecks, body),
      ),
    ),
  );

  app.get("/api/auth/user-state", async (c) =>
    send(c, await userState(db, c.req.header("Authorization"), c.req.query("user_id"))),
  );

  app.post("/api/auth/logout", async (c) =>
    send(c, await logout(db, c.req.header("Authorization"))),
  );

  app.get("/privacy", (c) =>
    privacyPage === null
      ? c.json({ error: "privacy page is not configured" }, 503)
      : c.html(privacyPage),
  );

  // 500: the database does not answer. 503: it answers, but a changelog trigger is missing or
  // disabled. Then the bundle cache could serve stale data, so Render must not send traffic here.
  // The two checks run together, so the 3 second limit covers both.
  app.get("/health", async (c) => {
    let missing: string[];
    try {
      [, missing] = await within(
        HEALTH_TIMEOUT_MS,
        Promise.all([
          db.select({ species_id: species_en.species_id }).from(species_en).limit(1).execute(),
          missingSyncTriggers(db),
        ]),
      );
    } catch (error) {
      console.error("health check failed:", error);
      return c.json({ status: "unhealthy", database: "disconnected" }, 500);
    }
    if (missing.length > 0) {
      // The names go to the log only. The public answer does not say which triggers exist.
      console.error("health check failed: sync triggers missing or disabled:", missing.join(", "));
      return c.json({ status: "unhealthy", database: "connected", sync_triggers: "missing" }, 503);
    }
    return c.json({ status: "healthy", database: "connected" });
  });

  // SDA-B10. `no-cache` lets a client keep the bundle but makes it ask first. The answer to that
  // question is a 304 with no body while the changelog version is the same.
  app.get("/api/bundle", async (c) => {
    const version = await bundle.version();
    c.header("Cache-Control", "no-cache");
    if (matchesEtag(c.req.header("If-None-Match"), bundleEtag(version))) {
      c.header("ETag", bundleEtag(version));
      return c.body(null, 304);
    }
    const entry = await bundle.get(version);
    c.header("ETag", bundleEtag(entry.version));
    return c.body(entry.json, 200, { "Content-Type": "application/json" });
  });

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
