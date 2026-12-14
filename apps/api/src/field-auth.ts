import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, asc, desc, eq, gt, lte, notInArray, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { field_sessions, users } from "./db/schema.ts";
import { failure, fits, isText, type Reply } from "./json.ts";
import type { LoginLimit } from "./login-limit.ts";
import type { Queue } from "./upload.ts";

const SESSION_IDLE = sql`interval '60 days'`;
const MAX_SESSIONS = 10;
const MAX_PASSWORD_LENGTH = 1024;
const NAME_LENGTH = 100;
const MAX_QUEUED_CHECKS = 8;
const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/** A cost-12 bcrypt hash of a discarded random secret. Nothing matches it. */
const DUMMY_HASH = "$2b$12$./02W2gAGw3PUXtNV3tDNe3vO30.vlt9NC.seFYmkP8PTHRjlbG7G";

const INVALID_CREDENTIALS = failure(401, "invalid credentials");
const BUSY: Reply = {
  ...failure(503, "sign-in is busy, try again later"),
  headers: { "Retry-After": "1" },
};
const MISSING_TOKEN = failure(401, "missing token");
const INVALID_TOKEN = failure(401, "invalid token");

const isoExpiry = sql<string>`to_json(${field_sessions.expires_at}) #>> '{}'`;

/** SHA-256 of `token`, as 64 lower-case hex characters. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** The token in `Bearer <token>`: 43 base64url characters, the form `login` issues. Else null. */
export function bearerToken(authorization: string) {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization);
  return match ? match[1] : null;
}

/**
 * The active user named `name` whose bcrypt hash matches `password`, or null. Names match with
 * case, as in Flask. Every call runs one bcrypt compare. A missing user and a missing or
 * malformed hash compare against `DUMMY_HASH`, which has the cost of the production hashes (12).
 * A disabled user compares against its own hash.
 */
async function checkPassword(db: Db, name: string, password: string) {
  const [user] = await db
    .select({
      user_id: users.user_id,
      role: users.role,
      is_active: users.is_active,
      password_hash: users.password_hash,
    })
    .from(users)
    .where(eq(users.name, name))
    .orderBy(asc(users.user_id))
    .limit(1);
  const hash =
    user?.password_hash && BCRYPT_HASH.test(user.password_hash) ? user.password_hash : null;
  const matches = await bcrypt.compare(password, hash ?? DUMMY_HASH);
  return matches && hash && user.is_active === true ? user : null;
}

/**
 * Stores a new session for `userId` and returns its token, which is never stored. In one
 * transaction that locks the user row, so sign-ins of one user run one after another, it deletes
 * the user's expired sessions, then all but the `MAX_SESSIONS` most recently seen.
 */
function openSession(db: Db, userId: number) {
  const token = randomBytes(32).toString("base64url");
  return db.transaction(async (tx) => {
    await tx
      .select({ user_id: users.user_id })
      .from(users)
      .where(eq(users.user_id, userId))
      .for("update");
    const ofUser = eq(field_sessions.user_id, userId);
    await tx.delete(field_sessions).where(and(ofUser, lte(field_sessions.expires_at, sql`now()`)));
    const [row] = await tx
      .insert(field_sessions)
      .values({
        token_hash: hashToken(token),
        user_id: userId,
        expires_at: sql`now() + ${SESSION_IDLE}`,
      })
      .returning({ expires_at: isoExpiry });
    const newest = tx
      .select({ token_hash: field_sessions.token_hash })
      .from(field_sessions)
      .where(ofUser)
      .orderBy(desc(field_sessions.last_seen_at), desc(field_sessions.created_at))
      .limit(MAX_SESSIONS);
    await tx
      .delete(field_sessions)
      .where(and(ofUser, notInArray(field_sessions.token_hash, newest)));
    return { token, expires_at: row.expires_at };
  });
}

