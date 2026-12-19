// SDA-B05: the one-time step that moves the existing admins to Supabase Auth.
// docs/backend/ADMIN_LINKING.md explains it, the dry run and the production checklist.
//
//   node --env-file=<env file> scripts/link-admins.ts --file admins.csv          (dry run)
//   node --env-file=<env file> scripts/link-admins.ts --file admins.csv --apply  (changes data)
//
// The CSV has a header line `name,email,auth_user_id`. `name` is the admin's name in public.users.
// Give an `email` to invite a new Supabase user, or an `auth_user_id` to link a user who already
// exists (for example one who signed in with Google). Fields cannot contain commas.
//
// Every active admin without a link needs a usable line. If one has none, nothing is changed.
import { readFileSync } from "node:fs";
import { and, asc, eq, isNull } from "drizzle-orm";
import { createDb, type Db } from "../src/db.ts";
import { users } from "../src/db/schema.ts";
import {
  createAuthAdmin,
  entryProblem,
  linkAdmin,
  provisionAdmin,
  type AdminEntry,
  type AuthAdmin,
  type LinkResult,
} from "../src/provision-admin.ts";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** The value after `flag` in the command line, or `undefined`. */
const optionOf = (flag: string) => {
  const at = process.argv.indexOf(flag);
  return at === -1 ? undefined : process.argv[at + 1];
};

/** `a***@example.com`: enough to recognise an address in a log, not enough to copy it. */
const mask = (email: string) => email.replace(/^(.).*(@.*)$/, "$1***$2");

function readEntries(file: string): Map<string, AdminEntry> {
  const [header, ...lines] = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  const columns = (header ?? "").split(",").map((cell) => cell.trim());
  if (
    !columns.includes("name") ||
    !(columns.includes("email") || columns.includes("auth_user_id"))
  ) {
    fail(`${file} needs a header line with the columns name and email (or auth_user_id).`);
  }
  const entries = new Map<string, AdminEntry>();
  for (const line of lines) {
    const cells = line.split(",").map((cell) => cell.trim());
    const cell = (column: string) => cells[columns.indexOf(column)] ?? "";
    entries.set(cell("name"), { email: cell("email"), authUserId: cell("auth_user_id") });
  }
  return entries;
}

const describeEntry = (entry: AdminEntry) =>
  entry.authUserId ? "link to an existing Supabase user" : `invite ${mask(entry.email)}`;

async function applyEntry(
  db: Db,
  auth: AuthAdmin | null,
  name: string,
  entry: AdminEntry,
): Promise<LinkResult> {
  if (entry.authUserId) return linkAdmin(db, name, entry.authUserId);
  if (!auth) return { status: "auth_failed", detail: "SUPABASE_URL or SUPABASE_KEY is not set" };
  return provisionAdmin(db, auth, name, entry.email, "invite");
}

const file = optionOf("--file") ?? fail("Give the admins file: --file admins.csv");
const apply = process.argv.includes("--apply");
const databaseUrl = process.env.DATABASE_URL ?? fail("DATABASE_URL is not set.");
const entries = readEntries(file);
const { db, close } = createDb(databaseUrl);
const auth = createAuthAdmin({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_KEY });

console.log(`Database: ${new URL(databaseUrl).host}`);
console.log(
  `Supabase: ${process.env.SUPABASE_URL ? new URL(process.env.SUPABASE_URL).host : "not set"}`,
);
console.log(apply ? "Mode: APPLY, this changes data" : "Mode: dry run, nothing is changed");

// Only active admins who have no link yet need one.
const pending = await db
  .select({ id: users.user_id, name: users.name, provider: users.auth_provider })
  .from(users)
  .where(and(eq(users.role, "admin"), eq(users.is_active, true), isNull(users.auth_user_id)))
  .orderBy(asc(users.user_id));

// All or nothing: a run that links some admins and skips others is easy to read as finished, and
// the skipped ones lose access when the dashboard moves. So one unusable line stops the whole run.
const stopped = pending.some(({ name }) => {
  const entry = entries.get(name);
  return !entry || entryProblem(entry) !== null;
});

let problems = 0;
for (const { id, name, provider } of pending) {
  // The user id and sign-in provider let the owner tick each admin off against the production
  // list in docs/backend/ADMIN_LINKING.md ("The three production admins").
  const who = `${name} (user ${id}, ${provider})`;
  const entry = entries.get(name);
  if (!entry) {
    console.log(`MISSING  ${who}: not in ${file}`);
    problems++;
    continue;
  }
  const problem = entryProblem(entry);
  if (problem) {
    console.log(`INVALID  ${who}: ${problem}`);
    problems++;
    continue;
  }
  if (!apply || stopped) {
    console.log(`PLAN     ${who}: ${describeEntry(entry)}`);
    continue;
  }
  const result = await applyEntry(db, auth, name, entry);
  const detail = "detail" in result ? ` (${result.detail})` : "";
  console.log(
    `${result.status === "linked" ? "LINKED  " : "FAILED  "} ${who}: ${result.status}${detail}`,
  );
  if (result.status !== "linked") problems++;
}

const known = new Set(pending.map((row) => row.name));
for (const name of entries.keys()) {
  if (!known.has(name)) console.log(`SKIPPED  ${name}: not an active admin without a link`);
}
console.log(`${pending.length} admin(s) to link, ${problems} problem(s).`);
if (apply && stopped) {
  console.log("STOPPED: nothing was changed. Fix each MISSING or INVALID admin, then run again.");
}
await close();
process.exit(problems === 0 ? 0 : 1);
