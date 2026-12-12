import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import {
  SignJWT,
  createLocalJWKSet,
  errors,
  exportJWK,
  generateKeyPair,
  type JWTVerifyGetKey,
} from "jose";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import type { Db } from "../src/db.ts";
import { users } from "../src/db/schema.ts";
import { createAdminAuth, type AdminAuth } from "../src/require-admin.ts";
import { createLocalDb } from "./local-db.ts";

const local = createLocalDb();
afterAll(() => local.close());

const ISSUER = "http://127.0.0.1:54321/auth/v1";
const AUDIENCE = "authenticated";
const KID = "test-key";
const PREFIX = "b05-test-";

// The project's key, and a second key the project never published.
const project = await generateKeyPair("ES256");
const stranger = await generateKeyPair("ES256");
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(project.publicKey)), kid: KID, alg: "ES256", use: "sig" }],
});
const auth: AdminAuth = { keys, issuer: ISSUER, audience: AUDIENCE };

const ids = { admin: randomUUID(), editor: randomUUID(), inactive: randomUUID() };

type Options = {
  sub?: string | null;
  iss?: string;
  aud?: string;
  exp?: string | number | null;
  key?: Parameters<SignJWT["sign"]>[0];
  alg?: string;
  kid?: string;
  claims?: Record<string, unknown>;
};

/** A signed session token. The defaults are a valid token for the active admin. */
function token({
  sub = ids.admin,
  iss = ISSUER,
  aud = AUDIENCE,
  exp = "1h",
  key = project.privateKey,
  alg = "ES256",
  kid = KID,
  claims = {},
}: Options = {}) {
  const jwt = new SignJWT(claims).setProtectedHeader({ alg, kid }).setIssuer(iss).setAudience(aud);
  if (sub !== null) jwt.setSubject(sub);
  if (exp !== null) jwt.setExpirationTime(exp);
  return jwt.sign(key);
}

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Sends a GET to an admin route with `authorization`, and returns the status and JSON body. */
async function call(authorization: string | undefined, guard: AdminAuth = auth, db: Db = local.db) {
  const app = createApp({ db, auth: guard });
  const headers = authorization === undefined ? {} : { Authorization: authorization };
  const res = await app.request("/upload-media", { headers });
  const body: unknown = res.status === 200 ? null : await res.json();
  return { status: res.status, body };
}

const bearer = async (options?: Options) => `Bearer ${await token(options)}`;

