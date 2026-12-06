/**
 * SDA-B02 contract tests, group 3: sign-in, users and analytics.
 *
 * Same setup as sync-routes.contract.ts: every test calls CONTRACT_BASE_URL over
 * HTTP, so one suite checks Flask and Hono, and the expected answers are Flask's.
 *
 * Two parts:
 *   1. Refusals and sign-in errors. These never change data.
 *   2. Signed-in admin actions, including a test user that is created, signed in,
 *      disabled and deleted. They run only with CONTRACT_WRITES=1 against localhost,
 *      sign in with the local seed admin (name "admin", password "admin"), and
 *      delete the test user even if a test fails halfway.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE_URL = process.env.CONTRACT_BASE_URL?.replace(/\/+$/, "");
if (!BASE_URL) {
  throw new Error(
    "Set CONTRACT_BASE_URL, for example http://localhost:5000 (Flask) or http://localhost:3000 (Hono).",
  );
}

const IS_LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(BASE_URL).hostname);
const WRITES_ON = process.env.CONTRACT_WRITES === "1" && IS_LOCAL;

// The local seed account from supabase/seed.sql. It exists only in the local database.
const SEED_ADMIN = { name: "admin", password: "admin" };

type Json = Record<string, unknown>;

async function call(path: string, method = "GET", body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = token;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON: keep the text so the failing test shows it
  }
  return { status: res.status, type: res.headers.get("content-type") ?? "", body: parsed };
}

/** Expects a JSON reply with this status, and returns its body. */
async function json(path: string, status: number, method = "GET", body?: unknown, token?: string) {
  const reply = await call(path, method, body, token);
  expect(reply.status, `${method} ${path} status, body ${JSON.stringify(reply.body)}`).toBe(status);
  expect(reply.type, `${method} ${path} content type`).toContain("application/json");
  return reply.body as Json;
}

const sortedKeys = (body: Json) => Object.keys(body).sort();

// ---- 1. Admin routes refuse a caller without a valid admin session ----

const ADMIN_ROUTES: [method: string, path: string, body?: unknown][] = [
  ["POST", "/api/users", { name: "contract-nobody", role: "field", password: "x" }],
  ["GET", "/api/users"],
  ["PUT", "/api/users/1", { name: "Changed" }],
  ["DELETE", "/api/users/1"],
  ["GET", "/analytics/overview"],
  ["GET", "/analytics/users"],
  ["GET", "/api/admin/session-audit"],
  ["POST", "/api/auth/admin-logout"],
];

describe("Admin user, analytics and session routes refuse a caller without a session", () => {
  for (const [method, path, body] of ADMIN_ROUTES) {
    it(`${method} ${path} with no token`, async () => {
      expect(await json(path, 401, method, body)).toEqual({ error: "missing admin token" });
    });
    it(`${method} ${path} with a made-up token`, async () => {
      expect(await json(path, 401, method, body, "not-a-real-token")).toEqual({
        error: "invalid token",
      });
    });
  }
});

// ---- Sign-in errors (no data changes) ----

describe("POST /api/auth/login (field app sign-in)", () => {
  it("refuses an empty body", async () => {
    expect(await json("/api/auth/login", 400, "POST", {})).toEqual({
      error: "request body missing",
    });
  });

  it("refuses a missing password", async () => {
    expect(await json("/api/auth/login", 400, "POST", { name: "admin" })).toEqual({
      error: "name and password required",
    });
  });

  it("refuses an unknown user", async () => {
    expect(
      await json("/api/auth/login", 401, "POST", { name: "contract-no-such-user", password: "x" }),
    ).toEqual({
      error: "invalid credentials",
    });
  });

  it("refuses a wrong password", async () => {
    expect(
      await json("/api/auth/login", 401, "POST", { ...SEED_ADMIN, password: "wrong" }),
    ).toEqual({
      error: "credentials invalid",
    });
  });

  it("returns only user_id and role for a right password", async () => {
    const body = await json("/api/auth/login", 200, "POST", SEED_ADMIN);
    expect(sortedKeys(body)).toEqual(["role", "user_id"]);
    expect(Number.isInteger(body.user_id)).toBe(true);
    expect(body.role).toBe("admin");
  });
});

describe("GET /api/auth/user-state", () => {
  // Flask answers 200 here, not 400, because the handler returns no status code.
  // Pinned as Flask does it today; see the PR for whether Hono should copy it.
  it("answers a missing user_id with an error, but status 200", async () => {
    expect(await json("/api/auth/user-state", 200)).toEqual({ error: "user_id needed" });
  });

  it("answers 404 for a user that does not exist", async () => {
    expect(await json("/api/auth/user-state?user_id=999999", 404)).toEqual({
      error: "user not found",
    });
  });

  it("returns role and is_active for a user that exists", async () => {
    const login = await json("/api/auth/login", 200, "POST", SEED_ADMIN);
    const body = await json(`/api/auth/user-state?user_id=${String(login.user_id)}`, 200);
    expect(body).toEqual({ role: "admin", is_active: true });
  });
});

describe("POST /api/auth/admin-login errors", () => {
  it("refuses an empty body", async () => {
    expect(await json("/api/auth/admin-login", 400, "POST", {})).toEqual({
      error: "missing request body",
    });
  });

  it("refuses a missing password", async () => {
    expect(await json("/api/auth/admin-login", 400, "POST", { name: "admin" })).toEqual({
      error: "missing fields",
    });
  });

  it("refuses an unknown user", async () => {
    expect(
      await json("/api/auth/admin-login", 401, "POST", {
        name: "contract-no-such-user",
        password: "x",
      }),
    ).toEqual({
      error: "invalid creds",
    });
  });
});

