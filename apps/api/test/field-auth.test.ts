import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import type { Db } from "../src/db.ts";
import { field_sessions, users } from "../src/db/schema.ts";
import { createPasswordChecks, hashToken, type PasswordChecks } from "../src/field-auth.ts";
import { createLoginLimit, type LoginLimit } from "../src/login-limit.ts";
import { createLocalDb } from "./local-db.ts";

const local = createLocalDb();
afterAll(() => local.close());
afterEach(() => vi.restoreAllMocks());

const undo = new Error("undo");

/** A hash that Python's bcrypt made for "secret-pw", as the field accounts in production have. */
const PYTHON_2B = "$2b$12$L/f2/l.PxqMTBi7eYPDFM.hTIuhbrFp.Ev/ES8Cfp.X2fbYomibgS";
const PASSWORD = "secret-pw";
const FAST_HASH = bcrypt.hashSync(PASSWORD, 4);

type Answer = { status: number; body: Record<string, unknown>; headers: Headers };
type Call = (
  method: string,
  path: string,
  init?: { body?: unknown; token?: string; auth?: string },
) => Promise<Answer>;

/** Runs `work` on an app whose database is one transaction on the local stack, then rolls it back. */
async function rolledBack(
  work: (call: Call, db: Db) => Promise<void>,
  options: { loginLimit?: LoginLimit; passwordChecks?: PasswordChecks } = {},
) {
  const run = local.db.transaction(async (tx) => {
    const db = tx as unknown as Db;
    const app = createApp({ db, ...options });
    const call: Call = async (method, path, init = {}) => {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      const auth = init.auth ?? (init.token && `Bearer ${init.token}`);
      if (auth) headers.Authorization = auth;
      const res = await app.request(path, {
        method,
        headers,
        ...(init.body !== undefined && {
          body: typeof init.body === "string" ? init.body : JSON.stringify(init.body),
        }),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : {}, headers: res.headers };
    };
    await work(call, db);
    throw undo;
  });
  await expect(run).rejects.toBe(undo);
}

const addUser = async (db: Db, name: string, values: Partial<typeof users.$inferInsert> = {}) => {
  const [row] = await db
    .insert(users)
    .values({ name, password_hash: FAST_HASH, role: "user", ...values })
    .returning({ user_id: users.user_id });
  return row.user_id;
};

const signIn = (call: Call, name: string, password = PASSWORD) =>
  call("POST", "/api/auth/login", { body: { name, password } });

const sessionsOf = (db: Db, userId: number) =>
  db.select().from(field_sessions).where(eq(field_sessions.user_id, userId));

const daysFromNow = (iso: unknown) => (Date.parse(String(iso)) - Date.now()) / 86_400_000;

describe("POST /api/auth/login", () => {
  it("returns the user, the role, a token and an expiry 60 days out, and stores only the token hash", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      const res = await signIn(call, "b16 field");
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(["expires_at", "role", "token", "user_id"]);
      expect(res.body).toMatchObject({ user_id: id, role: "user" });
      expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(daysFromNow(res.body.expires_at)).toBeCloseTo(60, 1);
      expect(res.headers.get("Cache-Control")).toBe("no-store");

      const stored = await sessionsOf(db, id);
      expect(stored.map((s) => s.token_hash)).toEqual([hashToken(String(res.body.token))]);
    });
  });

  it("signs in an account with a $2b$ hash from Python and one with a $2a$ hash", async () => {
    await rolledBack(async (call, db) => {
      await addUser(db, "b16 python", { password_hash: PYTHON_2B });
      await addUser(db, "b16 pgcrypto", { password_hash: `$2a$${PYTHON_2B.slice(4)}` });
      expect((await signIn(call, "b16 python")).status).toBe(200);
      expect((await signIn(call, "b16 pgcrypto")).status).toBe(200);
    });
  });

  it("gives the same 401 for a wrong password, an unknown name, a disabled account and an account with no password", async () => {
    await rolledBack(async (call, db) => {
      await addUser(db, "b16 field");
      await addUser(db, "b16 disabled", { is_active: false });
      await addUser(db, "b16 google", { password_hash: null, auth_provider: "google" });
      await addUser(db, "b16 broken", { password_hash: "x" });
      const answers = [
        await signIn(call, "b16 field", "wrong"),
        await signIn(call, "b16 nobody"),
        await signIn(call, "b16 disabled"),
        await signIn(call, "b16 google"),
        await signIn(call, "b16 broken"),
        await signIn(call, "B16 FIELD"),
      ];
      for (const res of answers) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: "invalid credentials" });
      }
    });
  });

  it("never returns a password hash", async () => {
    await rolledBack(async (call, db) => {
      await addUser(db, "b16 field");
      for (const password of [PASSWORD, "wrong"]) {
        const res = await signIn(call, "b16 field", password);
        expect(JSON.stringify(res.body)).not.toContain("$2");
      }
    });
  });

  it("refuses a body without a name and a password with 400", async () => {
    await rolledBack(async (call) => {
      for (const body of [
        { name: "x" },
        { password: "x" },
        { name: "", password: "x" },
        { name: 1, password: "x" },
        "not json",
      ]) {
        const res = await call("POST", "/api/auth/login", { body });
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ error: "name and password required" });
      }
    });
  });

  it("answers 429 with Retry-After once a name reaches the failure limit, even for the right password", async () => {
    const limit = createLoginLimit({ maxAttempts: 2 });
    await rolledBack(
      async (call, db) => {
        await addUser(db, "b16 field");
        await addUser(db, "b16 other");
        expect((await signIn(call, "b16 field", "wrong")).status).toBe(401);
        expect((await signIn(call, "b16 field", "wrong")).status).toBe(401);
        const locked = await signIn(call, "b16 field");
        expect(locked.status).toBe(429);
        expect(Number(locked.headers.get("Retry-After"))).toBeGreaterThan(0);
        expect((await signIn(call, "b16 other")).status).toBe(200);
      },
      { loginLimit: limit },
    );
  });

  it("counts parallel guesses before their password checks finish", async () => {
    const limit = createLoginLimit({ maxAttempts: 3 });
    await rolledBack(
      async (call, db) => {
        await addUser(db, "b16 field");
        const answers = await Promise.all(
          Array.from({ length: 10 }, () => signIn(call, "b16 field", "wrong")),
        );
        const statuses = answers.map((res) => res.status).sort((a, b) => a - b);
        expect(statuses).toEqual([401, 401, 401, 429, 429, 429, 429, 429, 429, 429]);
      },
      { loginLimit: limit },
    );
  });

  it("runs bcrypt compares one at a time, answers 503 while 8 password checks are in progress, and counts no attempt for a 503", async () => {
    const loginLimit = createLoginLimit({ maxAttempts: 1 });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realCompare = bcrypt.compare;
    let running = 0;
    let mostAtOnce = 0;
    vi.spyOn(bcrypt, "compare").mockImplementation(async (password, hash) => {
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      await gate;
      const matches = await realCompare(password, hash);
      running -= 1;
      return matches;
    });
    await rolledBack(
      async (call, db) => {
        const reads = vi.spyOn(db, "select");
        const names = Array.from({ length: 10 }, (_, i) => `b16 nobody ${i}`);
        let answered = 0;
        const answers = names.map((name) =>
          signIn(call, name).then((res) => {
            answered += 1;
            return res;
          }),
        );
        await vi.waitFor(() => expect(answered).toBe(2));
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(8));
        release();
        const settled = await Promise.all(answers);
        expect(settled.map((res) => res.status).sort((a, b) => a - b)).toEqual([
          ...Array(8).fill(401),
          503,
          503,
        ]);
        expect(mostAtOnce).toBe(1);
        settled.forEach((res, i) => {
          if (res.status === 503) {
            expect(res.headers.get("Retry-After")).toBe("1");
            expect(loginLimit.retryAfter(names[i])).toBe(0);
          } else {
            expect(loginLimit.retryAfter(names[i])).toBeGreaterThan(0);
          }
        });
      },
      { loginLimit },
    );
  });

  it("gives the attempt back and frees the slot when a password check throws", async () => {
    const loginLimit = createLoginLimit({ maxAttempts: 1 });
    const passwordChecks = createPasswordChecks(1);
    await rolledBack(
      async (call, db) => {
        await addUser(db, "b16 field");
        vi.spyOn(bcrypt, "compare").mockRejectedValueOnce(new Error("compare failed"));
        expect((await signIn(call, "b16 field")).status).toBe(500);
        expect((await signIn(call, "b16 field")).status).toBe(200);
      },
      { loginLimit, passwordChecks },
    );
  });

  it("gives the attempt back when opening the session throws", async () => {
    const loginLimit = createLoginLimit({ maxAttempts: 1 });
    await rolledBack(
      async (call, db) => {
        await addUser(db, "b16 field");
        vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("insert failed"));
        expect((await signIn(call, "b16 field")).status).toBe(500);
        expect((await signIn(call, "b16 field")).status).toBe(200);
      },
      { loginLimit },
    );
  });

  it("answers 401 and opens no session when the account is disabled or deleted during the check", async () => {
    for (const change of ["disable", "delete"] as const) {
      await rolledBack(async (call, db) => {
        const id = await addUser(db, "b16 field");
        const realCompare = bcrypt.compare;
        vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (password, hash) => {
          const matches = await realCompare(password, hash);
          const ofUser = eq(users.user_id, id);
          await (change === "disable"
            ? db.update(users).set({ is_active: false }).where(ofUser)
            : db.delete(users).where(ofUser));
          return matches;
        });
        expect(await signIn(call, "b16 field")).toMatchObject({
          status: 401,
          body: { error: "invalid credentials" },
        });
        expect(await sessionsOf(db, id)).toEqual([]);
      });
    }
  });

  it("answers with the role as it is when the session opens", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field", { role: "admin" });
      const realCompare = bcrypt.compare;
      vi.spyOn(bcrypt, "compare").mockImplementationOnce(async (password, hash) => {
        const matches = await realCompare(password, hash);
        await db.update(users).set({ role: "user" }).where(eq(users.user_id, id));
        return matches;
      });
      expect(await signIn(call, "b16 field")).toMatchObject({
        status: 200,
        body: { role: "user" },
      });
    });
  });

  it("answers 401 and opens no session when the password changes during the check", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      const realCompare = bcrypt.compare;
      vi.spyOn(bcrypt, "compare").mockImplementation(async (password, hash) => {
        const matches = await realCompare(password, hash);
        await db
          .update(users)
          .set({ password_hash: bcrypt.hashSync("new-pw", 4) })
          .where(eq(users.user_id, id));
        return matches;
      });
      expect(await signIn(call, "b16 field")).toMatchObject({
        status: 401,
        body: { error: "invalid credentials" },
      });
      expect(await sessionsOf(db, id)).toEqual([]);
    });
  });

  it("runs one bcrypt compare at cost 12 for an unknown name, an account with no password and a malformed hash", async () => {
    await rolledBack(async (call, db) => {
      await addUser(db, "b16 google", { password_hash: null, auth_provider: "google" });
      await addUser(db, "b16 broken", { password_hash: "x" });
      const compare = vi.spyOn(bcrypt, "compare");
      for (const name of ["b16 nobody", "b16 google", "b16 broken"]) {
        compare.mockClear();
        expect((await signIn(call, name)).status).toBe(401);
        expect(compare).toHaveBeenCalledTimes(1);
        expect(compare.mock.calls[0][1]).toMatch(/^\$2b\$12\$[./A-Za-z0-9]{53}$/);
      }
    });
  });

  it("runs one bcrypt compare against its own hash for a disabled account", async () => {
    await rolledBack(async (call, db) => {
      await addUser(db, "b16 disabled", { is_active: false });
      const compare = vi.spyOn(bcrypt, "compare");
      expect((await signIn(call, "b16 disabled")).status).toBe(401);
      expect(compare).toHaveBeenCalledTimes(1);
      expect(compare.mock.calls[0][1]).toBe(FAST_HASH);
    });
  });

  it("answers 401 with no compare and no attempt for a name over 100 characters or a password over 1024", async () => {
    const limit = createLoginLimit({ maxAttempts: 1 });
    await rolledBack(
      async (call, db) => {
        await addUser(db, "b16 field");
        const compare = vi.spyOn(bcrypt, "compare");
        expect((await signIn(call, "n".repeat(101))).status).toBe(401);
        expect((await signIn(call, "b16 field", "p".repeat(1025))).status).toBe(401);
        expect(compare).not.toHaveBeenCalled();
        expect((await signIn(call, "b16 field")).status).toBe(200);
      },
      { loginLimit: limit },
    );
  });

  it("refuses a NUL character or a lone surrogate in the name or the password with 400", async () => {
    await rolledBack(async (call) => {
      for (const body of [
        { name: "a\u0000b", password: "x" },
        { name: "a", password: "x\u0000" },
        { name: "a\ud800", password: "x" },
        { name: "a", password: "\udc00" },
      ]) {
        expect((await call("POST", "/api/auth/login", { body })).status).toBe(400);
      }
    });
  });

  it("clears the failure count after a sign-in", async () => {
    const limit = createLoginLimit({ maxAttempts: 2 });
    await rolledBack(
      async (call, db) => {
        await addUser(db, "b16 field");
        await signIn(call, "b16 field", "wrong");
        expect((await signIn(call, "b16 field")).status).toBe(200);
        await signIn(call, "b16 field", "wrong");
        expect((await signIn(call, "b16 field")).status).toBe(200);
      },
      { loginLimit: limit },
    );
  });

  it("keeps the 10 sessions that expire last and drops expired ones", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      await db.insert(field_sessions).values({
        token_hash: "e".repeat(64),
        user_id: id,
        expires_at: sql`now() - interval '1 second'`,
      });
      for (let i = 0; i < 11; i++) {
        await db.insert(field_sessions).values({
          token_hash: i.toString(16).padStart(64, "0"),
          user_id: id,
          expires_at: sql`now() + make_interval(days => ${i + 1})`,
        });
      }
      const res = await signIn(call, "b16 field");
      const kept = (await sessionsOf(db, id)).map((s) => s.token_hash);
      expect(kept).toHaveLength(10);
      expect(kept).toContain(hashToken(String(res.body.token)));
      expect(kept).not.toContain("e".repeat(64));
      expect(kept).not.toContain("0".repeat(64));
      expect(kept).not.toContain("1".padStart(64, "0"));
    });
  });
});

