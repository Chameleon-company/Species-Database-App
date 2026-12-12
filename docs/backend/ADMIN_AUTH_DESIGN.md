# SDA-B05: Admin sign-in with Supabase Auth (design)

Status: built in SDA-B05 and agreed with Michael on 6 Dec 2026. The Flask routes do not change.
The one-time step that links the existing admins is in [ADMIN_LINKING.md](ADMIN_LINKING.md).

## Goal

Admins sign in with Supabase Auth, with email and password or with Google.
The Hono API trusts only Supabase sessions and fills `requireAdmin` in `apps/api/src/require-admin.ts`.
The admin dashboard changes its sign-in in SDA-B07, which is outside this card.

## What was checked

Local stack: Supabase CLI 3.1.0, GoTrue v2.197.0, with `[auth] enabled = true` in `supabase/config.toml`.
A real token from it passes the API's checks end to end (`seed.sql` creates the admin `admin@example.test`).

- The access token is signed with **ES256**. The header carries a `kid`.
- The keys are public at `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`.
- The claims are `iss` (`<SUPABASE_URL>/auth/v1`), `aud` (`authenticated`), `sub` (the user id), `exp`, `iat`, `role` (`authenticated`), `aal`, `amr`, `session_id` and `email`.
- `expires_in` is 3600 seconds.
- The hosted production project signs with an ECC (P-256) key, which is ES256 (confirmed in the dashboard, JWT Keys). The hosted dev project has no asymmetric key yet, so its key set is empty until Michael switches it.

From the Supabase docs (https://supabase.com/docs/guides/auth/jwts and https://supabase.com/docs/guides/auth/signing-keys):

- A backend should verify the token against the JWKS. The docs show `jose` with `createRemoteJWKSet` and `jwtVerify`.
- The legacy shared HS256 secret is "no longer recommended". A project that still uses it has no JWKS keys.
- The JWKS is cached at the edge for 10 minutes. The API does not cache it longer.

Not answered by the docs, so not assumed here:

- What Supabase Auth does when the Google ID token has `email_verified` set to false.
- What it does when the token audience is not a configured client ID.
- Whether a user can change their own `user_metadata`.
- Whether Supabase attaches a Google sign-in to an existing user with the same email.

None of them affects access to the Hono API, because access depends on a user id that we linked ourselves.

## Decisions (Michael, 6 Dec 2026)

- Identify the admin by the Supabase user id in `public.users`, looked up on **every** request. A token stays valid until it expires, even after the user is deleted, so the lookup makes a change to `is_active` apply on the next request.
- `auth_user_id uuid`, unique, nullable, **no foreign key** to `auth.users`: the migration test runs on plain PostgreSQL, which has no `auth` schema.
- Use `jose`. `hono/jwk` fetches the key set on every request and has no cache, while `createRemoteJWKSet` caches the keys.
- Accept only ES256, and check `iss` and `aud`. Checked against a real token on the local stack.
- Tests sign tokens with a generated key and verify them with `createLocalJWKSet`.
- After migration 005 no admin has an `auth_user_id`. The admin-creating route creates or invites the Supabase Auth user and stores its id, and a one-time linking step moves the existing admins (ADMIN_LINKING.md).

## Design

### Who is an admin

The database decides, never the token. Migration 005 (`005_add_users_auth_user_id.sql`, with a rollback) adds `users.auth_user_id`.
The link is made by us, by user id, and never by matching an email at sign-in.
A Google account with a look-alike or unverified email has no row with its `sub`, so it is refused.

### `requireAdmin`

`createRequireAdmin(db, auth)` returns the guard that `createApp` uses when it is given `auth`.
`createAdminAuth(SUPABASE_URL)` builds `auth` from the project URL in `server.ts`. Without `SUPABASE_URL`, every admin route answers 401, so nothing is open by accident.

1. No `Authorization` header: `401`, `{"error": "missing admin token"}`. A header that is not `Bearer <token>`: `401`, `{"error": "invalid token"}`.
2. Verify the token with `jose`:
   - keys from the project JWKS URL, cached by `jose`, one fetch at most per 30 seconds for an unknown key id, 5 second timeout
   - `issuer` is `<SUPABASE_URL>/auth/v1`, `audience` is `authenticated`
   - `algorithms` is `["ES256"]`, so HS256, RS256 and `none` are refused
   - `exp` and `sub` are required, and `sub` must be a uuid
   - a bad signature, wrong issuer or audience, an expired token or an unknown key id: `401`, `{"error": "invalid token"}`
3. Read `role` and `is_active` from `public.users` where `auth_user_id` is the token `sub`. One query, two columns. SDA-B11 adds a short cache.
4. No row, `is_active` not true, or `role` not `admin`: `403`, `{"error": "admin access required"}`.
5. The key set cannot be fetched, or the database fails: `503`, `{"error": "admin sign-in is unavailable"}`. The rest of the API keeps running. Any error that is not clearly a bad token is a 503, never a pass.

`createApp` still takes `guardAdmin`, so other tests keep replacing it.

### Creating and linking admins

`apps/api/src/provision-admin.ts`:

- `createAuthAdmin({ url, key })` is a small client of the Supabase Auth admin API: `invite`, `create` and `remove`. The key is the project's secret key and goes to `url` only.
- `provisionAdmin(db, auth, name, email, how)` creates (or invites) the Supabase user and stores its id. If the id cannot be stored, it deletes the new Supabase user again. SDA-B06's `POST /api/users` calls it for each admin it creates. Flask's route does not change.
- `linkAdmin(db, name, authUserId)` links an admin to a Supabase user that already exists.
- `apps/api/scripts/link-admins.ts` is the one-time script for the existing admins. It is a dry run unless `--apply` is given.

### Google

Google sign-in is configured in the Supabase dashboard: the OAuth client ID and secret, and the list of authorized client IDs.
The API never sees a Google token, which closes the two gaps listed in SDA-S13 for the Hono path.
The Flask route stays as it is until Flask is retired.

### Sessions

| | Flask today | Supabase Auth |
| --- | --- | --- |
| Access token | 40 minutes | 60 minutes |
| Refresh | 7 days | single use, rotates, no fixed end |
| Sessions per admin | newest login only | several |
| Revoke on sign-out | yes | yes, the session row is removed |

A fixed session limit and an inactivity timeout are Pro plan options, so the Free plan has neither.
This is the main place where the result is not "the same or better". Michael should decide whether that is acceptable.

## Still open

1. Who sets up the Google provider in the Supabase dashboard, and which OAuth client the dashboard uses.
2. Who supplies the admin email list, and who runs the linking script on production.
3. Is 2FA (TOTP) in scope for this card? The token already carries `aal` and `amr`, so a later check is small.
4. Is the Free plan session behaviour above acceptable?
5. Michael switches the dev project to an asymmetric signing key.

## Tests

- `apps/api/test/require-admin.test.ts`: no header, malformed headers, expired, no `exp`, no `sub`, a `sub` that is not a uuid, wrong signature, unknown key id, wrong issuer, wrong audience, an HS256 token, an unsigned token, a valid token for an unlinked user, a non-admin, an inactive admin, a deactivation that applies on the next request, a role claim that is ignored, the key fetch failing or timing out (503), and the database failing (503).
- `apps/api/test/provision-admin.test.ts`: the database logic with a fake Auth client, and the HTTP client with a stubbed `fetch`.
- `supabase/schema/migrations/test_migration.sh`: `check_005`, with the rollback and a schema match against `TableSchema.sql`.
