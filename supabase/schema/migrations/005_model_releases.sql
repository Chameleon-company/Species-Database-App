-- =============================================================================
-- Migration 005: model releases for offline identification (SDA-B21)
-- =============================================================================
-- Created: 2026-12-20
--
-- The field app runs the LiteRT model on the phone (SDA-I04). A new model has
-- to reach phones on their next sync, so every release is a row here, and the
-- changelog trigger raises the sync version when a release is added or
-- changed. /api/bundle serves the newest active release as its `model` object.
--
-- Effect:
--   - Creates public.model_labels_valid(), which anon and authenticated cannot
--     execute. The table's CHECK uses it.
--   - Creates public.model_releases. One row is one model file and its labels.
--     They go up in one INSERT, so a model never exists without its labels.
--       labels       JSON array in the model's output order. Element i is
--                    {"class_index": i, "species_id": <int>, "scientific_name": <text>}.
--                    Its length must equal num_classes, the size of the model
--                    output, or the INSERT fails.
--       file_url     public URL of models/<sha256>.tflite. A new file always
--                    has a new URL, so a cached old file never hides it.
--       active       the bundle serves the newest active release. Setting a
--                    bad release to false rolls phones back to the one before.
--   - RLS on, no privilege for anon or authenticated. Only the API and the
--     publish script (service_role) read and write it.
--   - Adds triggers that write a `model` changelog row, so the bundle version
--     and its ETag change with every release.
--   - Creates the public `models` Storage bucket on a Supabase project. A plain
--     PostgreSQL database (the migration harness) has no storage schema, so
--     that step is skipped there. The local stack gets the bucket from
--     supabase/config.toml.
-- It changes no existing row.
--
-- Needs 004 (public.record_sync_change). Idempotent.
-- Apply it BEFORE deploying the API code that reads model_releases. That code
-- fails /api/bundle without the table, and /health answers 503 without the
-- two new triggers. See README.md, "Applying 005".
-- =============================================================================

BEGIN;

-- Checks the shape of every label. A CHECK constraint cannot hold a subquery,
-- so the loop over the array lives here. The CASE keeps jsonb_array_length
-- away from a value that is not an array, where it would raise an error
-- instead of failing the check.
CREATE OR REPLACE FUNCTION public.model_labels_valid(labels jsonb, num_classes integer)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT CASE
        WHEN jsonb_typeof(labels) IS DISTINCT FROM 'array' THEN false
        WHEN jsonb_array_length(labels) <> num_classes THEN false
        ELSE NOT EXISTS (
            SELECT 1
            FROM jsonb_array_elements(labels) WITH ORDINALITY AS l(label, position)
            WHERE jsonb_typeof(l.label) IS DISTINCT FROM 'object'
               OR l.label -> 'class_index' IS DISTINCT FROM to_jsonb(l.position - 1)
               OR coalesce(l.label ->> 'species_id', '') !~ '^[0-9]+$'
               OR jsonb_typeof(l.label -> 'scientific_name') IS DISTINCT FROM 'string'
        )
    END
$$;

-- 002 cannot cover functions created later. See README.md, "Applying 002".
REVOKE EXECUTE ON FUNCTION public.model_labels_valid(jsonb, integer) FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.model_releases (
    release_id SERIAL PRIMARY KEY,
    version TEXT NOT NULL UNIQUE,
    file_url TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    num_classes INT NOT NULL,
    labels JSONB NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT model_releases_version_check CHECK (version ~ '^[0-9A-Za-z._-]{1,64}$'),
    CONSTRAINT model_releases_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT model_releases_file_url_check
        CHECK (file_url ~ '^https?://' AND file_url LIKE ('%/models/' || sha256 || '.tflite')),
    CONSTRAINT model_releases_size_bytes_check CHECK (size_bytes > 0),
    CONSTRAINT model_releases_labels_check
        CHECK (num_classes > 0 AND public.model_labels_valid(labels, num_classes))
);

ALTER TABLE public.model_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.model_releases FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.model_releases_release_id_seq FROM anon, authenticated;

CREATE OR REPLACE TRIGGER model_releases_sync_change
    AFTER INSERT OR UPDATE OR DELETE ON public.model_releases
    FOR EACH ROW EXECUTE FUNCTION public.record_sync_change('model', 'release_id');
CREATE OR REPLACE TRIGGER model_releases_sync_truncate
    AFTER TRUNCATE ON public.model_releases
    FOR EACH STATEMENT EXECUTE FUNCTION public.record_sync_change('model', 'release_id');

-- 50 MiB is the Free plan's largest file. The model is about 9.5 MB.
-- An existing bucket keeps its settings, except that it must be public,
-- because phones download the file without a key.
DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NOT NULL THEN
        INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        VALUES ('models', 'models', true, 52428800, ARRAY['application/octet-stream'])
        ON CONFLICT (id) DO UPDATE SET public = true;
    END IF;
END $$;

COMMIT;
