-- =============================================================================
-- ROLLBACK for migration 006: field app sign-in sessions
-- =============================================================================
-- Created: 2026-12-14
--
-- Effect:
--   - Drops public.field_sessions.
-- DESTRUCTIVE: every field sign-in session is deleted. Each field user must
-- sign in again online, at the next user-state call.
--
-- Revert the API code that serves /api/auth/login on Hono BEFORE running this.
-- Idempotent.
-- =============================================================================

BEGIN;

DROP TABLE IF EXISTS public.field_sessions;

COMMIT;
