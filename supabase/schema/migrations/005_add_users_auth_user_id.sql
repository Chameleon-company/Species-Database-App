-- =============================================================================
-- Migration 005: link each admin to a Supabase Auth user (SDA-B05)
-- =============================================================================
-- Created: 2026-12-06
--
-- Admin sign-in moves to Supabase Auth. A Supabase token proves who the caller
-- is: its `sub` claim is the user id in auth.users. public.users says what that
-- person may do, so the API looks the admin up by that id on every request.
-- A token stays valid until it expires, even after the user is deleted, and the
-- lookup makes a change to is_active take effect on the next request.
--
-- Effect:
--   - Adds public.users.auth_user_id: uuid, nullable, unique.
--   - It has no foreign key to auth.users. The migration test runs on plain
--     PostgreSQL, which has no auth schema.
-- It changes no existing row. After it, no admin has an auth_user_id, so nobody
-- can sign in to the Hono API until each admin is linked. Flask sign-in is not
-- affected. See docs/backend/ADMIN_LINKING.md for the one-time linking step and
-- README.md, "Applying 005".
--
-- Idempotent. Apply it BEFORE deploying the API code that reads the column.
-- =============================================================================

BEGIN;

-- UNIQUE here creates the constraint users_auth_user_id_key. PostgreSQL allows
-- any number of NULLs in a unique column, so unlinked admins do not collide.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_user_id uuid UNIQUE;

COMMIT;
