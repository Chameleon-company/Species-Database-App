import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Db } from "./db.ts";
import { users } from "./db/schema.ts";

/**
 * How the API checks a Supabase Auth session token. `keys` returns the project's public signing
 * key for a token. `issuer` and `audience` are the `iss` and `aud` claims a token must carry.
 */
export type AdminAuth = { keys: JWTVerifyGetKey; issuer: string; audience: string };

/** The only signing algorithm accepted. A token signed with HS256, RS256 or `none` is refused. */
const ALGORITHMS = ["ES256"];

/** The `aud` claim of a signed-in Supabase user. */
const AUDIENCE = "authenticated";

const JWKS_TIMEOUT_MS = 5000;
const JWKS_COOLDOWN_MS = 30_000;
/** Supabase caches the key set at its edge for 10 minutes, so a longer cache here could go stale. */
const JWKS_CACHE_MS = 10 * 60_000;

const BEARER = /^Bearer\s+(\S+)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The checks for a Supabase project at `supabaseUrl`, or `null` when it is missing or not an
 * http(s) URL. The keys come from the project's JWKS address. `createRemoteJWKSet` keeps them in
 * memory, fetches them again only after the cache expires or for a key id it does not know (at
 * most once per cool-down), and gives up on a fetch after 5 seconds.
 */
export function createAdminAuth(supabaseUrl: string | undefined): AdminAuth | null {
  if (!supabaseUrl || !URL.canParse(supabaseUrl)) return null;
  if (!["http:", "https:"].includes(new URL(supabaseUrl).protocol)) return null;
  // Trim slashes the way storage.ts does. A token's `iss` is this root, with no trailing slash.
  const root = `${supabaseUrl.replace(/\/+$/, "")}/auth/v1`;
  return {
    keys: createRemoteJWKSet(new URL(`${root}/.well-known/jwks.json`), {
      timeoutDuration: JWKS_TIMEOUT_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      cacheMaxAge: JWKS_CACHE_MS,
    }),
    issuer: root,
    audience: AUDIENCE,
  };
}

/**
 * Refuses every admin request with 401. It guards the admin routes when `SUPABASE_URL` is not
 * set, so nothing is open by accident.
 */
export const requireAdmin: MiddlewareHandler = async (c) =>
  c.json({ error: c.req.header("Authorization") ? "invalid token" : "missing admin token" }, 401);

/** True when the token itself is wrong. Any other error means the key fetch failed, which is ours. */
const isBadToken = (error: unknown) =>
  error instanceof errors.JWTExpired ||
  error instanceof errors.JWTClaimValidationFailed || // a wrong iss, aud or missing claim
  error instanceof errors.JWTInvalid ||
  error instanceof errors.JWSInvalid ||
  error instanceof errors.JWSSignatureVerificationFailed ||
  error instanceof errors.JOSEAlgNotAllowed ||
  error instanceof errors.JOSENotSupported ||
  error instanceof errors.JWKSNoMatchingKey ||
  error instanceof errors.JWKSMultipleMatchingKeys;

/**
 * The `sub` of a valid session token: the user's id in Supabase Auth. It returns the text for
 * a valid token and the HTTP answer to send for anything else.
 */
async function subjectOf(
  auth: AdminAuth,
  token: string,
): Promise<string | { status: 401 | 503; error: string }> {
  try {
    const { payload } = await jwtVerify(token, auth.keys, {
      algorithms: ALGORITHMS,
      issuer: auth.issuer,
      audience: auth.audience,
      requiredClaims: ["exp", "sub"],
    });
    // The id goes into a uuid column, so anything else would reach the database as a cast error.
    return typeof payload.sub === "string" && UUID.test(payload.sub)
      ? payload.sub
      : { status: 401, error: "invalid token" };
  } catch (error) {
    if (isBadToken(error)) return { status: 401, error: "invalid token" };
    console.error("admin token check could not reach the signing keys:", error);
    return { status: 503, error: "admin sign-in is unavailable" };
  }
}

/**
 * Guards every admin route. The token must be a Supabase Auth session token: signed with ES256 by
 * one of the project's keys, from the right issuer and for the `authenticated` audience, and not
 * expired. A token only says who the caller is. The `users` table says what they may do, so the
 * caller's `sub` is looked up in `users.auth_user_id` on every request. The role and `is_active`
 * are never read from the token, because a token stays valid until it expires, even after the
 * admin is deactivated.
 *
 * 401: no token, or a bad one. 403: a valid token, but not for an active admin. 503: the signing
 * keys or the database could not be reached, so the rest of the API keeps running.
 */
export function createRequireAdmin(db: Db, auth: AdminAuth): MiddlewareHandler {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    if (!header) return c.json({ error: "missing admin token" }, 401);
    const token = BEARER.exec(header)?.[1];
    if (!token) return c.json({ error: "invalid token" }, 401);

    const subject = await subjectOf(auth, token);
    if (typeof subject !== "string") return c.json({ error: subject.error }, subject.status);

    let admin: { role: string; is_active: boolean | null } | undefined;
    try {
      [admin] = await db
        .select({ role: users.role, is_active: users.is_active })
        .from(users)
        .where(eq(users.auth_user_id, subject))
        .limit(1);
    } catch (error) {
      console.error("admin lookup failed:", error);
      return c.json({ error: "admin sign-in is unavailable" }, 503);
    }
    if (admin?.role !== "admin" || admin.is_active !== true) {
      return c.json({ error: "admin access required" }, 403);
    }
    return next();
  };
}
