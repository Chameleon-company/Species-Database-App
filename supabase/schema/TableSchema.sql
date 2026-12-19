-- Full schema snapshot. Run it in the Supabase SQL editor to build a new database.
-- It needs the Supabase roles anon, authenticated and service_role.
-- supabase/schema/migrations/test_migration.sh creates those roles to load it into plain PostgreSQL.

--users for admin login
CREATE TABLE IF NOT EXISTS public.users (
    user_id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    password_hash VARCHAR(255), -- null if using google login
    role VARCHAR(50) NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    auth_provider TEXT NOT NULL DEFAULT 'local'
);

--species data (eng)
CREATE TABLE IF NOT EXISTS public.species_en (
    species_id SERIAL PRIMARY KEY,
    scientific_name VARCHAR(200) NOT NULL,
    common_name VARCHAR(100) NOT NULL,
    etymology VARCHAR(1000),
    habitat VARCHAR(500),
    identification_character VARCHAR(2000),
    leaf_type VARCHAR(225) NOT NULL,
    fruit_type VARCHAR(225) NOT NULL,
    phenology VARCHAR(1000),
    seed_germination VARCHAR(2000),
    pest VARCHAR(2000),
    definition VARCHAR(2000)
);

--species data (tet translation)
CREATE TABLE IF NOT EXISTS public.species_tet (
    species_id SERIAL PRIMARY KEY,
    scientific_name VARCHAR(200) NOT NULL,
    common_name VARCHAR(100) NOT NULL,
    etymology VARCHAR(1000),
    habitat VARCHAR(500),
    identification_character VARCHAR(2000),
    leaf_type VARCHAR(225) NOT NULL,
    fruit_type VARCHAR(225) NOT NULL,
    phenology VARCHAR(1000),
    seed_germination VARCHAR(2000),
    pest VARCHAR(2000),
    definition VARCHAR(2000),
    CONSTRAINT species_tet_species_id_fkey
      FOREIGN KEY (species_id)
      REFERENCES public.species_en(species_id)
      ON DELETE CASCADE
);

-- NOTE: species_en.definition / species_tet.definition are added to EXISTING
-- databases by supabase/schema/migrations/001_add_definition_and_storage_version.sql.
-- This file is the full-schema snapshot for creating a database from scratch;
-- it is not a change history. See supabase/schema/migrations/README.md.

--changelog used for incremental sync to devices. Triggers at the end of this
--file write the species and media rows. API code must not insert them.
CREATE TABLE IF NOT EXISTS public.changelog (
    change_id SERIAL PRIMARY KEY,
    version INT NOT NULL,
    entity_id INT,
    entity_type VARCHAR(50) NOT NULL,
    operation VARCHAR(50) NOT NULL,
    changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

--simple analytics for admin logins
CREATE TABLE IF NOT EXISTS public.analytics (
    event_id SERIAL PRIMARY KEY,
    user_id INT NOT NULL,
    login_time TIMESTAMP NOT NULL,
    duration INT NOT NULL,
    location VARCHAR(255),
    event_type VARCHAR(50) DEFAULT 'login',
    CONSTRAINT analytics_user_id_fkey
      FOREIGN KEY (user_id)
      REFERENCES public.users(user_id)
      ON DELETE CASCADE
);

--images and videos linked to species
CREATE TABLE IF NOT EXISTS public.media (
    media_id SERIAL PRIMARY KEY,
    species_id INT NOT NULL,
    species_name TEXT NOT NULL,
    media_type TEXT,
    download_link TEXT NOT NULL,
    streaming_link TEXT,
    alt_text TEXT,
    storage_version INTEGER DEFAULT 1 NOT NULL,
    CONSTRAINT media_media_type_check
      CHECK (media_type IN ('image','video')),
    CONSTRAINT media_species_id_fkey
      FOREIGN KEY (species_id)
      REFERENCES public.species_en(species_id)
      ON DELETE CASCADE
);

-- NOTE: media.storage_version is added to EXISTING databases by
-- supabase/schema/migrations/001_add_definition_and_storage_version.sql.

--active admin login sessions
CREATE TABLE IF NOT EXISTS public.admin_sessions (
    session_id SERIAL PRIMARY KEY,
    user_id INT NOT NULL,
    access_token TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT now(),
    refresh_token_hash TEXT,
    refresh_expires_at TIMESTAMPTZ,
    last_activity TIMESTAMPTZ DEFAULT now(),
    ip_address INET,
    user_agent TEXT,
    revocation_reason TEXT,
    CONSTRAINT admin_sessions_user_id_fkey
      FOREIGN KEY (user_id)
      REFERENCES public.users(user_id)
      ON DELETE CASCADE
);

--admin session audit history
CREATE TABLE IF NOT EXISTS public.admin_session_audit (
    audit_id SERIAL PRIMARY KEY,
    session_id INT,
    user_id INT NOT NULL,
    event_type VARCHAR(50) NOT NULL,
    event_timestamp TIMESTAMPTZ DEFAULT now(),
    ip_address INET,
    user_agent TEXT,
    details JSONB,
    CONSTRAINT admin_session_audit_session_id_fkey
      FOREIGN KEY (session_id)
      REFERENCES public.admin_sessions(session_id)
      ON DELETE CASCADE,
    CONSTRAINT admin_session_audit_user_id_fkey
      FOREIGN KEY (user_id)
      REFERENCES public.users(user_id)
      ON DELETE CASCADE
);

-- Backup of the species_tet rows that migration 003 changed. The 003 rollback
-- reads it. merged_into holds the partner id of each merged orphan.
-- Existing databases get this from
-- supabase/schema/migrations/003_merge_orphan_tetum_rows.sql.
CREATE TABLE IF NOT EXISTS public.species_tet_s07_backup (
    LIKE public.species_tet,
    merged_into INT,
    PRIMARY KEY (species_id)
);
ALTER TABLE public.species_tet_s07_backup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.species_tet_s07_backup FROM anon, authenticated;

-- Row level security and client-role access. Existing databases get this from
-- supabase/schema/migrations/002_enable_rls_and_revoke_client_roles.sql.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.species_en ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.species_tet ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.changelog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.analytics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_session_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

-- Sync triggers: every change to species or media writes a changelog row, so
-- phones get it whatever made the change. Existing databases get this from
-- supabase/schema/migrations/004_changelog_triggers.sql.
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

-- Model releases for offline identification (SDA-B21). Existing databases get
-- this from supabase/schema/migrations/005_model_releases.sql. The `models`
-- Storage bucket is not here: the local stack makes it from supabase/config.toml,
-- and 005 makes it on a Supabase project.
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