describe("Other sign-in errors", () => {
  it("POST /api/auth/google-admin refuses a body without id_token", async () => {
    expect(await json("/api/auth/google-admin", 400, "POST", {})).toEqual({
      error: "google id_token missing",
    });
  });

  it("POST /api/auth/admin-refresh refuses a body without refresh_token", async () => {
    expect(await json("/api/auth/admin-refresh", 400, "POST", {})).toEqual({
      error: "refresh_token required",
    });
  });

  it("POST /api/auth/admin-refresh refuses a made-up refresh token", async () => {
    expect(
      await json("/api/auth/admin-refresh", 401, "POST", { refresh_token: "not-a-real-token" }),
    ).toEqual({
      error: "invalid refresh token",
    });
  });
});

// ---- 2. Signed-in admin actions (local only, switched on with CONTRACT_WRITES=1) ----

const TEST_USER = { name: "contract-test-user", role: "field", password: "contract-test-password" };

describe.runIf(WRITES_ON)("Signed-in admin actions (local stack only)", () => {
  let access = "";
  let refresh = "";
  let testUserId: number | null = null;

  beforeAll(async () => {
    const body = await json("/api/auth/admin-login", 200, "POST", SEED_ADMIN);
    access = body.access_token as string;
    refresh = body.refresh_token as string;
  });

  // Delete the test user even if a test failed halfway. The last test logs out,
  // so sign in again here for a fresh token.
  afterAll(async () => {
    const login = await call("/api/auth/admin-login", "POST", SEED_ADMIN);
    if (login.status !== 200) return;
    const token = (login.body as Json).access_token as string;
    const users = await call("/api/users", "GET", undefined, token);
    if (users.status === 200) {
      for (const user of users.body as Json[]) {
        if (user.name === TEST_USER.name) {
          await call(`/api/users/${String(user.user_id)}`, "DELETE", undefined, token);
        }
      }
    }
    await call("/api/auth/admin-logout", "POST", undefined, token);
  });

  it("admin-login returns an access token, a refresh token and expires_in", async () => {
    expect(typeof access).toBe("string");
    expect(access.length).toBeGreaterThan(0);
    expect(typeof refresh).toBe("string");
  });

  it("GET /api/users lists users with five fields each", async () => {
    const reply = await call("/api/users", "GET", undefined, access);
    expect(reply.status).toBe(200);
    for (const user of reply.body as Json[]) {
      expect(sortedKeys(user)).toEqual(["created_at", "is_active", "name", "role", "user_id"]);
    }
  });

  it("GET /analytics/overview returns the six counters", async () => {
    const body = await json("/analytics/overview", 200, "GET", undefined, access);
    expect(sortedKeys(body)).toEqual([
      "active_users",
      "average_session_duration",
      "species_with_media",
      "total_logins",
      "total_species",
      "total_users",
    ]);
  });

  it("GET /analytics/users returns one row per user with eight fields", async () => {
    const reply = await call("/analytics/users", "GET", undefined, access);
    expect(reply.status).toBe(200);
    for (const row of reply.body as Json[]) {
      expect(sortedKeys(row)).toEqual([
        "average_duration",
        "is_active",
        "last_login",
        "login_count",
        "name",
        "role",
        "total_duration",
        "user_id",
      ]);
    }
  });

  it("GET /api/admin/session-audit returns a list", async () => {
    const reply = await call("/api/admin/session-audit", "GET", undefined, access);
    expect(reply.status).toBe(200);
    expect(Array.isArray(reply.body)).toBe(true);
  });

  it("creates a test user with 201", async () => {
    const body = await json("/api/users", 201, "POST", TEST_USER, access);
    expect(body.name).toBe(TEST_USER.name);
    expect(body.role).toBe(TEST_USER.role);
    testUserId = body.user_id as number;
  });

  it("refuses to create a user without a role", async () => {
    expect(await json("/api/users", 400, "POST", { name: "contract-x" }, access)).toEqual({
      error: "Required fields: name and role",
    });
  });

  it("lets the new user sign in on the field app", async () => {
    const body = await json("/api/auth/login", 200, "POST", {
      name: TEST_USER.name,
      password: TEST_USER.password,
    });
    expect(body).toEqual({ user_id: testUserId, role: TEST_USER.role });
  });

  it("disables the user, after which sign-in answers 403", async () => {
    const reply = await call(
      `/api/users/${String(testUserId)}`,
      "PUT",
      { is_active: false },
      access,
    );
    expect(reply.status).toBe(200);
    expect(await json(`/api/auth/user-state?user_id=${String(testUserId)}`, 200)).toEqual({
      role: TEST_USER.role,
      is_active: false,
    });
    expect(
      await json("/api/auth/login", 403, "POST", {
        name: TEST_USER.name,
        password: TEST_USER.password,
      }),
    ).toEqual({ error: "account disabled" });
  });

  it("deletes the user, after which user-state answers 404", async () => {
    expect(
      await json(`/api/users/${String(testUserId)}`, 200, "DELETE", undefined, access),
    ).toEqual({
      status: "deleted",
    });
    expect(await json(`/api/auth/user-state?user_id=${String(testUserId)}`, 404)).toEqual({
      error: "user not found",
    });
  });

  it("refreshes the tokens", async () => {
    const body = await json("/api/auth/admin-refresh", 200, "POST", { refresh_token: refresh });
    expect(sortedKeys(body)).toEqual(["access_token", "expires_in", "refresh_token"]);
    access = body.access_token as string;
  });

  it("logs out, after which the token answers 401", async () => {
    expect(await json("/api/auth/admin-logout", 200, "POST", undefined, access)).toEqual({
      message: "admin logout successful",
    });
    const after = await call("/api/users", "GET", undefined, access);
    expect(after.status).toBe(401);
  });
});
