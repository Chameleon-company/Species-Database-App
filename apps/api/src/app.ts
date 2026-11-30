import { desc } from "drizzle-orm";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { allowOrigins } from "./cors.ts";
import type { Db } from "./db.ts";
import { media, species_en } from "./db/schema.ts";
import { requireAdmin } from "./require-admin.ts";
import { parseVersion, readBundle, readChanges, readIncremental } from "./sync.ts";

const HEALTH_TIMEOUT_MS = 3000;

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const ALLOW = { Allow: "OPTIONS, HEAD, GET" };

const methodNotAllowed = (c: Context) => c.json({ error: "method not allowed" }, 405, ALLOW);

/**
 * The API as a runtime-neutral Hono app. Adapters such as server.ts serve it.
 * `guardAdmin` runs before each admin route. Only tests replace it.
 */
export function createApp({
  db,
  corsOrigins = [],
  guardAdmin = requireAdmin,
}: {
  db: Db;
  corsOrigins?: string[];
  guardAdmin?: MiddlewareHandler;
}) {
  const app = new Hono();

  app.use(allowOrigins(corsOrigins));
  app.notFound((c) => c.json({ error: "endpoint not found" }, 404));
  app.onError((error, c) => {
    console.error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: "internal server error", type: "APIError" }, 500);
  });

  app.get("/api/health", (c) => c.json({ status: "ok" }));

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

  for (const path of new Set(app.routes.filter((r) => r.method === "GET").map((r) => r.path))) {
    app.options(path, (c) => c.html("", 200, ALLOW));
    app.all(path, methodNotAllowed);
  }

  return app;
}
