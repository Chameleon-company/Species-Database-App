-- =============================================================================
-- ROLLBACK for migration 004: record sync changes with database triggers
-- =============================================================================
-- Created: 2026-11-29
--
-- Effect:
--   - Drops the 6 sync triggers and public.record_sync_change().
-- The changelog rows that the triggers wrote stay, because they record real
-- changes that phones still need.
--
-- Deploy the API code that writes the changelog BEFORE running this. In the
-- other order, changes made in between never reach phones.
-- Idempotent.
-- =============================================================================

BEGIN;

DROP TRIGGER IF EXISTS species_en_sync_change ON public.species_en;
DROP TRIGGER IF EXISTS species_en_sync_truncate ON public.species_en;
DROP TRIGGER IF EXISTS species_tet_sync_change ON public.species_tet;
DROP TRIGGER IF EXISTS species_tet_sync_truncate ON public.species_tet;
DROP TRIGGER IF EXISTS media_sync_change ON public.media;
DROP TRIGGER IF EXISTS media_sync_truncate ON public.media;

DROP FUNCTION IF EXISTS public.record_sync_change();

COMMIT;
