import type { MiddlewareHandler } from "hono";

/** Guards every admin route. Refuses every request with 401. */
export const requireAdmin: MiddlewareHandler = async (c) =>
  c.json({ error: c.req.header("Authorization") ? "invalid token" : "missing admin token" }, 401);
