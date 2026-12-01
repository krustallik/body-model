#!/usr/bin/env bash
# Populated, isolated Prisma upgrade path used by deploy-rehearsal.sh.

rehearsal_migration_fail() { echo "Populated migration rehearsal blocked: $1" >&2; return 1; }

run_populated_migration_rehearsal() (
  set -Eeuo pipefail
  local release_sha="$1" base_sha="$2" run_id="$3" run_attempt="$4" evidence_root="$5" psql_version="$6"
  local evidence="$evidence_root/populated-migration.tsv" backup="" restore_container="" restore_password=""
  local lock_active=false migration_pid="" blocked_pid="" migration_status lock_ready=false
  local fingerprint_before fingerprint_after snapshot_before snapshot_after lock_count cancelled failed_attempts partial_ddl
  local rollback_attempts successful_attempts unresolved_attempts v7_valid backup_key restore_ready=false db_image
  readonly BASELINE_MODE=--isolated-populated-baseline
  readonly FAILURE_MIGRATION=20261128120000_scope_v7_source_invalidation_by_profile
  [[ "${BODYCAST_ISOLATED_REHEARSAL:-}" == 1 && "$release_sha" =~ ^[a-f0-9]{40}$ \
    && "$base_sha" =~ ^[a-f0-9]{40}$ && "$run_id" =~ ^[1-9][0-9]*$ \
    && "$run_attempt" =~ ^[1-9][0-9]*$ ]] || rehearsal_migration_fail "exact isolated rehearsal identity is unavailable"
  [[ -d "$evidence_root" && ! -L "$evidence_root" ]] || rehearsal_migration_fail "rehearsal evidence directory is unavailable"
  [[ "$psql_version" =~ ^psql\ \(PostgreSQL\)\ 17\.(1[1-9]|[2-9][0-9])|^psql\ \(PostgreSQL\)\ (18|[2-9][0-9])\. ]] \
    || rehearsal_migration_fail "PostgreSQL client is below the frozen schema baseline requirement"
  [[ -f "prisma/migrations/$FAILURE_MIGRATION/migration.sql" && ! -L "prisma/migrations/$FAILURE_MIGRATION/migration.sql" ]] \
    || rehearsal_migration_fail "the checked-in migration failure boundary is absent"

  cleanup_populated_migration() {
    local cleanup_status=0
    if [[ "$lock_active" == true ]]; then
      docker exec bodycast-db-prod sh -lc \
        'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '\''bodycast-rehearsal-migration-lock'\'' AND pid <> pg_backend_pid()"' >/dev/null \
        || cleanup_status=1
      lock_active=false
    fi
    if [[ -n "$migration_pid" ]]; then
      kill "$migration_pid" >/dev/null 2>&1 || true
      wait "$migration_pid" >/dev/null 2>&1 || true
    fi
    if [[ -n "$restore_container" ]]; then docker rm --force --volumes "$restore_container" >/dev/null 2>&1 || cleanup_status=1; fi
    if [[ -n "$backup" ]]; then rm -f -- "$backup" || cleanup_status=1; fi
    unset PRODUCTION_BACKUP_ENCRYPTION_KEY
    return "$cleanup_status"
  }
  trap cleanup_populated_migration EXIT

  db_query() {
    docker compose -f docker-compose.prod.yml exec -T db sh -lc \
      'PGPASSWORD="$POSTGRES_PASSWORD" psql --no-psqlrc --set=ON_ERROR_STOP=1 --quiet --tuples-only --no-align -U "$POSTGRES_USER" -d "$POSTGRES_DB" --command "$1"' sh "$1"
  }
  data_snapshot() {
    db_query 'SELECT jsonb_build_object(
      '\''profiles'\'', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p."id") FROM public."Profile" p),
      '\''raw'\'', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d."id") FROM public."DailyHealthData" d),
      '\''v7'\'', (SELECT jsonb_agg(to_jsonb(v) ORDER BY v."profileId", v."date") FROM public."PhysiologyV7DailyResult" v)
    )::text'
  }
  db_migrate() {
    docker compose -f docker-compose.prod.yml --profile tools run --rm --no-deps --entrypoint npx migrate "$@"
  }
  assert_base_app_healthy() {
    local attempt status
    for attempt in $(seq 1 60); do
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)"
      [[ "$status" == healthy ]] && return 0
      sleep 2
    done
    rehearsal_migration_fail "immediate-parent app is not healthy against the populated database"
  }

  docker compose -f docker-compose.prod.yml --profile tools run --rm --no-deps \
    --env "BODYCAST_EMPTY_INSTALL_RUN_ID=$run_id" --env "BODYCAST_EMPTY_INSTALL_RELEASE_SHA=$release_sha" \
    --env "BODYCAST_EMPTY_INSTALL_PSQL_VERSION=$psql_version" \
    --entrypoint node migrate /app/scripts/production-empty-install-bootstrap.mjs --production-empty-install-preflight
  docker compose -f docker-compose.prod.yml --profile tools run --rm --no-deps \
    --env BODYCAST_ISOLATED_REHEARSAL=1 \
    --env "BODYCAST_EMPTY_INSTALL_RUN_ID=$run_id" --env "BODYCAST_EMPTY_INSTALL_RELEASE_SHA=$release_sha" \
    --env "BODYCAST_EMPTY_INSTALL_PSQL_VERSION=$psql_version" \
    --entrypoint node migrate /app/scripts/production-empty-install-bootstrap.mjs "$BASELINE_MODE"
  docker compose -f docker-compose.prod.yml exec -T db psql --no-psqlrc --set=ON_ERROR_STOP=1 --single-transaction \
    -U bodycast -d bodycast < prisma/rehearsal-populated-migration-fixture.sql

  snapshot_before="$(data_snapshot)"
  fingerprint_before="$(printf '%s' "$snapshot_before" | sha256sum | awk '{print $1}')"
  [[ "$fingerprint_before" =~ ^[a-f0-9]{64}$ ]] || rehearsal_migration_fail "populated raw/provenance fingerprint is malformed"
  printf 'candidate_sha\t%s\nbase_sha\t%s\nbaseline_through\t20261122140000_session_load_assessment\nraw_provenance_before_sha256\t%s\n' \
    "$release_sha" "$base_sha" "$fingerprint_before" > "$evidence"

  backup="$evidence_root/populated-before-migration-$(date -u +%Y%m%dT%H%M%SZ).pgdump.enc"
  backup_key="$(openssl rand -base64 32 | tr -d '\n')"
  export PRODUCTION_BACKUP_ENCRYPTION_KEY="$backup_key"
  node scripts/backup-postgres.mjs --container bodycast-db-prod --database bodycast --user bodycast \
    --output "$backup" --confirm-production-backup read-only-production-snapshot >/dev/null
  restore_container="bodycast-phase1-${run_id}-${run_attempt}-restore"
  restore_password="$(openssl rand -hex 32)"
  db_image="$(docker inspect --format '{{.Image}}' bodycast-db-prod)"
  [[ "$db_image" =~ ^sha256:[a-f0-9]{64}$ ]] || rehearsal_migration_fail "isolated PostgreSQL image ID is malformed"
  docker run --detach --name "$restore_container" --restart=no \
    --label bodycast.environment=nonproduction --label bodycast.disposable=true \
    --network gymbeam-internal --env POSTGRES_DB=bodycast --env POSTGRES_USER=bodycast \
    --env "POSTGRES_PASSWORD=$restore_password" "$db_image" >/dev/null
  for attempt in $(seq 1 60); do
    [[ "$(docker exec "$restore_container" pg_isready -U bodycast -d bodycast 2>/dev/null || true)" == *"accepting connections"* ]] \
      && { restore_ready=true; break; }
    sleep 1
  done
  [[ "$restore_ready" == true ]] || rehearsal_migration_fail "isolated backup restore target did not become ready"
  node scripts/verify-postgres-restore.mjs --container "$restore_container" --user bodycast --backup "$backup" \
    --confirm-disposable-target nonproduction-disposable >/dev/null
  docker rm --force --volumes "$restore_container" >/dev/null
  restore_container=""
  rm -f -- "$backup"
  backup=""
  unset PRODUCTION_BACKUP_ENCRYPTION_KEY restore_password backup_key
  printf 'encrypted_backup_restore\tverified\n' >> "$evidence"

  BODYCAST_DEPLOY_SHA="$base_sha" docker compose -f docker-compose.prod.yml up -d --no-deps app
  assert_base_app_healthy
  docker exec --detach --env PGAPPNAME=bodycast-rehearsal-migration-lock bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "BEGIN; LOCK TABLE public.\"HealthSyncSnapshot\" IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(300)"' >/dev/null
  lock_active=true
  for attempt in $(seq 1 60); do
    lock_count="$(db_query 'SELECT count(*) FROM pg_locks WHERE relation = '\''public."HealthSyncSnapshot"'\''::regclass AND mode = '\''AccessExclusiveLock'\'' AND granted')"
    [[ "$lock_count" == 1 ]] && { lock_ready=true; break; }
    sleep 1
  done
  [[ "$lock_ready" == true ]] || rehearsal_migration_fail "the isolated migration lock fixture was not acquired"
  local failure_log="$evidence_root/populated-migration-failure.log"
  db_migrate prisma migrate deploy > "$failure_log" 2>&1 &
  migration_pid=$!
  for attempt in $(seq 1 120); do
    blocked_pid="$(db_query 'SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid = a.pid JOIN pg_class c ON c.oid = l.relation WHERE a.wait_event_type = '\''Lock'\'' AND a.state = '\''active'\'' AND l.locktype = '\''relation'\'' AND NOT l.granted AND c.relname = '\''HealthSyncSnapshot'\'' AND c.relnamespace = '\''public'\''::regnamespace AND a.query LIKE '\''CREATE OR REPLACE FUNCTION physiology_v7_daily_source_trigger(%'\'' LIMIT 1' || true)"
    [[ "$blocked_pid" =~ ^[0-9]+$ ]] && break
    if ! kill -0 "$migration_pid" 2>/dev/null; then break; fi
    sleep 0.25
  done
  [[ "$blocked_pid" =~ ^[0-9]+$ ]] || rehearsal_migration_fail "Prisma did not reach the checked-in trigger-lock boundary"
  cancelled="$(db_query "SELECT pg_cancel_backend($blocked_pid)")"
  [[ "$cancelled" == t ]] || rehearsal_migration_fail "the exact blocked Prisma backend was not cancelled"
  set +e
  wait "$migration_pid"
  migration_status=$?
  set -e
  migration_pid=""
  [[ "$migration_status" -ne 0 ]] || rehearsal_migration_fail "the controlled migration failure unexpectedly succeeded"
  docker exec bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '\''bodycast-rehearsal-migration-lock'\'' AND pid <> pg_backend_pid()"' >/dev/null
  lock_active=false
  failed_attempts="$(db_query "SELECT count(*) FROM public.\"_prisma_migrations\" WHERE migration_name = '$FAILURE_MIGRATION' AND finished_at IS NULL AND rolled_back_at IS NULL AND logs IS NOT NULL")"
  partial_ddl="$(db_query 'SELECT count(*) FROM pg_trigger WHERE tgname = '\''DailyHealthData_v7_invalidate_update'\'' AND pg_get_triggerdef(oid) ILIKE '\''%profileId%'\''')"
  [[ "$failed_attempts" == 1 && "$partial_ddl" == 0 ]] || rehearsal_migration_fail "failed ledger row is missing or migration DDL escaped PostgreSQL rollback"
  printf 'controlled_failure\t%s\tblocked_pid:%s\tpartial_ddl_absent_verified:true\n' "$FAILURE_MIGRATION" "$blocked_pid" >> "$evidence"
  printf 'failure_log_sha256\t%s\n' "$(sha256sum "$failure_log" | awk '{print $1}')" >> "$evidence"
  db_migrate prisma migrate resolve --rolled-back "$FAILURE_MIGRATION"
  db_migrate prisma migrate deploy
  docker compose -f docker-compose.prod.yml --profile tools run --rm --no-deps \
    --env "BODYCAST_RELEASE_SHA=$release_sha" --entrypoint node migrate \
    /app/scripts/production-empty-install-ledger.mjs --production-schema-postflight

  updated_profiles=""
  for profile in 2 1 3; do
    case "$profile" in
      1) source_date=2097-02-01; source_id=991003 ;;
      2) source_date=2098-02-03; source_id=991004 ;;
      3) source_date=2098-03-04; source_id=991005 ;;
    esac
    [[ "$(db_query "UPDATE public.\"DailyHealthData\" SET steps = steps WHERE \"profileId\" = $profile RETURNING id")" == "$source_id" ]] \
      || rehearsal_migration_fail "synthetic source row for profile $profile was not updated"
    [[ "$(db_query "SELECT \"staleFromDate\" = '$source_date' AND \"invalidationGeneration\" = 6 FROM public.\"PhysiologyV7Lifecycle\" WHERE \"profileId\" = $profile")" == t ]] \
      || rehearsal_migration_fail "V7 invalidation did not advance exactly once for profile $profile"
    for other_profile in 1 2 3; do
      [[ "$other_profile" == "$profile" ]] && continue
      case "$other_profile" in
        1) other_source_date=2097-02-01 ;;
        2) other_source_date=2098-02-03 ;;
        3) other_source_date=2098-03-04 ;;
      esac
      case " $updated_profiles " in
        *" $other_profile "*)
          [[ "$(db_query "SELECT \"staleFromDate\" = '$other_source_date' AND \"invalidationGeneration\" = 6 FROM public.\"PhysiologyV7Lifecycle\" WHERE \"profileId\" = $other_profile")" == t ]]  \
            || rehearsal_migration_fail "updating profile $profile overwrote profile $other_profile invalidation state"
          ;;
        *)
          [[ "$(db_query "SELECT \"staleFromDate\" = '$other_source_date' AND \"invalidationGeneration\" = 5 FROM public.\"PhysiologyV7Lifecycle\" WHERE \"profileId\" = $other_profile")" == t ]]  \
            || rehearsal_migration_fail "updating profile $profile invalidated untouched profile $other_profile"
          ;;
      esac
    done
    updated_profiles="$updated_profiles $profile"
  done
  snapshot_after="$(data_snapshot)"
  fingerprint_after="$(printf '%s' "$snapshot_after" | sha256sum | awk '{print $1}')"
  [[ "$fingerprint_after" == "$fingerprint_before" ]] || rehearsal_migration_fail "raw/profile/V7 provenance changed during migration"
  assert_base_app_healthy
  printf 'raw_provenance_after_sha256\t%s\nv7_profile_invalidation\tverified for profiles 1,2,3\nforward_recovery\tverified\nprevious_app_after_migration\thealthy\n' \
    "$fingerprint_after" >> "$evidence"
  echo "REHEARSAL_POPULATED_MIGRATION=verified fingerprint:$fingerprint_after"
)
