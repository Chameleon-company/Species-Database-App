-- =============================================================================
-- ROLLBACK for migration 006: field app sign-in sessions
-- =============================================================================
-- Created: 2026-12-14
--
-- Effect:
--   - Drops the trigger users_end_field_sessions and its function.
--   - Drops the unique index on lower(name) in public.users.
--   - Drops public.field_sessions.
-- DESTRUCTIVE: every field sign-in session is deleted. Each field user must
-- sign in again online, at the next user-state call.
--
-- Revert the API code that serves /api/auth/login on Hono BEFORE running this.
-- Idempotent.
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS users_end_field_sessions ON public.users;
DROP FUNCTION IF EXISTS public.end_field_sessions();
DROP INDEX IF EXISTS public.users_name_lower_key;
DROP TABLE IF EXISTS public.field_sessions;

COMMIT;
