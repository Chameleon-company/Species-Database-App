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

## The six production admins

Production has six active admins. Michael checked them after the 8 December product owner meeting.
Only one of them has a Supabase Auth user today, so the other five must be created or invited, and
all six must be linked, or the missing ones lose admin access when the dashboard moves.

| `user_id` | `auth_provider` | Supabase Auth user today | How to link |
| --- | --- | --- | --- |
| 7 | not recorded here | yes, made with an email and a password | `auth_user_id` column: the id of that user (Authentication, Users) |
| 17, 25, 26 | not recorded here | no | `email` column: the script invites them. Run the check below first, because one of them could be a Google admin |
| 27, 28 | `google` | no, the product owner added the rows in the table editor, so no Auth user exists | `email` column: the script invites them. See "Google admins" |

Before building the file, the owner runs this read-only query on the project and checks that it
returns the six rows above (a different list means the table changed, so follow the list):

```sql
select user_id, name, auth_provider, auth_user_id is not null as linked
from public.users
where role = 'admin' and is_active
order by user_id;
```

The script finds each admin by `name`, so the file needs the exact `name` from this query. The email
addresses are sent privately and go only into the file, which stays outside the repository. The
dry run prints the `user_id` and the provider next to each name, so you can tick off all six.

## Who runs it

The owner of the Supabase project runs every production command. Claude and the code never hold a
production key. The script reads `DATABASE_URL`, `SUPABASE_URL` and `SUPABASE_KEY` from the
environment, and prints the database and Supabase hosts before it does anything, so check them.

## Before you start

- [ ] Migration 005 is applied to the database you are linking (`supabase/schema/migrations/README.md`, "Applying 005").
- [ ] The project signs tokens with an asymmetric key (Project Settings, JWT Keys, "ECC (P-256)"). The API accepts only ES256, so a project on the legacy secret is refused. Production already uses ECC (P-256). **Dev has no asymmetric key yet**, so switch it first.
- [ ] Email works for invites. Supabase's built-in email sender allows only a few messages an hour, so for more than a handful of admins set up the project's SMTP, or invite in batches.
- [ ] Self sign-up is off in the project (Authentication, Providers, Email, "Allow new users to sign up"). Nobody should be able to create an account that can later be linked.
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

Nothing is changed. Each active admin without a link prints `PLAN`, or `MISSING` when the file has
no entry for them, and the exit code is 1 while any admin is missing. Check the two host names
at the top, then fix the file until there are no problems.

## 3. Apply

```powershell
node scripts/link-admins.ts --file C:\path\to\admins.csv --apply
```

Each admin prints `LINKED` or `FAILED` with the reason. A failed admin changes nothing: if an
invite was sent but the id could not be stored, the new Supabase user is deleted again. Run the
same command again to retry only the admins who are still unlinked.

## 4. Check

- Each admin follows the invite email, sets a password, and signs in (the dashboard sign-in itself
  moves in SDA-B07, so until then check with a token request).
- Call an admin route with the token, for example `GET /upload-media`. Expect 200 for a linked
  active admin, 403 for a Supabase user who is not linked, and 401 with no token.
- Confirm no admin is left: `select name from public.users where role = 'admin' and is_active and auth_user_id is null;` returns no rows.

## Google admins (users 27 and 28)

**Which way:** invite them with the script, in the same run as the other four, with an `email` row
in the file. **When the id is stored:** at `--apply`, in the same call that creates the Supabase
user. It is not stored later, after their first Google sign-in.

Why not wait for the first Google sign-in: the link would depend on Supabase letting a Google
sign-in create a user while self sign-up is off, and on the Google provider being set up. Neither
is confirmed (Supabase's documentation does not say whether a Google sign-in creates a user when
sign-up is off). An invite is an admin action, so it works with sign-up off and needs no Google
setup. With the id stored at apply time, 27 and 28 are linked on the same day as the others.

**Not confirmed, so test it on dev before telling them to use Google:**

- Supabase documents that it links identities with the same email to one user. It does not say
  what happens for an invited user who has not accepted the invite.
- On dev, with the Google provider on: invite one test address, then sign in with Google using
  that address. Open Authentication, Users and check that there is still **one** user with two
  identities and the same id.
- If a second user appears, its token is for an id that is not linked, so the API answers 403 and
  nothing else breaks. Then tell the two admins to follow the invite email, set a password, and
  sign in with email and password. Their access does not depend on the Google result.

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
