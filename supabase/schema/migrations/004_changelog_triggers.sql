-- =============================================================================
-- Migration 004: record sync changes with database triggers (SDA-A12)
-- =============================================================================
-- Created: 2026-11-29
--
-- Phones sync from public.changelog. Until now only the API wrote it, so an edit
-- made in the dashboard or by a script never reached them.
--
-- Effect:
--   - Creates public.record_sync_change(), which anon and authenticated cannot
--     execute.
--   - Adds triggers on species_en, species_tet and media. Each change writes one
--     changelog row, with the next version, in the same transaction.
--       species_en   species CREATE, UPDATE or DELETE, by species_id
--       species_tet  species UPDATE, by species_id
--       media        media CREATE, UPDATE or DELETE, by media_id
--       TRUNCATE     DELETE with no id, which makes phones load the full bundle
--   - An UPDATE that changes no value writes nothing.
-- It changes no existing row.
--
-- Idempotent. Apply it BEFORE merging the API code that stops writing the
-- changelog. Until that code is deployed, the old API also writes its own rows.
-- The extra rows only cause an extra sync. See README.md, "Applying 004".
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.record_sync_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    -- Trigger arguments: the changelog entity_type and the id column.
    logged_type constant text := TG_ARGV[0];
    id_column constant text := TG_ARGV[1];
    -- A Tetum row is part of a species. Adding or removing a translation must
    -- not tell phones that the species itself was created or deleted.
    translation constant boolean := TG_TABLE_NAME = 'species_tet';
    old_id integer;
    new_id integer;
    ids integer[];
    operations text[];
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        ids := ARRAY[NULL::integer];
        operations := ARRAY['DELETE'];
    ELSIF TG_OP = 'INSERT' THEN
        ids := ARRAY[(to_jsonb(NEW) ->> id_column)::integer];
        operations := ARRAY[CASE WHEN translation THEN 'UPDATE' ELSE 'CREATE' END];
    ELSIF TG_OP = 'DELETE' THEN
        ids := ARRAY[(to_jsonb(OLD) ->> id_column)::integer];
        operations := ARRAY[CASE WHEN translation THEN 'UPDATE' ELSE 'DELETE' END];
    ELSE
        IF to_jsonb(OLD) = to_jsonb(NEW) THEN
            RETURN NULL;
        END IF;
        old_id := (to_jsonb(OLD) ->> id_column)::integer;
        new_id := (to_jsonb(NEW) ->> id_column)::integer;
        IF old_id = new_id THEN
            ids := ARRAY[new_id];
            operations := ARRAY['UPDATE'];
        ELSE
            -- A changed id removes one record from phones and adds another.
            ids := ARRAY[old_id, new_id];
            operations := CASE WHEN translation THEN ARRAY['UPDATE', 'UPDATE']
                               ELSE ARRAY['DELETE', 'CREATE'] END;
        END IF;
    END IF;

    -- The cascade from species_en removes this row after the species is gone.
    -- The species DELETE is already logged.
    IF translation AND TG_OP = 'DELETE' AND NOT EXISTS (
        SELECT 1 FROM public.species_en e WHERE e.species_id = ids[1]
    ) THEN
        RETURN NULL;
    END IF;

    -- One writer at a time until the transaction ends. Without this, two writers
    -- can take the same version, or a higher version can become visible first,
    -- and a phone that synced past it would never get the lower one.
    -- Reading the changelog is still allowed.
    LOCK TABLE public.changelog IN EXCLUSIVE MODE;

    FOR i IN 1 .. array_length(ids, 1) LOOP
        -- An empty changelog starts at 2, because /api/bundle already reports
        -- version 1 then, and a phone only asks for versions above its own.
        INSERT INTO public.changelog (version, entity_id, entity_type, operation)
        SELECT coalesce(max(c.version), 1) + 1, ids[i], logged_type, operations[i]
        FROM public.changelog c;
    END LOOP;

    RETURN NULL;
END $$;

-- 002 cannot cover functions created later. See README.md, "Applying 002".
REVOKE EXECUTE ON FUNCTION public.record_sync_change() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER species_en_sync_change
    AFTER INSERT OR UPDATE OR DELETE ON public.species_en
    FOR EACH ROW EXECUTE FUNCTION public.record_sync_change('species', 'species_id');
CREATE OR REPLACE TRIGGER species_en_sync_truncate
    AFTER TRUNCATE ON public.species_en
    FOR EACH STATEMENT EXECUTE FUNCTION public.record_sync_change('species', 'species_id');

CREATE OR REPLACE TRIGGER species_tet_sync_change
    AFTER INSERT OR UPDATE OR DELETE ON public.species_tet
    FOR EACH ROW EXECUTE FUNCTION public.record_sync_change('species', 'species_id');
CREATE OR REPLACE TRIGGER species_tet_sync_truncate
    AFTER TRUNCATE ON public.species_tet
    FOR EACH STATEMENT EXECUTE FUNCTION public.record_sync_change('species', 'species_id');

CREATE OR REPLACE TRIGGER media_sync_change
    AFTER INSERT OR UPDATE OR DELETE ON public.media
    FOR EACH ROW EXECUTE FUNCTION public.record_sync_change('media', 'media_id');
CREATE OR REPLACE TRIGGER media_sync_truncate
    AFTER TRUNCATE ON public.media
    FOR EACH STATEMENT EXECUTE FUNCTION public.record_sync_change('media', 'media_id');

COMMIT;