describe("POST /api/auth/login with committed rows", () => {
  it("keeps at most 10 sessions when sign-ins of one user run at the same time", async () => {
    const [user] = await local.db
      .insert(users)
      .values({
        name: `b16 parallel ${randomBytes(4).toString("hex")}`,
        password_hash: FAST_HASH,
        role: "user",
      })
      .returning({ user_id: users.user_id, name: users.name });
    try {
      await local.db.insert(field_sessions).values(
        Array.from({ length: 10 }, () => ({
          token_hash: hashToken(randomBytes(32).toString("base64url")),
          user_id: user.user_id,
          expires_at: sql`now() + interval '1 day'`,
        })),
      );
      const app = createApp({ db: local.db });
      const answers = await Promise.all(
        Array.from({ length: 6 }, async () =>
          app.request("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: user.name, password: PASSWORD }),
          }),
        ),
      );
      expect(answers.map((res) => res.status)).toEqual(Array(6).fill(200));
      expect(await sessionsOf(local.db, user.user_id)).toHaveLength(10);
    } finally {
      await local.db.delete(users).where(eq(users.user_id, user.user_id));
    }
  });

  it("waits for an uncommitted password change and then opens no session", async () => {
    const [user] = await local.db
      .insert(users)
      .values({
        name: `b16 locked ${randomBytes(4).toString("hex")}`,
        password_hash: FAST_HASH,
        role: "user",
      })
      .returning({ user_id: users.user_id, name: users.name });
    const app = createApp({ db: local.db });
    const ofUser = eq(users.user_id, user.user_id);
    try {
      let answer: Promise<Response> | undefined;
      await local.db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ password_hash: bcrypt.hashSync("new-pw", 4) })
          .where(ofUser);
        answer = Promise.resolve(
          app.request("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: user.name, password: PASSWORD }),
          }),
        );
        await vi.waitFor(async () => {
          const [waiting] = await local.db.execute<{ count: number }>(
            sql`select count(*)::int as count from pg_locks where not granted and locktype = 'transactionid'`,
          );
          expect(waiting.count).toBeGreaterThan(0);
        });
      });
      expect((await answer)?.status).toBe(401);
      expect(await sessionsOf(local.db, user.user_id)).toEqual([]);
    } finally {
      await local.db.delete(users).where(ofUser);
    }
  });
});

