-- =============================================================================
-- Migration 006: field app sign-in sessions (SDA-B16)
-- =============================================================================
-- Created: 2026-12-14
--
-- The Hono API gives a field user a token at sign-in. The field app sends it to
-- GET /api/auth/user-state, so the API knows who asks (SDA-S11).
--
-- Effect:
--   - Creates public.field_sessions. Each row is one signed-in device.
--       token_hash    SHA-256 of the token, as 64 lower-case hex characters.
--                     The token itself is never stored.
--       user_id       the users row. Deleting the user deletes its sessions.
--       last_seen_at  the last sign-in or user-state call.
--       expires_at    the API moves it forward on each user-state call.
--   - RLS is on, and anon and authenticated have no access. Only the API, as
--     the database owner, reads and writes the table.
--   - Adds a unique index on lower(name) in public.users. Sign-in finds one
--     account for each name, and two names that differ only in case are one
--     name. It fails if two users already share a name. See README.md.
--   - Adds the trigger users_end_field_sessions. It deletes a user's sessions
--     when is_active changes from true, or when password_hash changes.
-- It changes no existing row.
--
-- Idempotent. Apply it BEFORE deploying the API code that serves
-- /api/auth/login on Hono. See README.md, "Applying 006".
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.field_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT field_sessions_token_hash_check
      CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT field_sessions_user_id_fkey
      FOREIGN KEY (user_id)
      REFERENCES public.users(user_id)
      ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS field_sessions_user_id_idx ON public.field_sessions (user_id);

ALTER TABLE public.field_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.field_sessions FROM anon, authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS users_name_lower_key ON public.users (lower(name));

CREATE OR REPLACE FUNCTION public.end_field_sessions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    DELETE FROM public.field_sessions WHERE user_id = NEW.user_id;
    RETURN NULL;
END $$;

REVOKE EXECUTE ON FUNCTION public.end_field_sessions() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER users_end_field_sessions
    AFTER UPDATE OF is_active, password_hash ON public.users
    FOR EACH ROW
    WHEN ((OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE)
          OR OLD.password_hash IS DISTINCT FROM NEW.password_hash)
    EXECUTE FUNCTION public.end_field_sessions();

COMMIT;
