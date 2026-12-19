import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "./db.ts";
import { users } from "./db/schema.ts";

const AUTH_TIMEOUT_MS = 10_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A Supabase Auth admin call that did not succeed. `status` is the HTTP status, 0 for no answer. */
export class AuthAdminError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Settings = { url?: string; key?: string };

const isHttpUrl = (text: string) =>
  URL.canParse(text) && ["http:", "https:"].includes(new URL(text).protocol);

/**
 * A client of the Supabase Auth admin API, or `null` when `url` or `key` is missing or cannot be
 * sent in a request. The key is the project's secret key. It goes to `url` only, a redirect is an
 * error, and a call fails after 10 seconds. Only server code may hold it, never a browser.
 */
export function createAuthAdmin({ url, key }: Settings) {
  if (!url || !key || !isHttpUrl(url) || !/^[\x21-\x7e]+$/.test(key)) return null;
  const root = `${url.replace(/\/+$/, "")}/auth/v1`;

  async function call(method: string, path: string, body?: object): Promise<{ id?: unknown }> {
    let response: Response;
    try {
      response = await fetch(`${root}${path}`, {
        method,
        headers: {
          apikey: key ?? "",
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: body && JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
    } catch (error) {
      throw new AuthAdminError(0, error instanceof Error ? error.message : String(error));
    }
    const text = await response.text();
    // The answer can hold the email address, so only its start is kept for a message.
    if (!response.ok) throw new AuthAdminError(response.status, text.slice(0, 200));
    return text ? (JSON.parse(text) as { id?: unknown }) : {};
  }

  /** The id of a new user from `answer`, or an error when Supabase sent none. */
  const idOf = (answer: { id?: unknown }) => {
    if (typeof answer.id === "string" && UUID.test(answer.id)) return answer.id;
    throw new AuthAdminError(0, "Supabase Auth sent no user id");
  };

  return {
    /** Creates the user and emails them a link to choose a password. Needs the project's SMTP. */
    invite: async (email: string) => idOf(await call("POST", "/invite", { email })),
    /** Creates a user with a confirmed email and `password`. For local and test databases. */
    create: async (email: string, password: string) =>
      idOf(await call("POST", "/admin/users", { email, password, email_confirm: true })),
    remove: async (id: string) => {
      await call("DELETE", `/admin/users/${id}`);
    },
  };
}

export type AuthAdmin = NonNullable<ReturnType<typeof createAuthAdmin>>;

/** What happened to one admin. Only `linked` changed anything. */
export type LinkResult =
  | { status: "linked"; authUserId: string }
  | { status: "already_linked" | "not_found" | "ambiguous" | "not_active_admin" | "bad_input" }
  | { status: "auth_failed" | "link_failed"; detail: string };

type Row = {
  user_id: number;
  role: string;
  is_active: boolean | null;
  auth_user_id: string | null;
};

/** The one `users` row called `name`, or the result that says why there is none. */
async function findAdmin(db: Db, name: string): Promise<Row | LinkResult> {
  const rows: Row[] = await db
    .select({
      user_id: users.user_id,
      role: users.role,
      is_active: users.is_active,
      auth_user_id: users.auth_user_id,
    })
    .from(users)
    .where(eq(users.name, name))
    .limit(2);
  const [row] = rows;
  if (!row) return { status: "not_found" };
  if (rows.length > 1) return { status: "ambiguous" };
  if (row.role !== "admin" || row.is_active !== true) return { status: "not_active_admin" };
  if (row.auth_user_id) return { status: "already_linked" };
  return row;
}

/** Stores `authUserId` on the admin only while no id is stored, so two runs cannot overwrite. */
async function store(db: Db, userId: number, authUserId: string): Promise<boolean> {
  const done = await db
    .update(users)
    .set({ auth_user_id: authUserId, updated_at: sql`CURRENT_TIMESTAMP` })
    .where(and(eq(users.user_id, userId), isNull(users.auth_user_id)))
    .returning({ id: users.user_id });
  return done.length === 1;
}

/**
 * Links the admin called `name` to a Supabase Auth user that already exists, such as one who
 * signed in with Google. The unique column refuses an id that another admin holds.
 */
export async function linkAdmin(db: Db, name: string, authUserId: string): Promise<LinkResult> {
  if (!UUID.test(authUserId)) return { status: "bad_input" };
  const found = await findAdmin(db, name);
  if (!("user_id" in found)) return found;
  try {
    return (await store(db, found.user_id, authUserId))
      ? { status: "linked", authUserId }
      : { status: "link_failed", detail: "the admin changed while the link was written" };
  } catch (error) {
    return { status: "link_failed", detail: errorText(error) };
  }
}

/** One line of the admins file that `scripts/link-admins.ts` reads. */
export type AdminEntry = { email: string; authUserId: string };

/**
 * Why `entry` cannot link an admin, or `null` when it can. The linking script asks this about every
 * pending admin before it writes anything. A user id wins over an email, as it does when applying.
 */
export function entryProblem(entry: AdminEntry): string | null {
  if (entry.authUserId) return UUID.test(entry.authUserId) ? null : "the user id is not a uuid";
  return EMAIL.test(entry.email) ? null : "no valid email";
}

/** `invite` emails a link. `{ password }` creates a confirmed user, for local use only. */
export type How = "invite" | { password: string };

/**
 * Creates the Supabase Auth user for the admin called `name`, then stores its id in
 * `users.auth_user_id`. If the id cannot be stored, the new Auth user is deleted again, so a
 * failed run leaves nothing behind that cannot sign in to anything. SDA-B06's `POST /api/users`
 * calls this for every admin it creates.
 */
export async function provisionAdmin(
  db: Db,
  authAdmin: AuthAdmin,
  name: string,
  email: string,
  how: How,
): Promise<LinkResult> {
  if (!EMAIL.test(email)) return { status: "bad_input" };
  const found = await findAdmin(db, name);
  if (!("user_id" in found)) return found;

  let authUserId: string;
  try {
    authUserId =
      how === "invite"
        ? await authAdmin.invite(email)
        : await authAdmin.create(email, how.password);
  } catch (error) {
    return { status: "auth_failed", detail: errorText(error) };
  }

  try {
    if (await store(db, found.user_id, authUserId)) return { status: "linked", authUserId };
    await authAdmin.remove(authUserId).catch(() => undefined);
    return { status: "link_failed", detail: "the admin changed while the link was written" };
  } catch (error) {
    await authAdmin.remove(authUserId).catch(() => undefined);
    return { status: "link_failed", detail: errorText(error) };
  }
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