describe("GET /api/auth/user-state", () => {
  it("answers 401 with no token, a malformed token or an unknown token", async () => {
    await rolledBack(async (call) => {
      expect(await call("GET", "/api/auth/user-state")).toMatchObject({
        status: 401,
        body: { error: "missing token" },
      });
      expect(await call("GET", "/api/auth/user-state", { auth: "Bearer short" })).toMatchObject({
        status: 401,
        body: { error: "invalid token" },
      });
      expect(await call("GET", "/api/auth/user-state", { auth: "Basic abc" })).toMatchObject({
        status: 401,
      });
      expect(await call("GET", "/api/auth/user-state", { token: "a".repeat(43) })).toMatchObject({
        status: 401,
        body: { error: "invalid token" },
      });
    });
  });

  it("answers the caller's state from the token and moves the expiry 60 days out", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      const token = String((await signIn(call, "b16 field")).body.token);
      await db
        .update(field_sessions)
        .set({ expires_at: sql`now() + interval '1 day'` })
        .where(eq(field_sessions.user_id, id));

      const res = await call("GET", "/api/auth/user-state", { token });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ user_id: id, role: "user", is_active: true });
      expect(daysFromNow(res.body.expires_at)).toBeCloseTo(60, 1);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const [stored] = await db
        .select({
          days: sql<number>`extract(epoch from ${field_sessions.expires_at} - now()) / 86400`,
        })
        .from(field_sessions)
        .where(eq(field_sessions.user_id, id));
      expect(Number(stored.days)).toBeCloseTo(60, 1);
    });
  });

  it("answers 401 for an expired token and deletes it", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      const token = String((await signIn(call, "b16 field")).body.token);
      await db
        .update(field_sessions)
        .set({ expires_at: sql`now() - interval '1 second'` })
        .where(eq(field_sessions.user_id, id));
      expect(await call("GET", "/api/auth/user-state", { token })).toMatchObject({
        status: 401,
        body: { error: "invalid token" },
      });
      expect(await sessionsOf(db, id)).toEqual([]);
    });
  });

  it("ends every session when an admin disables the account or changes its password", async () => {
    for (const change of [{ is_active: false }, { password_hash: bcrypt.hashSync("new-pw", 4) }]) {
      await rolledBack(async (call, db) => {
        const id = await addUser(db, "b16 field");
        const token = String((await signIn(call, "b16 field")).body.token);
        await db.update(users).set(change).where(eq(users.user_id, id));
        expect(await sessionsOf(db, id)).toEqual([]);
        expect(await call("GET", "/api/auth/user-state", { token })).toMatchObject({
          status: 401,
          body: { error: "invalid token" },
        });
      });
    }
  });

  it("answers 401 for a disabled account that still holds a session, and deletes all its sessions", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field", { is_active: false });
      const tokens = [randomBytes(32).toString("base64url"), randomBytes(32).toString("base64url")];
      await db.insert(field_sessions).values(
        tokens.map((token) => ({
          token_hash: hashToken(token),
          user_id: id,
          expires_at: sql`now() + interval '1 day'`,
        })),
      );
      expect(await call("GET", "/api/auth/user-state", { token: tokens[0] })).toMatchObject({
        status: 401,
        body: { error: "account disabled" },
      });
      expect(await sessionsOf(db, id)).toEqual([]);
    });
  });

  it("answers 403 when user_id names another user, and 200 when it names the caller", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      const other = await addUser(db, "b16 other");
      const token = String((await signIn(call, "b16 field")).body.token);
      expect(await call("GET", `/api/auth/user-state?user_id=${other}`, { token })).toMatchObject({
        status: 403,
      });
      expect(await call("GET", `/api/auth/user-state?user_id=${id}`, { token })).toMatchObject({
        status: 200,
      });
    });
  });
});

