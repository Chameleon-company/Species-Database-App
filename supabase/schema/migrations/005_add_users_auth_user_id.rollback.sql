-- =============================================================================
-- ROLLBACK for migration 005: link each admin to a Supabase Auth user
-- =============================================================================
-- Created: 2026-12-06
--
-- Effect:
--   - Drops public.users.auth_user_id and its unique constraint.
-- The links to Supabase Auth are lost. Run the linking step again after a new
-- apply (docs/backend/ADMIN_LINKING.md). Flask sign-in does not use the column.
--
-- Deploy a Hono API that does not read the column BEFORE running this. In the
-- other order, every admin request fails until the column is back.
-- Idempotent.
-- =============================================================================

BEGIN;

ALTER TABLE public.users DROP COLUMN IF EXISTS auth_user_id;

COMMIT;
