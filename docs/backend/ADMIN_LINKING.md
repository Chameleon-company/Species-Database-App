# Linking the existing admins to Supabase Auth (SDA-B05)

The Hono API accepts only Supabase Auth sessions for admin routes. A session token says who the
caller is. `public.users` says what they may do, and `users.auth_user_id` joins the two.
Migration 005 adds that column empty, so **after 005 no admin can use the Hono API until they are
linked**. Flask sign-in keeps working the whole time, because the Flask routes do not change.

This is a one-time step for the admins that exist today. A new admin is linked when they are
created: SDA-B06's `POST /api/users` calls `provisionAdmin` in `apps/api/src/provision-admin.ts`,
which creates (or invites) the Supabase Auth user and stores its id in the same call.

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

## Google sign-in

An admin who signs in with Google needs a Supabase Auth user, and with self sign-up off, Supabase
will not create one at first sign-in. Create it with the same email as their Google account (an
`email` row in the file), then link it as above. Whether Supabase then attaches the Google
identity to that existing user when the emails match is **not yet confirmed**: test it on dev with
one account before relying on it.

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
