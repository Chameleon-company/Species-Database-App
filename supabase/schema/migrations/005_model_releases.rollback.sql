-- =============================================================================
-- ROLLBACK for migration 005: model releases for offline identification
-- =============================================================================
-- Created: 2026-12-20
--
-- Effect:
--   - Drops public.model_releases with its two triggers, and
--     public.model_labels_valid().
-- It keeps:
--   - The `model` changelog rows, because their versions are part of the
--     sequence phones sync from. The API before 005 ignores that entity type.
--   - The `models` bucket and its files. Phones that already hold a model keep
--     working offline, and Supabase refuses to delete a bucket from SQL.
--     Empty and delete it in the dashboard if it must go.
--
-- Deploy the API code from before SDA-B21 BEFORE running this. The newer code
-- fails /api/bundle without the table.
-- Destructive: every release row is lost. Export it first if it may be needed:
--   SELECT * FROM public.model_releases ORDER BY release_id;
-- Idempotent.
-- =============================================================================

BEGIN;

DROP TABLE IF EXISTS public.model_releases;
DROP FUNCTION IF EXISTS public.model_labels_valid(jsonb, integer);

COMMIT;
