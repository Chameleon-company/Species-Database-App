import type { MiddlewareHandler } from "hono";
import { cors } from "hono/cors";

/** The origins in a comma-separated list. Blank entries are dropped. */
export const parseOrigins = (list = "") =>
  list
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

/**
 * CORS with credentials for `origins`, matched without case. Other origins get no CORS header.
 * Every answer carries `Vary: Origin`.
 */
export function allowOrigins(origins: string[]): MiddlewareHandler {
  const allowed = new Set(origins.map((origin) => origin.toLowerCase()));
  const answer = cors({
    origin: (origin) => origin,
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    // SDA-B10: a browser script on another origin can read only listed response headers. The
    // field app and admin must read ETag to send it back as If-None-Match. SDA-B16: the field
    // app reads Retry-After on a 429 from sign-in.
    exposeHeaders: ["ETag", "Retry-After"],
    credentials: true,
  });
  return async (c, next) => {
    if (allowed.has((c.req.header("Origin") ?? "").toLowerCase())) return answer(c, next);
    await next();
    c.header("Vary", "Origin", { append: true });
  };
}
