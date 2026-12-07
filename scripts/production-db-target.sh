#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
COMPOSE_FILE="${BODYCAST_PRODUCTION_COMPOSE_FILE:-$ROOT_DIR/docker-compose.prod.yml}"
[[ "$COMPOSE_FILE" == /* && -f "$COMPOSE_FILE" ]] || {
  echo "The production Compose file path is missing or invalid." >&2; exit 1;
}
readonly DB_NETWORK="bodycast-backend-prod"

effective_psql_url() {
  docker compose -f "$COMPOSE_FILE" --profile tools config --format json \
    | node "$ROOT_DIR/scripts/production-db-target-url.mjs" --compose-json
}

inspect_fixed_database_target() {
  local metadata
  metadata="$(docker inspect --format "{{.Id}}|{{.Name}}|{{with index .NetworkSettings.Networks \"$DB_NETWORK\"}}{{.IPAddress}}{{end}}" "$DB_CONTAINER")"
  [[ "$metadata" == *"|/$DB_CONTAINER|"* ]] || { echo "The fixed production PostgreSQL container identity is unavailable." >&2; return 1; }
  FIXED_DB_CONTAINER_ID="${metadata%%|*}"
  FIXED_DB_ADDRESS="${metadata##*|}"
  [[ "$FIXED_DB_CONTAINER_ID" =~ ^[a-f0-9]{64}$ && "$FIXED_DB_ADDRESS" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    echo "The fixed production PostgreSQL network endpoint is missing or malformed." >&2; return 1;
  }
}

assert_fixed_database_container_unchanged() {
  [[ "$(docker inspect --format '{{.Id}}' "$DB_CONTAINER")" == "$FIXED_DB_CONTAINER_ID" ]] || {
    echo "Production PostgreSQL container changed during the read-only preflight." >&2; return 1;
  }
}

verify_report_endpoint() {
  local report="$1"
  printf '%s\n' "$report" | node "$ROOT_DIR/scripts/production-db-endpoint-binding.mjs" --verify-stdin "$FIXED_DB_ADDRESS"
  assert_fixed_database_container_unchanged
}

run_readonly_db_report() (
  local target_url="$1"
  local topology_report="$2"
  local manifest_id="${3:-}"
  local sql
  if [[ -n "${BODYCAST_PREFLIGHT_SQL_FILE:-}" ]]; then
    [[ -f "$BODYCAST_PREFLIGHT_SQL_FILE" && ! -L "$BODYCAST_PREFLIGHT_SQL_FILE" ]] || {
      echo "The staged read-only production DB report query is unavailable or unsafe." >&2; return 1;
    }
    sql="$(cat -- "$BODYCAST_PREFLIGHT_SQL_FILE")"
  elif [[ -n "$manifest_id" ]]; then
    if [[ "${BODYCAST_ONLINE_INBODY_EXPANSION:-0}" == "1" ]]; then
      [[ "$manifest_id" == "training-session-context-v1" ]] || {
        echo "Online InBody lock scope is restricted to the reviewed training-session-context manifest." >&2; return 1;
      }
      sql="$(cd "$ROOT_DIR" && node scripts/production-db-preflight.mjs --manifest "$manifest_id" --online-inbody-expansion)"
    else
      sql="$(cd "$ROOT_DIR" && node scripts/production-db-preflight.mjs --manifest "$manifest_id")"
    fi
  else
    sql="$(cd "$ROOT_DIR" && node scripts/production-db-preflight.mjs)"
  fi
  [[ "$sql" == *"BEGIN READ ONLY;"* && "$sql" == *"SELECT json_build_object("* && "$sql" == *"COMMIT;"* ]] || {
    echo "Rendered production DB report query is missing its read-only transaction contract." >&2
    return 1
  }
  export BODYCAST_PSQL_DATABASE_URL="$target_url"
  printf '%s\n' "$sql" | docker exec -i --env BODYCAST_PSQL_DATABASE_URL \
    --env "BODYCAST_WRITER_TOPOLOGY_JSON=$topology_report" \
    --env 'PGAPPNAME=bodycast-production-preflight' \
    --env 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=5000' \
    "$DB_CONTAINER" sh -c 'exec psql "$BODYCAST_PSQL_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --set="BODYCAST_WRITER_TOPOLOGY_JSON=$BODYCAST_WRITER_TOPOLOGY_JSON" --file=-'
)

writer_topology_report() {
  if [[ "${BODYCAST_ONLINE_INBODY_EXPANSION:-0}" == "1" ]]; then
    [[ "${BODYCAST_DB_PREFLIGHT_MANIFEST:-}" == "training-session-context-v1" ]] || {
      echo "Online topology evidence is restricted to the exact InBody expansion manifest." >&2; return 1;
    }
    APP_HOST="${APP_HOST:-}" CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}" \
      bash "$ROOT_DIR/scripts/production-writer-drain.sh" --pre-maintenance-report
    return
  fi
  if [[ "${BODYCAST_PRESERVED_APP_ISOLATION:-0}" != "1" ]]; then
    APP_HOST="${APP_HOST:-}" CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}" \
      bash "$ROOT_DIR/scripts/production-writer-drain.sh" --report
    return
  fi
  local git_dir capture verified fields provenance_root="${BODYCAST_PRODUCTION_REPO_ROOT:-$ROOT_DIR}"
  git_dir="$(git -C "$provenance_root" rev-parse --absolute-git-dir)" || return 1
  capture="$git_dir/bodycast-production-pre-ddl-release"
  [[ -f "$capture" && ! -L "$capture" ]] || { echo "The exact captured prior-app provenance is unavailable." >&2; return 1; }
  verified="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" --verify-record < "$capture")" || {
    echo "The exact captured prior-app provenance could not be verified." >&2; return 1;
  }
  fields="$(BODYCAST_VERIFIED_CAPTURE="$verified" node --input-type=module -e '
    const record = JSON.parse(process.env.BODYCAST_VERIFIED_CAPTURE ?? "null");
    if (!record || record.previousHealth !== "healthy" || !/^[a-f0-9]{64}$/.test(record.previousContainerId ?? "")
      || !/^sha256:[a-f0-9]{64}$/.test(record.previousImageId ?? "")
      || !/^[a-f0-9]{40}$/.test(record.previousSha ?? "")) throw new Error("Captured prior-app identity is incomplete.");
    process.stdout.write([record.previousContainerId, record.previousImageId, record.previousSha, record.previousHealth].join("\n"));
  ')" || return 1
  mapfile -t fields <<< "$fields"
  [[ "${#fields[@]}" -eq 4 ]] || { echo "The verified prior-app identity fields are incomplete." >&2; return 1; }
  BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID="${fields[0]}" \
  BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID="${fields[1]}" \
  BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA="${fields[2]}" \
  BODYCAST_EXPECTED_ISOLATED_APP_HEALTH="${fields[3]}" \
  APP_HOST="${APP_HOST:-}" CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}" \
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --report-preserved-app-isolated
}

case "${1:-}" in
  --psql-url)
    effective_psql_url
    ;;
  --preflight)
    DB_CONTAINER="${2:-}"
    [[ "$DB_CONTAINER" == "bodycast-db-prod" ]] || { echo "Refusing preflight against an unreviewed PostgreSQL container." >&2; exit 1; }
    inspect_fixed_database_target
    # The logical fingerprint can be expensive on a large production history.
    # Capture it before the writer/topology observation so the timestamps in
    # the final report still satisfy the migration guard's freshness window.
    DATA_FINGERPRINT="$(bash "$ROOT_DIR/scripts/production-db-data-fingerprint.sh" --production-container "$DB_CONTAINER")"
    [[ "$DATA_FINGERPRINT" =~ ^[a-f0-9]{64}$ ]] || { echo "Production logical data fingerprint is malformed." >&2; exit 1; }
    assert_fixed_database_container_unchanged
    TARGET_URL="$(effective_psql_url)"
    TOPOLOGY_REPORT="$(writer_topology_report)"
    RAW_REPORT="$(run_readonly_db_report "$TARGET_URL" "$TOPOLOGY_REPORT" "${BODYCAST_DB_PREFLIGHT_MANIFEST:-}")"
    unset TARGET_URL
    verify_report_endpoint "$RAW_REPORT"
    printf '%s\n' "$RAW_REPORT" | node --input-type=module -e '
      import { readFileSync } from "node:fs";
      const report = JSON.parse(readFileSync(0, "utf8"));
      const digest = process.argv[1];
      if (!report || typeof report !== "object" || Array.isArray(report) || !/^[a-f0-9]{64}$/.test(digest)) {
        throw new Error("Production database report or logical data fingerprint is invalid.");
      }
      report.logicalDataFingerprint = digest;
      process.stdout.write(`${JSON.stringify(report)}\n`);
    ' "$DATA_FINGERPRINT"
    ;;
  --pre-maintenance-snapshot)
    DB_CONTAINER="${2:-}"
    [[ "$DB_CONTAINER" == "bodycast-db-prod" ]] || { echo "Refusing pre-maintenance snapshot against an unreviewed PostgreSQL container." >&2; exit 1; }
    if [[ "${BODYCAST_PRESERVED_APP_ISOLATION:-0}" == "1" ]]; then
      target_sha="${BODYCAST_DEPLOY_SHA:-}"
      provenance_root="${BODYCAST_PRODUCTION_REPO_ROOT:-}"
      [[ "$target_sha" =~ ^[a-f0-9]{40}$ && -d "$provenance_root" && ! -L "$provenance_root" \
        && "$(git -C "$provenance_root" rev-parse --show-toplevel 2>/dev/null || true)" == "$provenance_root" \
        && "$(git -C "$provenance_root" rev-parse refs/remotes/origin/main 2>/dev/null || true)" == "$target_sha" ]] || {
        echo "Exact current-main production checkout is required before prior-app recovery." >&2
        exit 1
      }
      git -C "$provenance_root" merge-base --is-ancestor HEAD "$target_sha" || {
        echo "The production checkout is not an ancestor of the exact current-main release." >&2
        exit 1
      }
      capture_path="$(git -C "$provenance_root" rev-parse --absolute-git-dir)/bodycast-production-pre-ddl-release"
      source "$ROOT_DIR/scripts/production-route-path.sh"
      source "$ROOT_DIR/scripts/production-route-primitives.sh"
      if bodycast_canonicalize_routes_path \
        && bodycast_verify_exact_maintenance_route >/dev/null 2>&1 \
        && [[ -f "$capture_path" && ! -L "$capture_path" ]]; then
        APP_HOST="${APP_HOST:-}" CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}" \
          BODYCAST_DEPLOY_SHA="$target_sha" BODYCAST_PRODUCTION_REPO_ROOT="$provenance_root" \
          bash "$ROOT_DIR/scripts/production-writer-drain.sh" --restore-captured-app-network || {
            echo "Guarded prior-app recovery failed; no migration or backup was started." >&2
            exit 1
          }
      fi
    fi
    inspect_fixed_database_target
    if ! TOPOLOGY_BEFORE="$(APP_HOST="${APP_HOST:-}" CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}" \
      bash "$ROOT_DIR/scripts/production-writer-drain.sh" --pre-maintenance-report)"; then
      echo "Pre-maintenance topology check failed before the read-only database snapshot; no maintenance or database writes were started." >&2
      exit 1
    fi
    DATA_FINGERPRINT="$(bash "$ROOT_DIR/scripts/production-db-data-fingerprint.sh" --production-container "$DB_CONTAINER")"
    [[ "$DATA_FINGERPRINT" =~ ^[a-f0-9]{64}$ ]] || { echo "Production logical data fingerprint is malformed." >&2; exit 1; }
    TARGET_URL="$(effective_psql_url)"
    RAW_REPORT="$(run_readonly_db_report "$TARGET_URL" "$TOPOLOGY_BEFORE" "${BODYCAST_DB_PREFLIGHT_MANIFEST:-}")"
    unset TARGET_URL
    verify_report_endpoint "$RAW_REPORT"
    if ! TOPOLOGY_AFTER="$(APP_HOST="${APP_HOST:-}" CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}" \
      bash "$ROOT_DIR/scripts/production-writer-drain.sh" --pre-maintenance-report)"; then
      echo "Pre-maintenance topology check failed after the read-only database snapshot; the snapshot was read-only and no maintenance or database writes were started." >&2
      exit 1
    fi
    BODYCAST_TOPOLOGY_BEFORE="$TOPOLOGY_BEFORE" BODYCAST_TOPOLOGY_AFTER="$TOPOLOGY_AFTER" node --input-type=module <<'NODE'
const before = JSON.parse(process.env.BODYCAST_TOPOLOGY_BEFORE ?? "null");
const after = JSON.parse(process.env.BODYCAST_TOPOLOGY_AFTER ?? "null");
if (!before || !after) throw new Error("Pre-maintenance topology evidence is missing.");
const canonical = (value) => {
  const { observedAt, ...stable } = value;
  return JSON.stringify(stable);
};
if (canonical(before) !== canonical(after)) throw new Error("Production app, database, Caddy, or route topology changed during the read-only pre-maintenance snapshot.");
NODE
    assert_fixed_database_container_unchanged
    printf '%s\n' "$RAW_REPORT" | BODYCAST_VERIFIED_TOPOLOGY="$TOPOLOGY_AFTER" node --input-type=module -e '
      import { readFileSync } from "node:fs";
      const report = JSON.parse(readFileSync(0, "utf8"));
      const digest = process.argv[1];
      if (!report || typeof report !== "object" || Array.isArray(report) || !/^[a-f0-9]{64}$/.test(digest)) {
        throw new Error("Production database report or logical data fingerprint is invalid.");
      }
      const topology = JSON.parse(process.env.BODYCAST_VERIFIED_TOPOLOGY ?? "null");
      if (!report.writerDrain || !topology || typeof topology.observedAt !== "string") {
        throw new Error("The verified post-snapshot production topology is missing.");
      }
      report.writerDrain.topology = topology;
      report.logicalDataFingerprint = digest;
      process.stdout.write(`${JSON.stringify(report)}\n`);
    ' "$DATA_FINGERPRINT"
    ;;
  --previous-app-compatibility-snapshot)
    DB_CONTAINER="${2:-}"
    [[ "$DB_CONTAINER" == "bodycast-db-prod" ]] || { echo "Refusing compatibility snapshot against an unreviewed PostgreSQL container." >&2; exit 1; }
    inspect_fixed_database_target
    TARGET_URL="$(effective_psql_url)"
    # This fixed read-only snapshot records only DB identity/schema/history for
    # binding the old app image. It explicitly cannot attest writer drain or
    # admit migration; the normal --preflight path must pass after app removal.
    TOPOLOGY_REPORT='{"schemaVersion":1,"contract":"bodycast-previous-app-compatibility-snapshot-v1","ready":false,"blockers":["writer drain is not asserted by a previous-app compatibility snapshot"]}'
    RAW_REPORT="$(run_readonly_db_report "$TARGET_URL" "$TOPOLOGY_REPORT" "${BODYCAST_DB_PREFLIGHT_MANIFEST:-}")"
    unset TARGET_URL
    verify_report_endpoint "$RAW_REPORT"
    printf '%s\n' "$RAW_REPORT"
    ;;
  *)
    echo "Usage: production-db-target.sh --psql-url|--preflight|--pre-maintenance-snapshot|--previous-app-compatibility-snapshot bodycast-db-prod" >&2
    exit 2
    ;;
esac
