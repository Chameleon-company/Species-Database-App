import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { users } from "../src/db/schema.ts";
import {
  AuthAdminError,
  createAuthAdmin,
  entryProblem,
  linkAdmin,
  provisionAdmin,
  type AuthAdmin,
} from "../src/provision-admin.ts";
import { createLocalDb } from "./local-db.ts";

const local = createLocalDb();
afterAll(() => local.close());

const PREFIX = "b05-prov-";
const name = (suffix: string) => `${PREFIX}${suffix}`;
const EMAIL = "new.admin@example.test";

const rowOf = async (suffix: string) => {
  const [row] = await local.db
    .select()
    .from(users)
    .where(eq(users.name, name(suffix)));
  return row;
};

/** An Auth client that answers `id` and records what it was asked. */
function fakeAuth(id: string = randomUUID()) {
  const calls = {
    invite: vi.fn(async (_email: string) => id),
    create: vi.fn(async (_email: string, _password: string) => id),
    remove: vi.fn(async (_id: string) => {}),
  };
  return { id, calls, client: calls as AuthAdmin };
}

beforeEach(async () => {
  await local.db.insert(users).values([
    { name: name("admin"), role: "admin", is_active: true },
    { name: name("linked"), role: "admin", is_active: true, auth_user_id: randomUUID() },
    { name: name("editor"), role: "editor", is_active: true },
    { name: name("inactive"), role: "admin", is_active: false },
    { name: name("twin"), role: "admin", is_active: true },
    { name: name("twin"), role: "admin", is_active: true },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await local.db.delete(users).where(like(users.name, `${PREFIX}%`));
});

describe("entryProblem", () => {
  it("accepts a valid email, or a user id even with no email", () => {
    expect(entryProblem({ email: EMAIL, authUserId: "" })).toBeNull();
    expect(entryProblem({ email: "", authUserId: randomUUID() })).toBeNull();
  });

  it.each(["", "admin", "admin@localhost", "two words@example.test"])(
    "refuses the email %j",
    (email) => {
      expect(entryProblem({ email, authUserId: "" })).toBe("no valid email");
    },
  );

  it("refuses a user id that is not a uuid, even beside a valid email", () => {
    expect(entryProblem({ email: EMAIL, authUserId: "1" })).toBe("the user id is not a uuid");
  });
});

describe("provisionAdmin", () => {
  it("invites the user and stores the id they get", async () => {
    const auth = fakeAuth();
    const result = await provisionAdmin(local.db, auth.client, name("admin"), EMAIL, "invite");
    expect(result).toEqual({ status: "linked", authUserId: auth.id });
    expect(auth.calls.invite).toHaveBeenCalledWith(EMAIL);
    expect((await rowOf("admin"))?.auth_user_id).toBe(auth.id);
  });

  it("creates a confirmed user with a password when asked to", async () => {
    const auth = fakeAuth();
    const how = { password: "a-local-password" };
    const result = await provisionAdmin(local.db, auth.client, name("admin"), EMAIL, how);
    expect(result.status).toBe("linked");
    expect(auth.calls.create).toHaveBeenCalledWith(EMAIL, "a-local-password");
    expect(auth.calls.invite).not.toHaveBeenCalled();
  });

  it.each([
    ["not_found", "nobody", EMAIL],
    ["not_active_admin", "editor", EMAIL],
    ["not_active_admin", "inactive", EMAIL],
    ["already_linked", "linked", EMAIL],
    ["ambiguous", "twin", EMAIL],
    ["bad_input", "admin", "not an email"],
  ])("answers %s for %s and creates no Auth user", async (status, who, email) => {
    const auth = fakeAuth();
    const result = await provisionAdmin(local.db, auth.client, name(who), email, "invite");
    expect(result).toEqual({ status });
    expect(auth.calls.invite).not.toHaveBeenCalled();
    expect(auth.calls.create).not.toHaveBeenCalled();
  });

  it("changes nothing when Supabase Auth refuses", async () => {
    const auth = fakeAuth();
    auth.calls.invite.mockRejectedValue(new AuthAdminError(422, "email_exists"));
    const result = await provisionAdmin(local.db, auth.client, name("admin"), EMAIL, "invite");
    expect(result).toEqual({ status: "auth_failed", detail: "email_exists" });
    expect((await rowOf("admin"))?.auth_user_id).toBeNull();
  });

  it("deletes the new Auth user again when the id cannot be stored", async () => {
    // Another admin already holds this id, so the unique column refuses the second one.
    const taken = (await rowOf("linked"))?.auth_user_id ?? "";
    const auth = fakeAuth(taken);
    const result = await provisionAdmin(local.db, auth.client, name("admin"), EMAIL, "invite");
    expect(result.status).toBe("link_failed");
    expect(auth.calls.remove).toHaveBeenCalledWith(taken);
    expect((await rowOf("admin"))?.auth_user_id).toBeNull();
  });

  it("does not overwrite an id that was stored while it ran", async () => {
    const auth = fakeAuth();
    const winner = randomUUID();
    auth.calls.invite.mockImplementation(async () => {
      await local.db
        .update(users)
        .set({ auth_user_id: winner })
        .where(eq(users.name, name("admin")));
      return auth.id;
    });
    const result = await provisionAdmin(local.db, auth.client, name("admin"), EMAIL, "invite");
    expect(result.status).toBe("link_failed");
    expect(auth.calls.remove).toHaveBeenCalledWith(auth.id);
    expect((await rowOf("admin"))?.auth_user_id).toBe(winner);
  });
});

describe("linkAdmin", () => {
  it("links an admin to a Supabase user that already exists", async () => {
    const id = randomUUID();
    expect(await linkAdmin(local.db, name("admin"), id)).toEqual({
      status: "linked",
      authUserId: id,
    });
    expect((await rowOf("admin"))?.auth_user_id).toBe(id);
  });

  it("refuses an id that is not a uuid, and an id another admin holds", async () => {
    expect(await linkAdmin(local.db, name("admin"), "1")).toEqual({ status: "bad_input" });
    const taken = (await rowOf("linked"))?.auth_user_id ?? "";
    expect((await linkAdmin(local.db, name("admin"), taken)).status).toBe("link_failed");
    expect((await rowOf("admin"))?.auth_user_id).toBeNull();
  });

  it("will not relink an admin who is already linked", async () => {
    expect(await linkAdmin(local.db, name("linked"), randomUUID())).toEqual({
      status: "already_linked",
    });
  });
});

describe("createAuthAdmin", () => {
  const url = "https://abc.supabase.co/";
  const key = "sb_secret_example";
  /** The JSON text the client sent. Every call here sends a string body. */
  const sentBody = (init?: RequestInit) => (typeof init?.body === "string" ? init.body : "");
  const reply = (status: number, body: unknown) =>
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it.each([
    [undefined, key],
    [url, undefined],
    ["", key],
    ["ftp://abc.supabase.co", key],
    [url, "has a space"],
  ])("returns null for url %s and key %s", (badUrl, badKey) => {
    expect(createAuthAdmin({ url: badUrl, key: badKey })).toBeNull();
  });

  it("invites with a POST to /auth/v1/invite, sending the key only as headers", async () => {
    const id = randomUUID();
    const fetched = reply(200, { id });
    expect(await createAuthAdmin({ url, key })?.invite(EMAIL)).toBe(id);
    const [target, init] = fetched.mock.calls[0] ?? [];
    expect(target).toBe("https://abc.supabase.co/auth/v1/invite");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(sentBody(init))).toEqual({ email: EMAIL });
    expect(sentBody(init)).not.toContain(key);
  });

  it("creates a confirmed user with a POST to /auth/v1/admin/users", async () => {
    const id = randomUUID();
    const fetched = reply(200, { id });
    expect(await createAuthAdmin({ url, key })?.create(EMAIL, "pw-123456")).toBe(id);
    const [target, init] = fetched.mock.calls[0] ?? [];
    expect(target).toBe("https://abc.supabase.co/auth/v1/admin/users");
    expect(JSON.parse(sentBody(init))).toEqual({
      email: EMAIL,
      password: "pw-123456",
      email_confirm: true,
    });
  });

  it("removes a user with a DELETE", async () => {
    const id = randomUUID();
    const fetched = reply(200, {});
    await createAuthAdmin({ url, key })?.remove(id);
    const [target, init] = fetched.mock.calls[0] ?? [];
    expect(target).toBe(`https://abc.supabase.co/auth/v1/admin/users/${id}`);
    expect(init?.method).toBe("DELETE");
  });

  it("throws with the HTTP status when Supabase refuses", async () => {
    reply(422, { error_code: "email_exists" });
    await expect(createAuthAdmin({ url, key })?.invite(EMAIL)).rejects.toMatchObject({
      status: 422,
    });
  });

  it("throws with status 0 when there is no answer, and when no user id comes back", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    await expect(createAuthAdmin({ url, key })?.invite(EMAIL)).rejects.toMatchObject({ status: 0 });
    vi.restoreAllMocks();
    reply(200, { id: "not-a-uuid" });
    await expect(createAuthAdmin({ url, key })?.invite(EMAIL)).rejects.toMatchObject({ status: 0 });
  });
});
