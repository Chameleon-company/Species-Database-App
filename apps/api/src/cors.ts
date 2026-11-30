import type { MiddlewareHandler } from "hono";
import { cors } from "hono/cors";

/** The origins in a comma-separated list. Blank entries are dropped. */
export const parseOrigins = (list = "") =>
  list
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

/** CORS with credentials for `origins`, matched without case. Other origins get no CORS header. */
export function allowOrigins(origins: string[]): MiddlewareHandler {
  const allowed = new Set(origins.map((origin) => origin.toLowerCase()));
  const answer = cors({
    origin: (origin) => origin,
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  });
  return (c, next) =>
    allowed.has((c.req.header("Origin") ?? "").toLowerCase()) ? answer(c, next) : next();
}
