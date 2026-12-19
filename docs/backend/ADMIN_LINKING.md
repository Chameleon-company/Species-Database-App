# Linking the existing admins to Supabase Auth (SDA-B05)

The Hono API accepts only Supabase Auth sessions for admin routes. A session token says who the
caller is. `public.users` says what they may do, and `users.auth_user_id` joins the two.
Migration 005 adds that column empty, so **after 005 no admin can use the Hono API until they are
linked**. Flask sign-in keeps working the whole time, because the Flask routes do not change.

This is a one-time step for the admins that exist today. A new admin is linked when they are
created: SDA-B06's `POST /api/users` calls `provisionAdmin` in `apps/api/src/provision-admin.ts`,
which creates (or invites) the Supabase Auth user and stores its id in the same call.

Finish the linking **before the admin dashboard starts calling the Hono admin routes** (SDA-B07).
Until then the dashboard uses the Flask routes, which are not affected.

## The three production admins

Six production rows have the admin role, and only three of them stay admins: users 7, 27 and 28
(decided by Michael, December 2026). Change the other three first, then link these three. The script
needs a line for every active admin, so it stops while 17, 25 or 26 is still one.

### 1. Take the admin role from users 17, 25 and 26

The owner of the project runs this. It takes effect at once on the current dashboard too, because
the Flask routes check the role on every request.

```sql
update public.users set role = 'user', updated_at = current_timestamp where user_id in (25, 26);
-- 17 is an old account nobody vouches for, so it is switched off. `set role = 'user'` also works.
update public.users set is_active = false, updated_at = current_timestamp where user_id = 17;
```

### 2. Link users 7, 27 and 28

| `user_id` | Signs in today with | Supabase Auth user today | How to link |
| --- | --- | --- | --- |
| 7 | password | yes, made with an email and a password | `auth_user_id` column: the id of that user (Authentication, Users) |
| 27, 28 | Google | no, the rows were added in the table editor | `email` column: the script invites them. See "Google admins" |

Before building the file, the owner runs this read-only query on the project and checks that it
returns those three rows. If it shows any other row, find out who that is before linking.

```sql
select user_id, name, auth_provider, auth_user_id is not null as linked
from public.users
where role = 'admin' and is_active
order by user_id;
```

The script finds each admin by `name`, so the file needs the exact `name` from this query. The email
addresses are sent privately and go only into the file, which stays outside the repository. The
dry run prints the `user_id` and the provider next to each name, so you can tick off all three.

### Check every address

**The script stops if any active admin has no usable line.** It needs a well-formed email or a user
id for each one. With one missing or invalid, `--apply` changes nothing and exits 1. An admin who
should no longer have access is deactivated or given another role by the owner, not left out.

The script can check only the shape of an address. **Before inviting, confirm with each admin that
they can read that mailbox and that the team or the person owns its domain.** An invite to an
address someone else controls hands them an admin account, and they can reset its password later.
A placeholder address such as one made up for a test account is not safe to invite or to create.

## Who runs it

The owner of the Supabase project runs every production command. Claude and the code never hold a
production key. The script reads `DATABASE_URL`, `SUPABASE_URL` and `SUPABASE_KEY` from the
environment, and prints the database and Supabase hosts before it does anything, so check them.

## Before you start

- [ ] Migration 005 is applied to the database you are linking (`supabase/schema/migrations/README.md`, "Applying 005").
- [ ] The project signs tokens with an asymmetric key (Project Settings, JWT Keys, "ECC (P-256)"). The API accepts only ES256, so a project on the legacy secret is refused. Production already uses ECC (P-256). **Dev has no asymmetric key yet**, so switch it first.
- [ ] Email works for invites. Supabase's built-in email sender allows only a few messages an hour, so for more than a handful of admins set up the project's SMTP, or invite in batches.
- [ ] Self sign-up is off in the project (Authentication, Sign In / Providers, "Allow new users to sign up"). It was on for dev and production on 13 December 2026. A self-made account gets 403, because it is not linked, but nobody should be able to take an admin's address before the invite.
- [ ] If an invite fails because the address already has a user, do not link that user's id until you know who created it.
- [ ] You know each admin's email address. `public.users.name` is a login name, not always an email.