/**
 * `POST /api/auth/login`. `name` and `password` must be non-empty strings, else 400. A name that
 * `limit` blocks answers 429 with `Retry-After`. When `checks` already holds `MAX_QUEUED_CHECKS`
 * password checks, it answers 503 with `Retry-After`. Every other request with a name of at most
 * 100 characters and a password of at most 1024 counts as one attempt in `limit`, then waits in
 * `checks` for its password check. A wrong name, a wrong password, an account with no password
 * and a disabled account all answer the same 401. Success clears the name in `limit` and answers
 * 200 with the user, the role, a new token and the token's expiry.
 */
export async function login(
  db: Db,
  limit: LoginLimit,
  checks: Queue,
  body: Record<string, unknown>,
): Promise<Reply> {
  const { name, password } = body;
  if (!isText(name) || !isText(password) || !name || !password) {
    return failure(400, "name and password required");
  }
  if (!fits(name, NAME_LENGTH) || password.length > MAX_PASSWORD_LENGTH) return INVALID_CREDENTIALS;
  const wait = limit.retryAfter(name);
  if (wait > 0) {
    return {
      ...failure(429, "too many failed sign-ins, try again later"),
      headers: { "Retry-After": String(wait) },
    };
  }
  if (checks.pending() >= MAX_QUEUED_CHECKS) return BUSY;
  limit.attempt(name);
  const user = await checks(() => checkPassword(db, name, password));
  if (!user) return INVALID_CREDENTIALS;
  limit.clear(name);
  const session = await openSession(db, user.user_id);
  return {
    status: 200,
    body: {
      user_id: user.user_id,
      role: user.role,
      token: session.token,
      expires_at: session.expires_at,
    },
  };
}

/**
 * `GET /api/auth/user-state`. Reads the caller from the Bearer token in `authorization`.
 *
 * 401 when the header is missing, the token is unknown or expired, or the account is disabled.
 * A disabled account loses all its sessions. 403 when `askedUserId` is given and is not the
 * token's user. Else 200 with the user, the role, `is_active: true` and the new expiry, which
 * moves `SESSION_IDLE` past now.
 */
export async function userState(
  db: Db,
  authorization: string | undefined,
  askedUserId: string | undefined,
): Promise<Reply> {
  if (authorization === undefined) return MISSING_TOKEN;
  const token = bearerToken(authorization);
  if (!token) return INVALID_TOKEN;
  const tokenHash = hashToken(token);
  const byToken = eq(field_sessions.token_hash, tokenHash);
  const [session] = await db
    .select({ user_id: field_sessions.user_id, role: users.role, is_active: users.is_active })
    .from(field_sessions)
    .innerJoin(users, eq(users.user_id, field_sessions.user_id))
    .where(and(byToken, gt(field_sessions.expires_at, sql`now()`)));
  if (!session) {
    await db.delete(field_sessions).where(byToken);
    return INVALID_TOKEN;
  }
  if (session.is_active !== true) {
    await db.delete(field_sessions).where(eq(field_sessions.user_id, session.user_id));
    return failure(401, "account disabled");
  }
  if (askedUserId !== undefined && askedUserId !== String(session.user_id)) {
    return failure(403, "the token belongs to another user");
  }
  const [renewed] = await db
    .update(field_sessions)
    .set({ last_seen_at: sql`now()`, expires_at: sql`now() + ${SESSION_IDLE}` })
    .where(byToken)
    .returning({ expires_at: isoExpiry });
  if (!renewed) return INVALID_TOKEN;
  return {
    status: 200,
    body: {
      user_id: session.user_id,
      role: session.role,
      is_active: true,
      expires_at: renewed.expires_at,
    },
  };
}

/**
 * `POST /api/auth/logout`. Deletes the session of the Bearer token in `authorization`. 401 when
 * the header is missing or malformed. Else 200, also for an unknown token.
 */
export async function logout(db: Db, authorization: string | undefined): Promise<Reply> {
  if (authorization === undefined) return MISSING_TOKEN;
  const token = bearerToken(authorization);
  if (!token) return INVALID_TOKEN;
  await db.delete(field_sessions).where(eq(field_sessions.token_hash, hashToken(token)));
  return { status: 200, body: { signed_out: true } };
}