describe("POST /api/auth/logout", () => {
  it("deletes the session, so the token stops working", async () => {
    await rolledBack(async (call, db) => {
      const id = await addUser(db, "b16 field");
      const token = String((await signIn(call, "b16 field")).body.token);
      const other = String((await signIn(call, "b16 field")).body.token);
      expect(await call("POST", "/api/auth/logout", { token })).toMatchObject({
        status: 200,
        body: { signed_out: true },
      });
      expect((await call("GET", "/api/auth/user-state", { token })).status).toBe(401);
      expect((await call("GET", "/api/auth/user-state", { token: other })).status).toBe(200);
      expect(await sessionsOf(db, id)).toHaveLength(1);
    });
  });

  it("answers 401 with no token or a malformed one, and 200 for an unknown token", async () => {
    await rolledBack(async (call) => {
      expect((await call("POST", "/api/auth/logout")).status).toBe(401);
      expect((await call("POST", "/api/auth/logout", { auth: "Bearer short" })).status).toBe(401);
      expect((await call("POST", "/api/auth/logout", { token: "a".repeat(43) })).status).toBe(200);
    });
  });
});

describe("the sign-in routes", () => {
  it.each(["/api/auth/login", "/api/auth/logout"])(
    "%s lists OPTIONS, POST for 405 and OPTIONS",
    async (path) => {
      const app = createApp({ db: local.db });
      for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
        const res = await app.request(path, { method });
        expect([method, res.status, res.headers.get("allow")]).toEqual([
          method,
          405,
          "OPTIONS, POST",
        ]);
      }
      const options = await app.request(path, { method: "OPTIONS" });
      expect([options.status, options.headers.get("allow")]).toEqual([200, "OPTIONS, POST"]);
    },
  );
});