## 1. Write the admins file

A CSV with the header `name,email,auth_user_id`, outside the repository (it holds personal data
and must never be committed). `name` is the admin's `name` in `public.users`. For each admin give
either an `email`, to invite a new Supabase user, or an `auth_user_id`, to link a user who already
exists in Supabase Auth. Fields cannot contain commas.

```csv
name,email,auth_user_id
alice,alice@example.org,
bob,,3f2b8a52-0c1e-4d7a-9b44-0e5a1c6d7f90
```

## 2. Dry run

From `apps/api`, with the three variables set for the project you are linking:

```powershell
node scripts/link-admins.ts --file C:\path\to\admins.csv
```

Nothing is changed. Each active admin without a link prints `PLAN`, `MISSING` when the file has no
line for them, or `INVALID` when the line has no usable email or user id. The exit code is 1 while
any admin is `MISSING` or `INVALID`. Check the two host names at the top, then fix the file until
there are no problems.

## 3. Apply

```powershell
node scripts/link-admins.ts --file C:\path\to\admins.csv --apply
```

If any admin is `MISSING` or `INVALID`, the run prints `STOPPED` and changes nothing: no invite is
sent and no id is stored. Otherwise each admin prints `LINKED` or `FAILED` with the reason. A failed
admin changes nothing: if an invite was sent but the id could not be stored, the new Supabase user
is deleted again. Run the same command again to retry only the admins who are still unlinked.

## 4. Check

- Each invited admin follows the invite email, sets a password, and signs in (the dashboard sign-in
  itself moves in SDA-B07, so until then check with a token request). See "Setting the password".
- Call an admin route with the token, for example `GET /upload-media`. Expect 200 for a linked
  active admin, 403 for a Supabase user who is not linked, and 401 with no token.
- Confirm no admin is left: `select name from public.users where role = 'admin' and is_active and auth_user_id is null;` returns no rows.

## Setting the password

An invite link signs the person in once. Choosing a password needs a page that does it, and **the
dashboard has no such page until it signs in through Supabase (SDA-B07)**. So either:

- invite now and have B07 handle the invite link with a "choose a password" screen, or
- if an admin must sign in before then, the owner makes their user in the dashboard (Authentication,
  Users, "Add user", "Create new user", with auto confirm), passes the password to them privately,
  and links it with an `auth_user_id` line instead of an `email` line.

## Google admins (users 27 and 28)

**Which way:** invite them with the script, in the same run as the others, with an `email` line in
the file. **When the id is stored:** at `--apply`, in the same call that creates the Supabase user.
It is not stored later, after their first Google sign-in.

The Google provider was off on dev and production on 13 December 2026, so a Google sign-in cannot
work until it is turned on with an OAuth client. Until it is on in production, 27 and 28 sign in
with email and password.

**Not confirmed, so test it on dev before telling them to use Google.** Michael turns the provider
on for dev with the same OAuth client that Flask uses.

- Supabase documents that it links identities with the same email to one user. It does not say
  what happens for an invited user who has not accepted the invite, so try both cases.
- Invite one test address, then sign in with Google using that address. Open Authentication, Users
  and check that there is still **one** user with two identities and the same id.
- If a second user appears, its token is for an id that is not linked, so the API answers 403 and
  nothing else breaks. The two admins then keep using email and password.

## Undo

- Roll back migration 005 (`005_add_users_auth_user_id.rollback.sql`). It drops the column, so the
  links are lost and a later apply must be linked again. Deploy an API that does not read the
  column first.
- The Supabase users the script created stay in Supabase Auth. Delete them in the dashboard
  (Authentication, Users) if you no longer want them.
- Nothing here touches the Flask password hashes or sessions.

## Local development

`supabase/seed.sql` creates the local admin for you: sign in to the local Supabase Auth as
`admin@example.test` with the password `admin`. It is linked to the `admin` row in `public.users`
already, so no script is needed.
