#!/usr/bin/env bash
# =============================================================================
# Migration verification harness. See README.md for the checks it runs.
#
# Runs against a throwaway local PostgreSQL cluster. It never connects to
# Supabase and never reads .env.
#
# Requires PostgreSQL server binaries (initdb, pg_ctl, pg_dump, psql).
#   macOS:  brew install postgresql@16
#   Ubuntu: sudo apt install postgresql
#
# Usage: bash supabase/schema/migrations/test_migration.sh
# =============================================================================
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MIG="$REPO/supabase/schema/migrations"
SNAPSHOT="$REPO/supabase/schema/TableSchema.sql"
WORK=$(mktemp -d /tmp/sda-mig.XXXXXX) || { echo "!! FAIL: mktemp"; exit 1; }
DB=sda_mig_test
SNAPDB=sda_snapshot_test

best=""
best_v=""
for d in /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin /usr/lib/postgresql/*/bin; do
    [ -x "$d/initdb" ] || continue
    v=$("$d/initdb" --version | awk '{print $3}')
    [[ "$v" =~ ^[0-9]+(\.[0-9]+)*$ ]] || continue
    if [ -z "$best_v" ] || [ "$(printf '%s\n' "$best_v" "$v" | sort -V | tail -1)" = "$v" ]; then
        best=$d
        best_v=$v
    fi
done
[ -n "$best" ] && export PATH="$best:$PATH"

TABLES="users species_en species_tet changelog analytics media admin_sessions admin_session_audit"
TABLES_RLS_BEFORE_002="users species_en species_tet changelog analytics media admin_sessions"

fail() { echo "!! FAIL: $*"; exit 1; }
ok()   { echo "   ok: $*"; }
step() { echo; echo "=== $* ==="; }

cleanup() {
    if [ -d "$WORK/pgdata" ]; then
        pg_ctl -D "$WORK/pgdata" stop -m immediate >/dev/null 2>&1
    fi
    rm -rf "$WORK"
}
trap cleanup EXIT

for bin in psql initdb pg_ctl pg_dump createdb; do
    command -v "$bin" >/dev/null 2>&1 || fail "$bin not found on PATH"
done

pg()  { psql -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
pgq() { psql -h "$WORK" -U postgres -v ON_ERROR_STOP=1 -tAq "$@"; }
apply() { pg -d "$DB" -f "$1" >"$WORK/apply.log" 2>&1 || { tail -5 "$WORK/apply.log"; fail "applying $(basename "$1")"; }; }

fingerprint() {
    local skip="''" union
    [ $# -gt 0 ] && skip=$(printf "'%s'," "$@") && skip=${skip%,}
    union=$(pgq -d "$DB" -c "SELECT string_agg(format('SELECT %L || x::text r FROM public.%I x', relname, relname), ' UNION ALL ' ORDER BY relname)
        FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND relname NOT IN ($skip);")
    pgq -d "$DB" -c "SELECT md5(string_agg(r, '|' ORDER BY r)) FROM ($union) q;" 2>&1
}

same_rows_as() {
    local now; now=$(fingerprint "${@:2}")
    [[ "$1" =~ ^[0-9a-f]{32}$ ]] || fail "could not fingerprint the rows before the migration: $1"
    [[ "$now" =~ ^[0-9a-f]{32}$ ]] || fail "could not fingerprint the rows after the rollback: $now"
    [[ "$now" == "$1" ]]
}

target_columns() {
    pgq -d "$DB" -c "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND column_name IN ('definition','storage_version');"
}

rls_on() {
    pgq -d "$DB" -c "SELECT relrowsecurity FROM pg_class WHERE oid = 'public.$1'::regclass;"
}

client_access() {
    pgq -d "$DB" -c "SELECT count(*) FROM pg_class c, unnest(ARRAY['anon','authenticated']) r
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND (has_table_privilege(r, c.oid, '$TABLE_PRIVILEGES')
             OR has_any_column_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'));"
}

client_full_access() {
    pgq -d "$DB" -c "SELECT count(*) FROM pg_class c, unnest(ARRAY['anon','authenticated']) r
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND (SELECT bool_and(has_table_privilege(r, c.oid, p))
             FROM unnest(string_to_array('$TABLE_PRIVILEGES', ',')) p);"
}

client_full_sequence_access() {
    pgq -d "$DB" -c "SELECT count(*) FROM pg_class c, unnest(ARRAY['anon','authenticated']) r
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
        AND has_sequence_privilege(r, c.oid, 'USAGE') AND has_sequence_privilege(r, c.oid, 'SELECT')
        AND has_sequence_privilege(r, c.oid, 'UPDATE');"
}

tables_without_rls() {
    pgq -d "$DB" -c "SELECT count(*) FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relrowsecurity;"
}

client_sequence_and_function_access() {
    pgq -d "$DB" -c "SELECT
        (SELECT count(*) FROM pg_class c, unnest(ARRAY['anon','authenticated']) r
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S'
         AND has_sequence_privilege(r, c.oid, 'USAGE,SELECT,UPDATE'))
      + (SELECT count(*) FROM pg_proc f, unnest(ARRAY['anon','authenticated']) r
         WHERE f.pronamespace = 'public'::regnamespace
         AND has_function_privilege(r, f.oid, 'EXECUTE'));"
}

client_default_grants() {
    pgq -d "$DB" -c "SELECT count(DISTINCT (d.defaclobjtype, a.grantee)) FROM pg_default_acl d, aclexplode(d.defaclacl) a
        WHERE d.defaclnamespace = 'public'::regnamespace
        AND pg_get_userbyid(d.defaclrole) = 'postgres'
        AND pg_get_userbyid(a.grantee) IN ('anon','authenticated');"
}

as_role() {
    pgq -d "$DB" -v VERBOSITY=verbose -c "BEGIN" -c "SET LOCAL lc_messages TO 'C'" -c "SET LOCAL ROLE $1" -c "$2" -c "ROLLBACK" 2>&1
}

denied() {
    local out; out=$(as_role "$1" "$2")
    [[ "$out" == *"42501: permission denied for table"* ]]
}

supabase_like() {
    pg -d "$1" <<'SQL' || fail "role setup in $1"
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
SQL
}

load_snapshot() {
    createdb -h "$WORK" -U postgres "$1" || fail "createdb $1"
    supabase_like "$1"
    pg -d "$1" -f "$SNAPSHOT" >"$WORK/$1.log" 2>&1 || { tail -20 "$WORK/$1.log"; fail "TableSchema.sql does not load"; }
}

schema_dump() {
    pg_dump -h "$WORK" -U postgres --schema-only "$1" >"$WORK/$1.dump" || fail "pg_dump $1"
    grep -q "CREATE TABLE public.species_en" "$WORK/$1.dump" || fail "pg_dump $1 has no species_en table"
    grep -v -E '^\\(restrict|unrestrict) ' "$WORK/$1.dump" >"$WORK/$1.schema"
}

check_001() {
    local before; before=$(fingerprint)
    step "001 - apply"
    apply "$MIG/001_add_definition_and_storage_version.sql"
    [ "$(target_columns)" = "3" ] || fail "expected 3 target columns after 001"
    ok "all 3 columns created"

    [ "$(pgq -d "$DB" -c "SELECT count(*) FROM media WHERE storage_version IS DISTINCT FROM 1;")" = "0" ] \
        || fail "media rows did not backfill to storage_version = 1"
    [ "$(pgq -d "$DB" -c "SELECT count(*) FROM species_en WHERE definition IS NOT NULL;")" = "0" ] \
        || fail "definition is not NULL on existing rows"
    ok "existing rows backfilled: storage_version = 1, definition NULL"

    apply "$MIG/001_add_definition_and_storage_version.sql"
    [ "$(target_columns)" = "3" ] || fail "re-apply changed the column count"
    ok "re-apply is a no-op"

    pg -d "$DB" -c "UPDATE species_en SET definition = 'A large deciduous timber tree.' WHERE species_id = 1;" \
        || fail "write to definition"
    [ "$(pgq -d "$DB" -c "SELECT definition FROM species_en WHERE species_id = 1;")" = "A large deciduous timber tree." ] \
        || fail "definition did not keep the written value"
    pg -d "$DB" -c "UPDATE media SET storage_version = storage_version + 1 WHERE media_id = 1;" \
        || fail "increment storage_version"
    [ "$(pgq -d "$DB" -c "SELECT storage_version FROM media WHERE media_id = 1;")" = "2" ] \
        || fail "storage_version did not increment to 2"
    ok "definition is writable and storage_version increments"

    local out; out=$(pg -d "$DB" -v VERBOSITY=verbose -c "INSERT INTO media (species_id, species_name, media_type, download_link, storage_version) VALUES (2, 'x', 'image', 'https://e.org/b.jpg', NULL);" 2>&1)
    [[ "$out" == *23502* && "$out" == *storage_version* ]] || fail "storage_version accepted NULL or failed for another reason: $out"
    ok "storage_version rejects NULL"

    step "001 - rollback"
    apply "$MIG/001_add_definition_and_storage_version.rollback.sql"
    [ "$(target_columns)" = "0" ] || fail "rollback left target columns"
    apply "$MIG/001_add_definition_and_storage_version.rollback.sql"
    same_rows_as "$before" || fail "rows differ from the state before 001"
    ok "rollback removes the columns, is a no-op on re-run and restores every row exactly"

    apply "$MIG/001_add_definition_and_storage_version.sql"
    ok "re-applied for the next migration"
}

check_002() {
    local before; before=$(fingerprint)
    step "002 - apply"
    apply "$MIG/002_enable_rls_and_revoke_client_roles.sql"
    for t in $TABLES; do
        [ "$(rls_on "$t")" = "t" ] || fail "RLS is off on $t"
    done
    ok "RLS on for all 8 tables"
    [ "$(client_access)" = "0" ] || fail "anon or authenticated keeps table privileges"
    ok "anon and authenticated have no table privileges"
    [ "$(client_default_grants)" = "0" ] || fail "postgres default privileges still grant to anon or authenticated"
    ok "new tables from postgres grant nothing to anon or authenticated"

    denied anon "SELECT password_hash FROM users" || fail "anon can read users"
    denied authenticated "SELECT access_token FROM admin_sessions" || fail "authenticated can read admin_sessions"
    denied anon "INSERT INTO changelog (version, entity_type, operation) VALUES (1, 'species', 'CREATE')" \
        || fail "anon can insert into changelog"
    ok "anon and authenticated get permission denied"

    [ "$(pgq -d "$DB" -c "BEGIN" -c "GRANT SELECT ON users TO anon" -c "SET LOCAL ROLE anon" -c "SELECT count(*) FROM users" -c "ROLLBACK")" = "0" ] \
        || fail "RLS alone does not hide users rows from anon"
    ok "RLS alone hides every row from anon, even with a grant"

    local svc; svc=$(as_role service_role "SELECT count(*) FROM users")
    [ "$svc" = "$(pgq -d "$DB" -c "SELECT count(*) FROM users;")" ] || fail "service_role sees $svc users"
    local out; out=$(as_role service_role "INSERT INTO changelog (version, entity_type, operation) VALUES (1, 'species', 'CREATE')")
    [[ "$out" == *ERROR* ]] && fail "service_role cannot insert: $out"
    ok "service_role reads every row and can write"

    apply "$MIG/002_enable_rls_and_revoke_client_roles.sql"
    [ "$(client_access)" = "0" ] || fail "re-apply changed privileges"
    ok "re-apply is a no-op"

    step "002 - rollback"
    pg -d "$DB" -c "CREATE TABLE public.after_002 (id int);" || fail "create a table after 002"
    apply "$MIG/002_enable_rls_and_revoke_client_roles.rollback.sql"
    apply "$MIG/002_enable_rls_and_revoke_client_roles.rollback.sql"
    [ "$(pgq -d "$DB" -c "SELECT bool_or(has_table_privilege(r, 'public.after_002', '$TABLE_PRIVILEGES') OR has_any_column_privilege(r, 'public.after_002', 'SELECT,INSERT,UPDATE,REFERENCES')) FROM unnest(ARRAY['anon','authenticated']) r;")" = "f" ] \
        || fail "the rollback opened a table created after 002"
    pg -d "$DB" -c "DROP TABLE public.after_002;" || fail "drop the table created after 002"
    ok "a table created after 002 stays closed after the rollback"
    assert_before_002
    same_rows_as "$before" || fail "rows differ from the state before 002"
    ok "rollback restores the old access, is a no-op on re-run and restores every row exactly"

    apply "$MIG/002_enable_rls_and_revoke_client_roles.sql"
    ok "re-applied"
}

tetum_fk() {
    pgq -d "$DB" -c "SELECT count(*) FROM pg_constraint WHERE conname = 'species_tet_species_id_fkey' AND conrelid = 'public.species_tet'::regclass;"
}

changelog_rows() {
    pgq -d "$DB" -c "SELECT count(*) FROM changelog;"
}

check_003() {
    [ "$(tetum_fk)" = "0" ] || fail "species_tet_species_id_fkey exists before 003"
    [ -z "$(pgq -d "$DB" -c "SELECT to_regclass('public.species_tet_s07_backup');")" ] || fail "backup table exists before 003"
    pg -d "$DB" -c "INSERT INTO species_tet (species_id, scientific_name, common_name, habitat, leaf_type, fruit_type)
        VALUES (23, 'Tectona grandis', 'Ai-teak', 'rai-kraik foun', 'simples', 'drupa'),
               (24, 'Casuarina equisetifolia', 'Ai-kamii', 'tasi-ibun foun', 'agulla', 'samara');" \
        || fail "seed orphan Tetum rows"
    local before; before=$(fingerprint changelog)
    local log; log=$(changelog_rows)

    step "003 - guard"
    pg -d "$DB" -c "INSERT INTO species_tet (species_id, scientific_name, common_name, leaf_type, fruit_type)
        VALUES (25, 'No partner', 'x', 'x', 'x');" || fail "seed an orphan with no partner"
    local out; out=$(pg -d "$DB" -f "$MIG/003_merge_orphan_tetum_rows.sql" 2>&1)
    [[ "$out" == *"do not each match exactly one partner"* ]] || fail "003 accepted an orphan with no partner: $out"
    pg -d "$DB" -c "DELETE FROM species_tet WHERE species_id = 25;" || fail "remove the unmatched orphan"
    same_rows_as "$before" changelog || fail "a refused 003 changed rows"
    [ "$(tetum_fk)" = "0" ] || fail "a refused 003 added the foreign key"
    ok "003 refuses an orphan with no partner and changes nothing"

    step "003 - apply"
    apply "$MIG/003_merge_orphan_tetum_rows.sql"
    [ "$(pgq -d "$DB" -c "SELECT habitat || '/' || fruit_type FROM species_tet WHERE species_id = 1;")" = "rai-kraik foun/drupa" ] \
        || fail "species_tet 1 did not take the orphan text"
    [ "$(pgq -d "$DB" -c "SELECT habitat FROM species_tet WHERE species_id = 2;")" = "tasi-ibun foun" ] \
        || fail "species_tet 2 did not take the orphan text"
    [ "$(pgq -d "$DB" -c "SELECT count(*) FROM species_tet WHERE species_id IN (23, 24);")" = "0" ] || fail "orphans remain"
    [ "$(pgq -d "$DB" -c "SELECT count(*) FROM species_tet_s07_backup;")" = "4" ] || fail "backup does not hold the 4 old rows"
    [ "$(pgq -d "$DB" -c "SELECT string_agg(operation || ' ' || entity_id, ',' ORDER BY version) FROM changelog WHERE change_id > (SELECT max(change_id) - 4 FROM changelog);")" = "UPDATE 1,UPDATE 2,DELETE 23,DELETE 24" ] \
        || fail "003 did not log UPDATE for the partners and DELETE for the orphans"
    ok "partners take the orphan text, orphans are gone, backup and changelog hold the change"

    [ "$(tetum_fk)" = "1" ] || fail "foreign key missing"
    out=$(pg -d "$DB" -v VERBOSITY=sqlstate -c "INSERT INTO species_tet (species_id, scientific_name, common_name, leaf_type, fruit_type) VALUES (99, 'x', 'x', 'x', 'x');" 2>&1)
    [[ "$out" == *23503* ]] || fail "species_tet accepted a row with no species_en row: $out"
    [ "$(pgq -d "$DB" -c "BEGIN" -c "DELETE FROM media WHERE species_id = 2" -c "DELETE FROM species_en WHERE species_id = 2" \
        -c "SELECT count(*) FROM species_tet WHERE species_id = 2" -c "ROLLBACK")" = "0" ] || fail "a species_en delete did not cascade"
    ok "species_tet needs a species_en row, and a species_en delete cascades"

    pg -d "$DB" -c "UPDATE species_tet SET common_name = 'edited after 003' WHERE species_id = 1;" || fail "edit a partner"
    out=$(pg -d "$DB" -f "$MIG/003_merge_orphan_tetum_rows.rollback.sql" 2>&1)
    [[ "$out" == *"changed or went away after 003"* ]] || fail "the rollback accepted an edited partner: $out"
    pg -d "$DB" -c "UPDATE species_tet SET common_name = 'Ai-teak' WHERE species_id = 1;" || fail "undo the partner edit"
    pg -d "$DB" -c "DELETE FROM species_tet WHERE species_id = 2;" || fail "delete a partner"
    out=$(pg -d "$DB" -f "$MIG/003_merge_orphan_tetum_rows.rollback.sql" 2>&1)
    [[ "$out" == *"changed or went away after 003"* ]] || fail "the rollback accepted a deleted partner: $out"
    pg -d "$DB" -c "INSERT INTO species_tet (species_id, scientific_name, common_name, etymology, habitat,
            identification_character, leaf_type, fruit_type, phenology, seed_germination, pest, definition)
        SELECT 2, scientific_name, common_name, etymology, habitat, identification_character, leaf_type,
            fruit_type, phenology, seed_germination, pest, definition
        FROM species_tet_s07_backup WHERE merged_into = 2;" || fail "restore the deleted partner"
    pg -d "$DB" -c "INSERT INTO species_en (species_id, scientific_name, common_name, leaf_type, fruit_type) VALUES (23, 'x', 'x', 'x', 'x');" \
        || fail "reuse an orphan id in species_en"
    out=$(pg -d "$DB" -f "$MIG/003_merge_orphan_tetum_rows.rollback.sql" 2>&1)
    [[ "$out" == *"are in use again"* ]] || fail "the rollback accepted a reused orphan id: $out"
    pg -d "$DB" -c "DELETE FROM species_en WHERE species_id = 23;" || fail "free the orphan id"
    [ "$(tetum_fk)" = "1" ] || fail "a refused rollback dropped the foreign key"
    ok "the rollback refuses an edited or deleted partner and a reused orphan id, and changes nothing"

    local applied_log; applied_log=$(changelog_rows)
    apply "$MIG/003_merge_orphan_tetum_rows.sql"
    [ "$(changelog_rows)" = "$applied_log" ] || fail "re-applying 003 wrote changelog rows"
    [ "$(pgq -d "$DB" -c "SELECT count(*) FROM species_tet_s07_backup;")" = "4" ] || fail "re-applying 003 changed the backup"
    ok "re-apply is a no-op"

    step "003 - rollback"
    apply "$MIG/003_merge_orphan_tetum_rows.rollback.sql"
    same_rows_as "$before" changelog || fail "rows differ from the state before 003"
    [ "$(pgq -d "$DB" -c "SELECT string_agg(operation || ' ' || entity_id, ',' ORDER BY version) FROM changelog WHERE change_id > (SELECT max(change_id) - 4 FROM changelog);")" = "UPDATE 1,UPDATE 2,CREATE 23,CREATE 24" ] \
        || fail "the rollback did not log UPDATE for the partners and CREATE for the orphans"
    [ "$(tetum_fk)" = "0" ] || fail "the rollback kept the foreign key"
    [ -z "$(pgq -d "$DB" -c "SELECT to_regclass('public.species_tet_s07_backup');")" ] || fail "the rollback kept the backup table"
    local rolled_log; rolled_log=$(changelog_rows)
    apply "$MIG/003_merge_orphan_tetum_rows.rollback.sql"
    [ "$(changelog_rows)" = "$rolled_log" ] || fail "re-running the rollback wrote changelog rows"
    [ "$((rolled_log - log))" = "8" ] || fail "apply and rollback wrote $((rolled_log - log)) changelog rows, expected 8"
    ok "rollback restores every row exactly, logs the change and is a no-op on re-run"

    apply "$MIG/003_merge_orphan_tetum_rows.sql"
    ok "re-applied"
}

sync_triggers() {
    pgq -d "$DB" -c "SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE '%\_sync\_%';"
}

# The changelog rows that the SQL in $1 writes, by record and then in version order. The SQL is rolled back,
# so no data changes. $1 must not contain a SELECT.
logged() {
    pgq -d "$DB" -c "BEGIN" \
        -c "CREATE TEMP TABLE mark ON COMMIT DROP AS SELECT coalesce(max(change_id), 0) AS id FROM changelog" \
        -c "$1" \
        -c "SELECT coalesce(string_agg(r, ', ' ORDER BY entity_type, entity_id, version), 'none') FROM (
                SELECT version, entity_type, entity_id, entity_type || ' ' || operation || ' ' || coalesce(entity_id::text, '-') AS r
                FROM changelog WHERE change_id > (SELECT id FROM mark)) q" \
        -c "ROLLBACK"
}

expect_logged() {
    local got; got=$(logged "$2")
    [ "$got" = "$1" ] || fail "$3: expected '$1', got '$got'"
}

check_004() {
    [ "$(sync_triggers)" = "0" ] || fail "sync triggers exist before 004"
    local before; before=$(fingerprint)

    step "004 - apply"
    apply "$MIG/004_changelog_triggers.sql"
    [ "$(sync_triggers)" = "6" ] || fail "expected 6 sync triggers after 004"
    same_rows_as "$before" || fail "applying 004 changed rows"
    ok "6 triggers created and no row changed"

    expect_logged "species CREATE 30, species UPDATE 30" \
        "INSERT INTO species_en (species_id, scientific_name, common_name, leaf_type, fruit_type) VALUES (30, 'a', 'b', 'c', 'd');
         INSERT INTO species_tet (species_id, scientific_name, common_name, leaf_type, fruit_type) VALUES (30, 'a', 'b', 'c', 'd')" \
        "a new species"
    expect_logged "species UPDATE 1" "UPDATE species_en SET habitat = 'edited' WHERE species_id = 1" "an English edit"
    expect_logged "species UPDATE 1" "UPDATE species_tet SET habitat = 'edited' WHERE species_id = 1" "a Tetum edit"
    expect_logged "none" "UPDATE species_en SET habitat = habitat; UPDATE species_tet SET habitat = habitat; UPDATE media SET alt_text = alt_text" \
        "an update that changes nothing"
    expect_logged "species UPDATE 2" "DELETE FROM species_tet WHERE species_id = 2" "removing a translation"
    expect_logged "media CREATE 900, media UPDATE 900, media DELETE 900" \
        "INSERT INTO media (media_id, species_id, species_name, media_type, download_link) VALUES (900, 2, 'x', 'image', 'https://example.org/c.jpg');
         UPDATE media SET alt_text = 'edited' WHERE media_id = 900;
         DELETE FROM media WHERE media_id = 900" \
        "media writes"
    local media_of_1; media_of_1=$(pgq -d "$DB" -c "SELECT string_agg('media DELETE ' || media_id, ', ' ORDER BY media_id) FROM media WHERE species_id = 1;")
    [ -n "$media_of_1" ] || fail "species 1 has no media to cascade"
    expect_logged "$media_of_1, species DELETE 1" "DELETE FROM species_en WHERE species_id = 1" \
        "a species delete and its cascade"
    expect_logged "species DELETE 2, species UPDATE 2, species CREATE 40, species UPDATE 40" \
        "ALTER TABLE species_tet DROP CONSTRAINT species_tet_species_id_fkey;
         UPDATE species_en SET species_id = 40 WHERE species_id = 2;
         UPDATE species_tet SET species_id = 40 WHERE species_id = 2" \
        "a changed species id"
    expect_logged "media DELETE -" "TRUNCATE media" "TRUNCATE"
    ok "species, translation, media, cascade and TRUNCATE changes are logged, and no-op updates are not"

    local versions; versions=$(pgq -d "$DB" -c "BEGIN" \
        -c "CREATE TEMP TABLE top ON COMMIT DROP AS SELECT max(version) AS v FROM changelog" \
        -c "UPDATE species_en SET habitat = 'one' WHERE species_id = 1" \
        -c "UPDATE species_en SET habitat = 'two' WHERE species_id = 1" \
        -c "SELECT string_agg((version - (SELECT v FROM top))::text, ',' ORDER BY change_id) FROM changelog WHERE version > (SELECT v FROM top)" \
        -c "ROLLBACK")
    [ "$versions" = "1,2" ] || fail "versions did not each step up by 1: $versions"
    local first; first=$(pgq -d "$DB" -c "BEGIN" -c "DELETE FROM changelog" \
        -c "UPDATE species_en SET habitat = 'first ever' WHERE species_id = 1" \
        -c "SELECT string_agg(version::text, ',') FROM changelog" -c "ROLLBACK")
    [ "$first" = "2" ] || fail "the first change on an empty changelog got version $first, not 2"
    ok "each change takes the next version, and an empty changelog starts at 2"

    local as_service; as_service=$(pgq -d "$DB" -c "BEGIN" -c "SET LOCAL ROLE service_role" \
        -c "UPDATE species_en SET habitat = 'by the API' WHERE species_id = 1" \
        -c "SELECT entity_type || ' ' || operation || ' ' || entity_id FROM changelog ORDER BY change_id DESC LIMIT 1" \
        -c "ROLLBACK" 2>&1)
    [ "$as_service" = "species UPDATE 1" ] || fail "a service_role edit was not logged: $as_service"
    ok "a service_role edit is logged"
    same_rows_as "$before" || fail "the checks left rows behind"

    apply "$MIG/004_changelog_triggers.sql"
    [ "$(sync_triggers)" = "6" ] || fail "re-applying 004 changed the trigger count"
    expect_logged "species UPDATE 1" "UPDATE species_en SET habitat = 'edited' WHERE species_id = 1" "an edit after re-apply"
    ok "re-apply is a no-op"

    step "004 - rollback"
    apply "$MIG/004_changelog_triggers.rollback.sql"
    apply "$MIG/004_changelog_triggers.rollback.sql"
    [ "$(sync_triggers)" = "0" ] || fail "the rollback kept a sync trigger"
    [ -z "$(pgq -d "$DB" -c "SELECT to_regprocedure('public.record_sync_change()');")" ] || fail "the rollback kept the function"
    expect_logged "none" "UPDATE species_en SET habitat = 'edited' WHERE species_id = 1" "an edit after the rollback"
    same_rows_as "$before" || fail "rows differ from the state before 004"
    ok "rollback removes the triggers, is a no-op on re-run and restores every row exactly"

    apply "$MIG/004_changelog_triggers.sql"
    ok "re-applied"

    step "004 - two writers at once"
    # These two writes are committed, because the check needs two real sessions.
    pg -d "$DB" -c "BEGIN" -c "UPDATE species_en SET habitat = 'first writer' WHERE species_id = 1" \
        -c "SELECT pg_sleep(3)" -c "COMMIT" >"$WORK/writer.log" 2>&1 &
    local writer=$! tries=0
    until [ "$(pgq -d "$DB" -c "SELECT count(*) FROM pg_locks WHERE relation = 'public.changelog'::regclass AND mode = 'ExclusiveLock' AND granted;")" = "1" ]; do
        tries=$((tries + 1))
        [ "$tries" -le 100 ] || { cat "$WORK/writer.log"; kill "$writer"; fail "the first writer never took the changelog lock"; }
        sleep 0.1
    done
    pg -d "$DB" -c "UPDATE species_en SET habitat = 'second writer' WHERE species_id = 2" \
        || fail "the second writer failed"
    wait "$writer" || { cat "$WORK/writer.log"; fail "the first writer failed"; }
    local order; order=$(pgq -d "$DB" -c "SELECT string_agg(entity_id || ':' || (version - low)::text, ',' ORDER BY version)
        FROM (SELECT entity_id, version, min(version) OVER () AS low
              FROM (SELECT entity_id, version FROM changelog ORDER BY change_id DESC LIMIT 2) last_two) q;")
    [ "$order" = "1:0,2:1" ] || fail "concurrent writers did not take versions in commit order: $order"
    ok "the second writer waits, then takes the next version"
}

HASH_A=$(printf 'a%.0s' $(seq 64))
LABELS_2='[{"class_index": 0, "species_id": 1, "scientific_name": "Tectona grandis"},
           {"class_index": 1, "species_id": 2, "scientific_name": "Casuarina equisetifolia"}]'

# An INSERT into model_releases. $1 is the release_id, then optional overrides for
# version, sha256, file_url, num_classes and labels.
release_insert() {
    local id=$1 version=${2:-test-$1} sha=${3:-$HASH_A}
    local url=${4:-https://example.supabase.co/storage/v1/object/public/models/$sha.tflite}
    local classes=${5:-2} labels=${6:-$LABELS_2}
    echo "INSERT INTO model_releases (release_id, version, file_url, sha256, size_bytes, num_classes, labels)
          VALUES ($id, '$version', '$url', '$sha', 9534972, $classes, '$labels')"
}

# Whether the SQL in $1 fails on the CHECK constraint named $2. The SQL is rolled back.
refused_by() {
    local out; out=$(pgq -d "$DB" -c "BEGIN" -c "SET LOCAL lc_messages TO 'C'" -c "$1" -c "ROLLBACK" 2>&1)
    [[ "$out" == *"violates check constraint \"$2\""* ]]
}

check_005() {
    [ -z "$(pgq -d "$DB" -c "SELECT to_regclass('public.model_releases');")" ] || fail "model_releases exists before 005"
    [ "$(sync_triggers)" = "6" ] || fail "expected the 6 sync triggers of 004 before 005"
    local before; before=$(fingerprint)

    step "005 - apply"
    apply "$MIG/005_model_releases.sql"
    [ "$(sync_triggers)" = "8" ] || fail "expected 8 sync triggers after 005"
    [ "$(rls_on model_releases)" = "t" ] || fail "RLS is off for model_releases"
    same_rows_as "$before" || fail "applying 005 changed rows"
    ok "table, 2 triggers and RLS created, and no row changed"

    expect_logged "model CREATE 500, model UPDATE 500, model DELETE 500" \
        "$(release_insert 500);
         UPDATE model_releases SET active = false WHERE release_id = 500;
         DELETE FROM model_releases WHERE release_id = 500" \
        "a release added, retired and removed"
    expect_logged "model DELETE -" "TRUNCATE model_releases" "TRUNCATE"
    ok "every release change is logged as a model change"

    refused_by "$(release_insert 501 v501 "$HASH_A" "" 3)" model_releases_labels_check \
        || fail "3 classes with 2 labels was accepted"
    refused_by "$(release_insert 501 v501 "$HASH_A" "" 1)" model_releases_labels_check \
        || fail "1 class with 2 labels was accepted"
    refused_by "$(release_insert 501 v501 "$HASH_A" "" 2 '[{"class_index": 1, "species_id": 1, "scientific_name": "a"}, {"class_index": 0, "species_id": 2, "scientific_name": "b"}]')" \
        model_releases_labels_check || fail "labels out of output order were accepted"
    refused_by "$(release_insert 501 v501 "$HASH_A" "" 1 '[{"class_index": 0, "scientific_name": "a"}]')" \
        model_releases_labels_check || fail "a label with no species_id was accepted"
    refused_by "$(release_insert 501 v501 "$HASH_A" "" 1 '{"class_index": 0}')" \
        model_releases_labels_check || fail "labels that are not an array were accepted"
    refused_by "$(release_insert 501 v501 "$HASH_A" "" 0 '[]')" \
        model_releases_labels_check || fail "a model with no classes was accepted"
    refused_by "$(release_insert 501 v501 ABC)" model_releases_sha256_check \
        || fail "a bad sha256 was accepted"
    refused_by "$(release_insert 501 v501 "$HASH_A" "https://example.org/models/model.tflite")" \
        model_releases_file_url_check || fail "a file not named by its hash was accepted"
    refused_by "$(release_insert 501 "bad version")" model_releases_version_check \
        || fail "a version with a space was accepted"
    local twice; twice=$(pgq -d "$DB" -c "BEGIN" -c "SET LOCAL lc_messages TO 'C'" \
        -c "$(release_insert 501 same)" -c "$(release_insert 502 same)" -c "ROLLBACK" 2>&1)
    [[ "$twice" == *"model_releases_version_key"* ]] || fail "a repeated version was accepted: $twice"
    ok "a wrong label count or order, a bad hash or file name, and a repeated version are refused"

    denied anon "SELECT * FROM model_releases" || fail "anon can read model_releases"
    denied authenticated "SELECT * FROM model_releases" || fail "authenticated can read model_releases"
    ok "client roles cannot read releases"
    same_rows_as "$before" || fail "the checks left rows behind"

    apply "$MIG/005_model_releases.sql"
    [ "$(sync_triggers)" = "8" ] || fail "re-applying 005 changed the trigger count"
    ok "re-apply is a no-op"

    step "005 - rollback"
    apply "$MIG/005_model_releases.rollback.sql"
    apply "$MIG/005_model_releases.rollback.sql"
    [ -z "$(pgq -d "$DB" -c "SELECT to_regclass('public.model_releases');")" ] || fail "the rollback kept model_releases"
    [ -z "$(pgq -d "$DB" -c "SELECT to_regprocedure('public.model_labels_valid(jsonb, integer)');")" ] \
        || fail "the rollback kept model_labels_valid"
    [ "$(sync_triggers)" = "6" ] || fail "the rollback touched the 004 triggers"
    same_rows_as "$before" || fail "rows differ from the state before 005"
    ok "rollback removes the table and function, keeps the 004 triggers and is a no-op on re-run"

    apply "$MIG/005_model_releases.sql"
    ok "re-applied"
}

assert_before_002() {
    for t in $TABLES_RLS_BEFORE_002; do
        [ "$(rls_on "$t")" = "f" ] || fail "RLS is on for $t before 002"
    done
    [ "$(rls_on admin_session_audit)" = "t" ] || fail "admin_session_audit lost RLS"
    local tables; tables=$(wc -w <<< "$TABLES")
    [ "$(client_full_access)" = "$((2 * tables))" ] || fail "anon and authenticated lack full table privileges before 002"
    local sequences; sequences=$(pgq -d "$DB" -c "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'S';")
    [ "$sequences" -gt 0 ] || fail "no public sequences to check before 002"
    [ "$(client_full_sequence_access)" = "$((2 * sequences))" ] || fail "anon and authenticated lack full sequence privileges before 002"
    [ "$(client_default_grants)" = "6" ] || fail "postgres default privileges do not grant tables, sequences and functions to both client roles before 002"
    ok "before 002: RLS only on admin_session_audit, client roles hold every grant"
}

step "STEP 0 - throwaway PostgreSQL $(pg_ctl --version | awk '{print $3}') on a private socket"
initdb -D "$WORK/pgdata" -U postgres --auth=trust >/dev/null 2>&1 || fail "initdb"
pg_ctl -D "$WORK/pgdata" \
    -o "-c listen_addresses='' -c unix_socket_directories=$WORK" \
    -l "$WORK/pg.log" start >/dev/null 2>&1 || { tail -20 "$WORK/pg.log"; fail "could not start postgres"; }
for _ in $(seq 20); do pgq -d postgres -c "SELECT 1" >/dev/null 2>&1 && break; sleep 0.5; done
pgq -d postgres -c "SELECT 1" >/dev/null 2>&1 || fail "cannot connect"
TABLE_PRIVILEGES=SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER
[ "$(pgq -d postgres -c "SHOW server_version_num")" -ge 170000 ] && TABLE_PRIVILEGES=$TABLE_PRIVILEGES,MAINTAIN
pg -d postgres -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;" \
    || fail "create Supabase roles"
ok "cluster up with anon, authenticated and service_role"

step "STEP 1 - load TableSchema.sql"
load_snapshot "$DB"
ok "$(pgq -d "$DB" -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';") tables"

step "STEP 2 - roll back every migration to reach the pre-migration baseline"
ROLLBACKS=("$MIG"/[0-9][0-9][0-9]_*.rollback.sql)
for ((i = ${#ROLLBACKS[@]} - 1; i >= 0; i--)); do
    apply "${ROLLBACKS[i]}"
    ok "rolled back $(basename "${ROLLBACKS[i]}")"
done
[ "$(target_columns)" = "0" ] || fail "001 columns present at the baseline"
assert_before_002
ok "baseline has no 001 columns"

step "STEP 3 - seed representative rows"
pg -d "$DB" >"$WORK/rows.log" 2>&1 <<'SQL' || { tail -20 "$WORK/rows.log"; fail "seeding rows"; }
INSERT INTO public.species_en (species_id, scientific_name, common_name, habitat, leaf_type, fruit_type)
VALUES (1,'Tectona grandis','Ai-teak','lowland','simple','drupe'),
       (2,'Casuarina equisetifolia','Ai-kamii','coastal','needle','samara');
INSERT INTO public.species_tet (species_id, scientific_name, common_name, habitat, leaf_type, fruit_type)
VALUES (1,'Tectona grandis','Ai-teak','rai-kraik','simples','drupe'),
       (2,'Casuarina equisetifolia','Ai-kamii','tasi-ibun','agulla','samara');
INSERT INTO public.media (species_id, species_name, media_type, download_link)
VALUES (1,'Tectona grandis','video','https://example.org/a.mp4'),
       (1,'Tectona grandis','image','https://example.org/a.jpg');
INSERT INTO public.users (name, password_hash, role) VALUES ('admin', 'x', 'admin');
INSERT INTO public.admin_sessions (user_id, access_token, expires_at)
VALUES (1, 'token', now() + interval '1 hour');
INSERT INTO public.admin_session_audit (session_id, user_id, event_type) VALUES (1, 1, 'login');
INSERT INTO public.analytics (user_id, login_time, duration) VALUES (1, now(), 60);
INSERT INTO public.changelog (version, entity_id, entity_type, operation) VALUES (1, 1, 'species', 'CREATE');
SQL
EMPTY=$(pgq -d "$DB" -c "SELECT string_agg(relname, ', ') FROM pg_class c
    WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
    AND NOT (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', relname), false, true, '')))[1]::text::int > 0;")
[ -z "$EMPTY" ] || fail "seed left tables empty: $EMPTY"
ok "every public table has seed rows"

for f in "$MIG"/[0-9][0-9][0-9]_*.sql; do
    [[ "$f" == *.rollback.sql ]] && continue
    n=$(basename "$f" | cut -c1-3)
    declare -F "check_$n" >/dev/null || fail "no checks for migration $n in test_migration.sh"
    "check_$n"
done

step "STEP 4 - anon and authenticated have no access in schema public"
[ "$(client_access)" = "0" ] || fail "anon or authenticated holds a privilege on a public relation"
[ "$(client_sequence_and_function_access)" = "0" ] || fail "anon or authenticated can use a public sequence or function"
[ "$(tables_without_rls)" = "0" ] || fail "a public table has RLS off"
ok "every public table has RLS on, and nothing in public is open to anon or authenticated"

step "STEP 5 - TableSchema.sql matches the migration chain"
load_snapshot "$SNAPDB"
schema_dump "$SNAPDB"
schema_dump "$DB"
if ! diff "$WORK/$SNAPDB.schema" "$WORK/$DB.schema" >"$WORK/schema.diff"; then
    head -40 "$WORK/schema.diff"
    fail "TableSchema.sql and the migration chain build different schemas"
fi
ok "pg_dump --schema-only is identical"

echo
echo "ALL MIGRATION CHECKS PASSED"