beforeEach(async () => {
  await local.db.insert(users).values([
    { name: `${PREFIX}admin`, role: "admin", is_active: true, auth_user_id: ids.admin },
    { name: `${PREFIX}editor`, role: "editor", is_active: true, auth_user_id: ids.editor },
    { name: `${PREFIX}inactive`, role: "admin", is_active: false, auth_user_id: ids.inactive },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await local.db.delete(users).where(like(users.name, `${PREFIX}%`));
});

describe("requireAdmin with a Supabase Auth token", () => {
  it("lets an active admin in", async () => {
    expect((await call(await bearer())).status).toBe(200);
  });

  it("accepts the scheme in any case", async () => {
    expect((await call(`bearer ${await token()}`)).status).toBe(200);
  });

  it("applies a deactivation on the next request, though the token is still valid", async () => {
    const header = await bearer();
    expect((await call(header)).status).toBe(200);
    await local.db.update(users).set({ is_active: false }).where(eq(users.auth_user_id, ids.admin));
    expect(await call(header)).toEqual({ status: 403, body: { error: "admin access required" } });
  });

  it("refuses a deleted admin on the next request", async () => {
    const header = await bearer();
    await local.db.delete(users).where(eq(users.auth_user_id, ids.admin));
    expect((await call(header)).status).toBe(403);
  });

  it.each([
    ["a valid token for a user that is not linked", () => ({ sub: randomUUID() })],
    ["a linked user whose role is not admin", () => ({ sub: ids.editor })],
    ["a linked admin who is not active", () => ({ sub: ids.inactive })],
  ])("answers 403 for %s", async (_, options) => {
    expect(await call(await bearer(options()))).toEqual({
      status: 403,
      body: { error: "admin access required" },
    });
  });

  it("ignores a role claim in the token", async () => {
    const claims = {
      role: "admin",
      app_metadata: { role: "admin" },
      user_metadata: { role: "admin" },
    };
    expect((await call(await bearer({ sub: ids.editor, claims }))).status).toBe(403);
  });
});

describe("requireAdmin refuses a token that is not right", () => {
  it.each([
    ["no Authorization header", undefined, "missing admin token"],
    ["an empty header", "", "missing admin token"],
    ["a token with no scheme", "abc", "invalid token"],
    ["another scheme", "Basic YWJjOmRlZg==", "invalid token"],
    ["a bearer that is not a JWT", "Bearer abc", "invalid token"],
    ["a bearer with two parts", "Bearer a.b", "invalid token"],
  ])("answers 401 for %s", async (_, header, error) => {
    expect(await call(header)).toEqual({ status: 401, body: { error } });
  });

  it.each<[string, () => Promise<string>]>([
    ["an expired token", () => token({ exp: Math.floor(Date.now() / 1000) - 60 })],
    ["a token with no expiry", () => token({ exp: null })],
    ["a token with no sub", () => token({ sub: null })],
    ["a sub that is not a uuid", () => token({ sub: "1" })],
    ["a token signed by another key", () => token({ key: stranger.privateKey })],
    ["a key id the project does not publish", () => token({ kid: "other-key" })],
    ["the wrong issuer", () => token({ iss: "https://example.supabase.co/auth/v1" })],
    ["the wrong audience", () => token({ aud: "anon" })],
    [
      "an HS256 token",
      () => token({ alg: "HS256", key: new TextEncoder().encode("s".repeat(64)) }),
    ],
    [
      "an unsigned token (alg none)",
      async () =>
        `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: ids.admin, iss: ISSUER, aud: AUDIENCE, exp: 4_000_000_000 })}.`,
    ],
  ])("answers 401 for %s", async (_, make) => {
    expect(await call(`Bearer ${await make()}`)).toEqual({
      status: 401,
      body: { error: "invalid token" },
    });
  });
});

describe("requireAdmin when something it needs is down", () => {
  it.each<[string, JWTVerifyGetKey]>([
    [
      "the key fetch fails",
      async () => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "the key fetch times out",
      async () => {
        throw new errors.JWKSTimeout();
      },
    ],
  ])("answers 503, not 401, when %s", async (_, failing) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await call(await bearer(), { ...auth, keys: failing });
    expect(result).toEqual({ status: 503, body: { error: "admin sign-in is unavailable" } });
  });

  it("answers 503 when the database fails, and keeps the public routes up", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = {
      select: () => {
        throw new Error("connection lost");
      },
    } as unknown as Db;
    expect(await call(await bearer(), auth, broken)).toEqual({
      status: 503,
      body: { error: "admin sign-in is unavailable" },
    });
    const health = await createApp({ db: broken, auth }).request("/api/health");
    expect(health.status).toBe(200);
  });

  it("does not put the token in the log when the key fetch fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const secret = await token();
    await call(`Bearer ${secret}`, {
      ...auth,
      keys: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain(secret);
  });
});

describe("createAdminAuth", () => {
  it("builds the issuer and audience from the project URL", () => {
    const made = createAdminAuth("https://abc.supabase.co/");
    expect(made?.issuer).toBe("https://abc.supabase.co/auth/v1");
    expect(made?.audience).toBe("authenticated");
  });

  it.each([undefined, "", "not a url", "ftp://abc.supabase.co", "file:///etc/passwd"])(
    "returns null for %s",
    (url) => {
      expect(createAdminAuth(url)).toBeNull();
    },
  );

  it("leaves every admin route closed when no auth is configured", async () => {
    const res = await createApp({ db: local.db }).request("/upload-media", {
      headers: { Authorization: await bearer() },
    });
    expect(res.status).toBe(401);
  });
});
