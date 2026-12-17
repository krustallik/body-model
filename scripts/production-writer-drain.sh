#!/usr/bin/env bash
# Fail-closed evidence for the reviewed production compose topology. This is a
# host-side check: do not infer client identity from PostgreSQL client_addr.
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
# The release tooling archive ships this script without docker-compose.prod.yml; the
# caller passes the deployed compose file explicitly (same contract as production-db-target.sh).
COMPOSE_FILE="${BODYCAST_PRODUCTION_COMPOSE_FILE:-$ROOT_DIR/docker-compose.prod.yml}"
readonly CONTRACT="bodycast-compose-internal-db-single-writer-v1"
readonly PRE_MAINTENANCE_CONTRACT="bodycast-compose-internal-db-pre-maintenance-v1"
export PRE_MAINTENANCE_CONTRACT
APP_CONTAINER="bodycast-app-prod"
readonly APP_SLOT_CANDIDATE="bodycast-app-candidate"
readonly DB_CONTAINER="bodycast-db-prod"
readonly CADDY_CONTAINER="gymbeam-caddy"
readonly DB_NETWORK="bodycast-backend-prod"
readonly ROUTE_RESPONSE='respond "BodyCast is temporarily unavailable while the model is updated." 503'
MODE="${1:-}"
APP_HOST="${APP_HOST:-}"
CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:-}"

[[ "$MODE" == "--report" || "$MODE" == "--assert" || "$MODE" == "--pre-maintenance-report" \
  || "$MODE" == "--report-preserved-app-isolated" || "$MODE" == "--assert-preserved-app-isolated" \
  || "$MODE" == "--isolate-preserved-app" || "$MODE" == "--restore-captured-app-network" ]] || {
  echo "Usage: APP_HOST=... CADDY_ROUTES_PATH=... bash scripts/production-writer-drain.sh --report|--assert|--pre-maintenance-report|--report-preserved-app-isolated|--assert-preserved-app-isolated|--isolate-preserved-app|--restore-captured-app-network" >&2
  exit 2
}

blockers=()
app_state=""; app_restart=""; db_state=""; db_health=""; db_networks=""; db_ports=""
backend_containers=""; caddy_state=""; caddy_validated=false; route_verified=false
route_sha=""
observed_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

container_role() {
  local container="$1" default_role="${2:-}" env disabled_count disabled
  env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container")" || return 1
  disabled_count="$(printf '%s\n' "$env" | awk -F= '$1 == "BODYCAST_DISABLE_BACKGROUND_WORKERS" { count++ } END { print count + 0 }')"
  [[ "$disabled_count" -le 1 ]] || return 1
  disabled="$(printf '%s\n' "$env" | sed -n 's/^BODYCAST_DISABLE_BACKGROUND_WORKERS=//p')"
  case "$disabled" in
    1) printf 'web\n' ;;
    0) printf 'owner\n' ;;
    "") [[ "$default_role" == owner || "$default_role" == web ]] && printf '%s\n' "$default_role" || return 1 ;;
    *) return 1 ;;
  esac
}

assert_preserved_app_isolated() {
  local expected_app_id="${BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID:-}"
  local expected_image_id="${BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID:-}"
  local expected_release_sha="${BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA:-}"
  local expected_pre_maintenance_health="${BODYCAST_EXPECTED_ISOLATED_APP_HEALTH:-}"
  local app_names app_id app_image_id app_state app_health app_release_sha app_restart app_networks
  local db_id db_state db_health db_networks db_ports backend_containers caddy_state
  local route_file route_sha psql_url query activity_output activity_count wait_seconds attempt maintenance_marker
  local blockers=()

  [[ "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || blockers+=("APP_HOST is missing or invalid.")
  [[ "$CADDY_ROUTES_PATH" == /* && -d "$CADDY_ROUTES_PATH" && ! -L "$CADDY_ROUTES_PATH" \
    && "$(realpath -e "$CADDY_ROUTES_PATH" 2>/dev/null || true)" == "$CADDY_ROUTES_PATH" ]] \
    || blockers+=("CADDY_ROUTES_PATH is missing, non-canonical, or unsafe.")
  [[ "$expected_app_id" =~ ^[a-f0-9]{64}$ && "$expected_image_id" =~ ^sha256:[a-f0-9]{64}$ \
    && "$expected_release_sha" =~ ^[a-f0-9]{40}$ && "$expected_pre_maintenance_health" == healthy ]] \
    || blockers+=("Exact pre-maintenance app identity evidence is missing or malformed.")
  docker info >/dev/null 2>&1 || blockers+=("Docker daemon identity/state is unavailable.")

  app_names="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}' 2>/dev/null || true)"
  [[ "$app_names" == "$APP_CONTAINER" ]] || blockers+=("The exact prior app container is absent or ambiguous.")
  app_id="$(docker inspect --format '{{.Id}}' "$APP_CONTAINER" 2>/dev/null || true)"
  app_image_id="$(docker inspect --format '{{.Image}}' "$APP_CONTAINER" 2>/dev/null || true)"
  app_state="$(docker inspect --format '{{.State.Status}}' "$APP_CONTAINER" 2>/dev/null || true)"
  app_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$APP_CONTAINER" 2>/dev/null || true)"
  app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER" 2>/dev/null || true)"
  app_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER" 2>/dev/null || true)"
  app_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$APP_CONTAINER" 2>/dev/null \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
  [[ "$app_id" == "$expected_app_id" && "$app_image_id" == "$expected_image_id" \
    && "$app_release_sha" == "$expected_release_sha" && "$app_state" == running \
    && "$app_restart" == unless-stopped && "$app_health" =~ ^(healthy|unhealthy|starting)$ ]] \
    || blockers+=("The preserved app is not the exact captured immutable running container.")
  if [[ ",$app_networks," == *",$DB_NETWORK,"* ]]; then
    blockers+=("The preserved app is still attached to the PostgreSQL network.")
  fi

  db_id="$(docker inspect --format '{{.Id}}' "$DB_CONTAINER" 2>/dev/null || true)"
  db_state="$(docker inspect --format '{{.State.Status}}' "$DB_CONTAINER" 2>/dev/null || true)"
  db_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$DB_CONTAINER" 2>/dev/null || true)"
  db_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$DB_CONTAINER" 2>/dev/null \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
  db_ports="$(docker port "$DB_CONTAINER" 5432/tcp 2>/dev/null || true)"
  [[ "$db_id" =~ ^[a-f0-9]{64}$ && "$db_state" == running && "$db_health" == healthy \
    && "$db_networks" == "$DB_NETWORK" && -z "$db_ports" ]] \
    || blockers+=("The reviewed private PostgreSQL container is not healthy or its identity/topology is unknown.")

  backend_containers="$(docker network inspect --format '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' "$DB_NETWORK" 2>/dev/null \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
  if [[ "$backend_containers" != "$DB_CONTAINER" ]]; then
    local safe_backend_containers=unavailable
    if [[ "$backend_containers" =~ ^[A-Za-z0-9_.-]+(,[A-Za-z0-9_.-]+)*$ ]]; then
      safe_backend_containers="$backend_containers"
    fi
    blockers+=("The PostgreSQL network contains an unknown or unapproved client container (observed members: ${safe_backend_containers}).")
  fi

  caddy_state="$(docker inspect --format '{{.State.Status}}' "$CADDY_CONTAINER" 2>/dev/null || true)"
  [[ "$caddy_state" == running ]] && docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
    || blockers+=("The production Caddy configuration is not positively healthy.")

  route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
  route_sha="$(sha256sum "$route_file" 2>/dev/null | awk '{print $1}')"
  source "$ROOT_DIR/scripts/production-route-path.sh"
  source "$ROOT_DIR/scripts/production-route-primitives.sh"
  bodycast_canonicalize_routes_path || blockers+=("The BodyCast route directory is ambiguous.")
  if ! bodycast_verify_exact_maintenance_route >/dev/null 2>&1; then
    blockers+=("The configured Caddy route is not the exact maintenance-only route for APP_HOST.")
  else
    maintenance_marker="$(bodycast_maintenance_marker_from_route 2>/dev/null || true)"
    [[ -n "$maintenance_marker" ]] \
      && bodycast_probe_public_maintenance "$maintenance_marker" >/dev/null 2>&1 \
      || blockers+=("The exact maintenance route is not serving publicly.")
  fi
  [[ "$route_sha" =~ ^[a-f0-9]{64}$ ]] || blockers+=("The maintenance route digest is unavailable.")

  wait_seconds="${BODYCAST_ISOLATED_APP_DRAIN_TIMEOUT_SECONDS:-30}"
  [[ "$wait_seconds" =~ ^[1-9][0-9]?$ ]] && (( wait_seconds <= 60 )) \
    || blockers+=("The isolated-app backend drain timeout is malformed.")
  if (( ${#blockers[@]} == 0 )); then
    psql_url="$(docker compose -f "$COMPOSE_FILE" --profile tools config --format json 2>/dev/null \
      | node "$ROOT_DIR/scripts/production-db-target-url.mjs" --compose-json 2>/dev/null)" \
      || blockers+=("The fixed production PostgreSQL target could not be resolved.")
    [[ "$psql_url" == postgresql://* || "$psql_url" == postgres://* ]] \
      || blockers+=("The fixed production PostgreSQL target is malformed.")
  fi
  if (( ${#blockers[@]} == 0 )); then
    query="BEGIN READ ONLY; SET LOCAL statement_timeout = '5000ms'; SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid(); COMMIT;"
    activity_count=""
    for ((attempt = 1; attempt <= wait_seconds; attempt++)); do
      activity_output="$(printf '%s\n' "$query" | BODYCAST_PSQL_DATABASE_URL="$psql_url" docker exec -i \
        --env BODYCAST_PSQL_DATABASE_URL \
        --env 'PGAPPNAME=bodycast-production-preflight' \
        --env 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' \
        "$DB_CONTAINER" sh -c 'exec psql "$BODYCAST_PSQL_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --file=-' 2>/dev/null)" \
        || { blockers+=("Read-only PostgreSQL session inventory failed."); break; }
      activity_count="$(printf '%s' "$activity_output" | tr -d '[:space:]')"
      [[ "$activity_count" =~ ^[0-9]+$ ]] || { blockers+=("Read-only PostgreSQL session inventory is malformed."); break; }
      [[ "$activity_count" == 0 ]] && break
      sleep 1
    done
    [[ "$activity_count" == 0 ]] || blockers+=("PostgreSQL still has other client sessions after the preserved app was isolated.")
  fi

  if (( ${#blockers[@]} > 0 )); then
    printf '%s\n' "${blockers[@]}" >&2
    return 1
  fi

  BODYCAST_ISOLATED_APP_TOPOLOGY_JSON="$(APP_ID="$app_id" APP_IMAGE_ID="$app_image_id" APP_HEALTH="$app_health" APP_RELEASE_SHA="$app_release_sha" APP_NAME="$APP_CONTAINER" \
    APP_PRE_MAINTENANCE_HEALTH="$expected_pre_maintenance_health" \
    APP_NETWORKS="$app_networks" DB_ID="$db_id" DB_NETWORKS="$db_networks" BACKEND_CONTAINERS="$backend_containers" \
    CADDY_STATE="$caddy_state" ROUTE_SHA="$route_sha" ACTIVITY_COUNT="$activity_count" OBSERVED_AT="$observed_at" node --input-type=module <<'NODE'
const topology = {
  schemaVersion: 1,
  contract: "bodycast-compose-internal-db-isolated-old-app-v1",
  ready: true,
  blockers: [],
  observedAt: process.env.OBSERVED_AT,
  app: { name: process.env.APP_NAME, containerId: process.env.APP_ID, imageId: process.env.APP_IMAGE_ID,
    state: "running-isolated", health: process.env.APP_HEALTH, restartPolicy: "unless-stopped",
    releaseSha: process.env.APP_RELEASE_SHA, preMaintenanceHealth: process.env.APP_PRE_MAINTENANCE_HEALTH,
    databaseNetworkAttached: false, networks: process.env.APP_NETWORKS ? process.env.APP_NETWORKS.split(",") : [] },
  database: { name: "bodycast-db-prod", containerId: process.env.DB_ID, state: "running", health: "healthy",
    publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
  backendNetwork: { name: "bodycast-backend-prod", containers: process.env.BACKEND_CONTAINERS.split(",") },
  caddy: { name: "gymbeam-caddy", state: process.env.CADDY_STATE, configValidated: true },
  routeFile: { verified: true, servingResponse: false, maintenanceResponse: true, containsReverseProxy: false,
    sha256: process.env.ROUTE_SHA },
  postgresActivity: { otherClientBackendCount: Number(process.env.ACTIVITY_COUNT) },
};
process.stdout.write(`${JSON.stringify(topology)}\n`);
NODE
  )" || { echo "The isolated-app topology report could not be serialized." >&2; return 1; }
  [[ -n "$BODYCAST_ISOLATED_APP_TOPOLOGY_JSON" ]] || { echo "The isolated-app topology report is empty." >&2; return 1; }
  return 0
}

capture_idle_captured_app_sessions() {
  local app_address="${BODYCAST_ISOLATED_APP_CLIENT_ADDRESS:-}"
  local psql_url query inventory unexpected_count session_rows
  [[ "$app_address" =~ ^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$ ]] || {
    echo "The captured app PostgreSQL client address is unavailable; migration remains blocked." >&2
    return 1
  }
  psql_url="$(docker compose -f "$COMPOSE_FILE" --profile tools config --format json 2>/dev/null \
    | node "$ROOT_DIR/scripts/production-db-target-url.mjs" --compose-json 2>/dev/null)" || {
    echo "The fixed production PostgreSQL target could not be resolved for captured-app session cleanup." >&2
    return 1
  }
  [[ "$psql_url" == postgresql://* || "$psql_url" == postgres://* ]] || {
    echo "The fixed production PostgreSQL target is malformed for captured-app session cleanup." >&2
    return 1
  }

  query="BEGIN READ ONLY; SET LOCAL statement_timeout = '5000ms'; SELECT count(*) FILTER (WHERE client_addr IS DISTINCT FROM inet '$app_address' OR state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)::text || '|' || COALESCE(string_agg(pid::text || ':' || to_char(backend_start AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'), ';' ORDER BY pid) FILTER (WHERE client_addr = inet '$app_address' AND state = 'idle' AND xact_start IS NULL), '') FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid(); COMMIT;"
  inventory="$(printf '%s\n' "$query" | BODYCAST_PSQL_DATABASE_URL="$psql_url" docker exec -i \
    --env BODYCAST_PSQL_DATABASE_URL --env 'PGAPPNAME=bodycast-production-preflight' \
    --env 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' \
    "$DB_CONTAINER" sh -c 'exec psql "$BODYCAST_PSQL_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --file=-' 2>/dev/null)" || {
    echo "Read-only captured-app PostgreSQL session capture failed." >&2
    return 1
  }
  inventory="$(printf '%s' "$inventory" | tr -d '[:space:]')"
  [[ "$inventory" =~ ^([0-9]+)\|(.*)$ ]] || {
    echo "Captured-app PostgreSQL session identity capture is malformed." >&2
    return 1
  }
  unexpected_count="${BASH_REMATCH[1]}"
  session_rows="${BASH_REMATCH[2]}"
  [[ "$unexpected_count" == 0 ]] || {
    echo "PostgreSQL has active or unrecognized client sessions; none were terminated." >&2
    return 1
  }
  BODYCAST_ISOLATED_APP_SESSION_IDENTITIES="$session_rows"
  export BODYCAST_ISOLATED_APP_SESSION_IDENTITIES
}

terminate_captured_app_sessions() {
  local app_address="${BODYCAST_ISOLATED_APP_CLIENT_ADDRESS:-}"
  local session_rows="${BODYCAST_ISOLATED_APP_SESSION_IDENTITIES:-}"
  local psql_url query output terminated_count remaining
  local -a session_identities=()
  local session_identity session_pid session_start values=""
  [[ "$app_address" =~ ^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$ ]] || {
    echo "The captured app PostgreSQL address is malformed; migration remains blocked." >&2
    return 1
  }
  if [[ -n "$session_rows" ]]; then
    IFS=';' read -r -a session_identities <<< "$session_rows"
    for session_identity in "${session_identities[@]}"; do
      IFS=':' read -r session_pid session_start <<< "$session_identity"
      [[ "$session_pid" =~ ^[1-9][0-9]{0,9}$ && "$session_start" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$ ]] || {
        echo "Captured PostgreSQL backend identity is malformed; no session was terminated." >&2
        return 1
      }
      values+="${values:+,}($session_pid, '$session_start'::timestamptz)"
    done
  fi

  psql_url="$(docker compose -f "$COMPOSE_FILE" --profile tools config --format json 2>/dev/null \
    | node "$ROOT_DIR/scripts/production-db-target-url.mjs" --compose-json 2>/dev/null)" || {
    echo "The fixed production PostgreSQL target could not be resolved for captured-app cleanup." >&2
    return 1
  }
  [[ "$psql_url" == postgresql://* || "$psql_url" == postgres://* ]] || {
    echo "The fixed production PostgreSQL target is malformed for captured-app cleanup." >&2
    return 1
  }
  if ((${#session_identities[@]} > 0)); then
    query="SET statement_timeout = '5000ms'; WITH captured(pid, backend_start) AS (VALUES $values) SELECT pg_terminate_backend(activity.pid) FROM pg_stat_activity AS activity JOIN captured USING (pid, backend_start) WHERE activity.datname = current_database() AND activity.backend_type = 'client backend' AND activity.pid <> pg_backend_pid() AND activity.client_addr = inet '$app_address' AND activity.state = 'idle' AND activity.xact_start IS NULL;"
    output="$(printf '%s\n' "$query" | BODYCAST_PSQL_DATABASE_URL="$psql_url" docker exec -i \
      --env BODYCAST_PSQL_DATABASE_URL --env 'PGAPPNAME=bodycast-production-preflight' \
      --env 'PGOPTIONS=-c statement_timeout=5000 -c lock_timeout=1000' \
      "$DB_CONTAINER" sh -c 'exec psql "$BODYCAST_PSQL_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --file=-' 2>/dev/null)" || {
      echo "Could not close the exact captured idle sessions from the prior app." >&2
      return 1
    }
    terminated_count="$(printf '%s\n' "$output" | awk 'NF { if ($0 != "t") exit 2; count++ } END { if (count > 0) print count; else print 0 }')" || {
      echo "PostgreSQL did not confirm captured-app idle-session termination." >&2
      return 1
    }
    [[ "$terminated_count" == "${#session_identities[@]}" ]] || {
      echo "PostgreSQL did not confirm termination of every captured backend identity." >&2
      return 1
    }
  fi
  query="BEGIN READ ONLY; SET LOCAL statement_timeout = '5000ms'; SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid(); COMMIT;"
  remaining="$(printf '%s\n' "$query" | BODYCAST_PSQL_DATABASE_URL="$psql_url" docker exec -i \
    --env BODYCAST_PSQL_DATABASE_URL --env 'PGAPPNAME=bodycast-production-preflight' \
    --env 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' \
    "$DB_CONTAINER" sh -c 'exec psql "$BODYCAST_PSQL_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --file=-' 2>/dev/null)" || {
    echo "Could not verify PostgreSQL sessions after captured-app cleanup." >&2
    return 1
  }
  [[ "$(printf '%s' "$remaining" | tr -d '[:space:]')" == 0 ]] || {
    echo "PostgreSQL still has client sessions after captured backend identities were closed." >&2
    return 1
  }
}

wait_for_quiet_postgres_transactions() {
  local wait_seconds psql_url query activity_output active_count quiet_polls=0 attempt
  wait_seconds="${BODYCAST_ISOLATED_APP_DRAIN_TIMEOUT_SECONDS:-60}"
  [[ "$wait_seconds" =~ ^[1-9][0-9]{0,2}$ ]] && (( wait_seconds <= 120 )) || {
    echo "The bounded pre-isolation transaction drain timeout is malformed." >&2
    return 1
  }
  psql_url="$(docker compose -f "$COMPOSE_FILE" --profile tools config --format json 2>/dev/null \
    | node "$ROOT_DIR/scripts/production-db-target-url.mjs" --compose-json 2>/dev/null)" || {
    echo "The fixed production PostgreSQL target could not be resolved before app isolation." >&2
    return 1
  }
  [[ "$psql_url" == postgresql://* || "$psql_url" == postgres://* ]] || {
    echo "The fixed production PostgreSQL target is malformed before app isolation." >&2
    return 1
  }
  query="BEGIN READ ONLY; SET LOCAL statement_timeout = '5000ms'; SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid() AND xact_start IS NOT NULL; COMMIT;"
  for ((attempt = 1; attempt <= wait_seconds; attempt++)); do
    activity_output="$(printf '%s\n' "$query" | BODYCAST_PSQL_DATABASE_URL="$psql_url" docker exec -i \
      --env BODYCAST_PSQL_DATABASE_URL \
      --env 'PGAPPNAME=bodycast-production-preflight' \
      --env 'PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=5000 -c lock_timeout=1000' \
      "$DB_CONTAINER" sh -c 'exec psql "$BODYCAST_PSQL_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --file=-' 2>/dev/null)" || {
      echo "Could not inspect PostgreSQL transactions before detaching the preserved app." >&2
      return 1
    }
    active_count="$(printf '%s' "$activity_output" | tr -d '[:space:]')"
    [[ "$active_count" =~ ^[0-9]+$ ]] || {
      echo "Pre-isolation PostgreSQL transaction inventory is malformed." >&2
      return 1
    }
    if [[ "$active_count" == "0" ]]; then
      quiet_polls=$((quiet_polls + 1))
      (( quiet_polls >= 3 )) && return 0
    else
      quiet_polls=0
    fi
    sleep 1
  done
  echo "PostgreSQL transactions did not become quiescent before the preserved app isolation deadline." >&2
  return 1
}

load_captured_app_identity() {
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
  BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID="${fields[0]}"
  BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID="${fields[1]}"
  BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA="${fields[2]}"
  BODYCAST_EXPECTED_ISOLATED_APP_HEALTH="${fields[3]}"
  local captured_name
  captured_name="$(docker inspect --format '{{.Name}}' "${fields[0]}" 2>/dev/null | sed 's#^/##')" || return 1
  [[ "$captured_name" == "bodycast-app-prod" || "$captured_name" == "$APP_SLOT_CANDIDATE" ]] || {
    echo "The captured app ID does not resolve to an approved BodyCast slot." >&2
    return 1
  }
  APP_CONTAINER="$captured_name"
  export BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID
  export BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA BODYCAST_EXPECTED_ISOLATED_APP_HEALTH
}

# The caller already supplied the exact captured identity (container ID, image, SHA). Resolve which
# approved slot that container is, so the assertion inspects the captured container itself instead
# of the default slot name: once a release has served from bodycast-app-candidate, the captured
# prior app is that slot and bodycast-app-prod is a different, stale container. An ID that does not
# resolve to an approved slot leaves the default in place, and the assertion then fails closed.
resolve_expected_app_slot() {
  local expected_id="${BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID:-}" resolved_name
  [[ "$expected_id" =~ ^[a-f0-9]{64}$ ]] || return 0
  resolved_name="$(docker inspect --format '{{.Name}}' "$expected_id" 2>/dev/null | sed 's#^/##')" || return 0
  case "$resolved_name" in
    bodycast-app-prod|"$APP_SLOT_CANDIDATE") APP_CONTAINER="$resolved_name" ;;
  esac
}

restore_captured_app_network() {
  local app_identity app_networks maintenance_marker git_dir capture report_path report_text
  local app_id app_image app_sha app_state app_restart attempt backend_containers expected_backend_containers
  load_captured_app_identity || return 1
  source "$ROOT_DIR/scripts/production-route-path.sh"
  source "$ROOT_DIR/scripts/production-route-primitives.sh"
  bodycast_canonicalize_routes_path || return 1
  bodycast_verify_exact_maintenance_route || { echo "The captured app cannot be reattached outside the exact maintenance route." >&2; return 1; }
  maintenance_marker="$(bodycast_maintenance_marker_from_route)" || return 1
  bodycast_probe_public_maintenance "$maintenance_marker" || {
    echo "The captured app cannot be reattached until external maintenance is confirmed." >&2; return 1;
  }

  app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER")" || return 1
  IFS='|' read -r app_id app_image app_sha app_state app_restart <<< "$app_identity"
  [[ "$app_id" == "$BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID" \
    && "$app_image" == "$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID" \
    && "$app_sha" == "$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA" \
    && "$app_state" == running && "$app_restart" == unless-stopped ]] || {
    echo "The captured prior app is not the same immutable running container; network restoration is blocked." >&2
    return 1
  }

  git_dir="$(git -C "${BODYCAST_PRODUCTION_REPO_ROOT:-$ROOT_DIR}" rev-parse --absolute-git-dir)" || return 1
  capture="$git_dir/bodycast-production-pre-ddl-release"
  report_path="$(mktemp /tmp/bodycast-captured-app-compatibility.XXXXXX)" || return 1
  chmod 600 "$report_path" || { rm -f -- "$report_path"; return 1; }
  if ! BODYCAST_DB_PREFLIGHT_MANIFEST=training-session-context-v1 \
    bash "$ROOT_DIR/scripts/production-db-target.sh" --previous-app-compatibility-snapshot "$DB_CONTAINER" > "$report_path"; then
    rm -f -- "$report_path"
    echo "Could not take a fresh read-only database compatibility snapshot before restoring the captured app network." >&2
    return 1
  fi
  if ! BODYCAST_CAPTURE_PATH="$capture" BODYCAST_DATABASE_REPORT_PATH="$report_path" \
    BODYCAST_RESTORE_ROOT_DIR="${BODYCAST_PRODUCTION_REPO_ROOT:-$ROOT_DIR}" \
    BODYCAST_RESTORE_TARGET_SHA="${BODYCAST_DEPLOY_SHA:-}" node --input-type=module <<'NODE'
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { parsePreviousAppProvenance, previousAppDatabaseCompatibilityDigests } from "./scripts/production-previous-app-provenance.mjs";
const record = parsePreviousAppProvenance(readFileSync(process.env.BODYCAST_CAPTURE_PATH ?? "", "utf8"));
const report = JSON.parse(readFileSync(process.env.BODYCAST_DATABASE_REPORT_PATH ?? "", "utf8"));
const digests = previousAppDatabaseCompatibilityDigests(report);
const targetSha = process.env.BODYCAST_RESTORE_TARGET_SHA ?? "";
let captureShaIsAncestor = record.targetSha === targetSha;
if (!captureShaIsAncestor) {
  try {
    const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => ![
      "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ].includes(key)));
    execFileSync("git", ["-C", process.env.BODYCAST_RESTORE_ROOT_DIR ?? "", "merge-base", "--is-ancestor", record.targetSha, targetSha], {
      stdio: "ignore", env: gitEnv,
    });
    captureShaIsAncestor = true;
  } catch {
    captureShaIsAncestor = false;
  }
}
if (!captureShaIsAncestor) {
  throw new Error("Captured recovery release SHA is not an ancestor of the requested release SHA.");
}
if (digests.databaseIdentityDigest !== record.preDdlDatabaseIdentityDigest
  || digests.migrationHistoryDigest !== record.preDdlMigrationHistoryDigest
  || digests.schemaDigest !== record.preDdlSchemaInventoryDigest
  || digests.compatibilityDigest !== record.preDdlDatabaseCompatibilityDigest) {
  throw new Error("Current production database differs from the exact captured pre-DDL recovery state.");
}
NODE
  then
    rm -f -- "$report_path"
    echo "Database identity, migration history, or schema differs from the preserved capture; the old app network remains isolated." >&2
    return 1
  fi
  rm -f -- "$report_path" || return 1

  app_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$APP_CONTAINER" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  backend_containers="$(docker network inspect --format '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' "$DB_NETWORK" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  if [[ ",$app_networks," == *",$DB_NETWORK,"* ]]; then
    expected_backend_containers="$APP_CONTAINER,$DB_CONTAINER"
  else
    expected_backend_containers="$DB_CONTAINER"
  fi
  [[ "$backend_containers" == "$expected_backend_containers" ]] || {
    echo "Cannot restore the captured app while PostgreSQL network members are not exactly the expected set (observed: ${backend_containers:-none})." >&2
    return 1
  }
  if [[ ",$app_networks," != *",$DB_NETWORK,"* ]]; then
    docker network connect "$DB_NETWORK" "$app_id" || {
      echo "Could not restore the captured app's database network while maintenance remained active." >&2
      return 1
    }
  fi
  for ((attempt = 1; attempt <= 60; attempt++)); do
    app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER")" || return 1
    [[ "$app_identity" == "$BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID|$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID|$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA|running|healthy|unless-stopped" ]] && {
      echo "The exact captured prior app is reattached and healthy behind confirmed maintenance; schema and migration digests match its recovery capture." >&2
      return 0
    }
    sleep 1
  done
  echo "The exact captured app did not return to healthy state after its database network was restored; public traffic remains in maintenance." >&2
  return 1
}

isolate_captured_app() {
  local app_identity app_networks maintenance_marker app_address app_id app_image app_sha app_state app_health app_restart
  local db_id current_app_identity current_app_address current_app_networks current_db_id
  load_captured_app_identity || return 1
  source "$ROOT_DIR/scripts/production-route-path.sh"
  source "$ROOT_DIR/scripts/production-route-primitives.sh"
  bodycast_canonicalize_routes_path || return 1
  bodycast_verify_exact_maintenance_route || { echo "The old app cannot be isolated before external maintenance is verified." >&2; return 1; }
  maintenance_marker="$(bodycast_maintenance_marker_from_route)" || return 1
  bodycast_probe_public_maintenance "$maintenance_marker" || {
    echo "The old app cannot be isolated until the public maintenance response is confirmed." >&2; return 1;
  }
  app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER")" || return 1
  [[ "$app_identity" == "$BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID|$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID|$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA|running|healthy|unless-stopped" ]] || {
    echo "The app changed from its captured healthy identity before PostgreSQL isolation." >&2; return 1;
  }
  IFS='|' read -r app_id app_image app_sha app_state app_health app_restart <<< "$app_identity"
  db_id="$(docker inspect --format '{{.Id}}' "$DB_CONTAINER")" || return 1
  [[ "$db_id" =~ ^[a-f0-9]{64}$ ]] || { echo "The exact PostgreSQL container identity is unavailable before isolation." >&2; return 1; }
  app_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$APP_CONTAINER" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  [[ ",$app_networks," == *",$DB_NETWORK,"* ]] || { echo "The captured app was not attached to the reviewed PostgreSQL network before isolation." >&2; return 1; }
  app_address="$(docker inspect --format "{{with index .NetworkSettings.Networks \"$DB_NETWORK\"}}{{.IPAddress}}{{end}}" "$APP_CONTAINER")" || return 1
  [[ "$app_address" =~ ^(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])){3}$ ]] || {
    echo "The captured app PostgreSQL address is malformed." >&2; return 1;
  }
  wait_for_quiet_postgres_transactions || return 1
  BODYCAST_ISOLATED_APP_CLIENT_ADDRESS="$app_address" capture_idle_captured_app_sessions || return 1
  current_app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER")" || return 1
  current_app_address="$(docker inspect --format "{{with index .NetworkSettings.Networks \"$DB_NETWORK\"}}{{.IPAddress}}{{end}}" "$APP_CONTAINER")" || return 1
  current_app_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$APP_CONTAINER" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  current_db_id="$(docker inspect --format '{{.Id}}' "$DB_CONTAINER")" || return 1
  [[ "$current_app_identity" == "$app_identity" && "$current_app_address" == "$app_address" \
    && ",$current_app_networks," == *",$DB_NETWORK,"* && "$current_db_id" == "$db_id" ]] || {
    echo "The exact captured app or PostgreSQL container changed during backend capture; nothing was disconnected." >&2
    return 1
  }
  docker network disconnect "$DB_NETWORK" "$app_id" || {
    echo "Could not disconnect the captured prior app from PostgreSQL; migration remains blocked." >&2; return 1;
  }
  BODYCAST_ISOLATED_APP_CLIENT_ADDRESS="$app_address" terminate_captured_app_sessions || return 1
  assert_preserved_app_isolated || { echo "The old app remains running, but PostgreSQL isolation was not proven; migration remains blocked." >&2; return 1; }
}

if [[ "$MODE" == "--report-preserved-app-isolated" || "$MODE" == "--assert-preserved-app-isolated" \
  || "$MODE" == "--isolate-preserved-app" || "$MODE" == "--restore-captured-app-network" ]]; then
  if [[ "$MODE" == "--restore-captured-app-network" ]]; then
    restore_captured_app_network || exit 1
    exit 0
  fi
  if [[ "$MODE" == "--isolate-preserved-app" ]]; then
    load_captured_app_identity || exit 1
    isolate_captured_app || exit 1
    echo "The exact captured app remains running; public traffic is in maintenance and PostgreSQL access is isolated."
    exit 0
  fi
  if [[ -z "${BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID:-}" ]]; then
    load_captured_app_identity || exit 1
  else
    resolve_expected_app_slot
  fi
  assert_preserved_app_isolated || exit 1
  if [[ "$MODE" == "--report-preserved-app-isolated" ]]; then
    printf '%s\n' "$BODYCAST_ISOLATED_APP_TOPOLOGY_JSON"
  else
    echo "The exact captured app remains running but isolated from PostgreSQL; route, DB topology, and zero-session checks passed."
  fi
  exit 0
fi

if [[ "$MODE" == "--pre-maintenance-report" ]]; then
  blockers=()
  [[ "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || blockers+=("APP_HOST is missing or invalid.")
  [[ "$CADDY_ROUTES_PATH" == /* && -d "$CADDY_ROUTES_PATH" && ! -L "$CADDY_ROUTES_PATH" \
    && "$(realpath -e "$CADDY_ROUTES_PATH" 2>/dev/null || true)" == "$CADDY_ROUTES_PATH" ]] \
    || blockers+=("CADDY_ROUTES_PATH is missing, non-canonical, or unsafe.")
  docker info >/dev/null 2>&1 || blockers+=("Docker daemon identity/state is unavailable.")

  if [[ "$CADDY_ROUTES_PATH" == /* && -d "$CADDY_ROUTES_PATH" && ! -L "$CADDY_ROUTES_PATH" ]]; then
    source "$ROOT_DIR/scripts/production-route-path.sh"
    source "$ROOT_DIR/scripts/production-route-primitives.sh"
    if bodycast_canonicalize_routes_path; then
      if route_upstream="$(bodycast_current_serving_upstream 2>/dev/null)"; then
        APP_CONTAINER="$route_upstream"
      elif bodycast_verify_exact_maintenance_route >/dev/null 2>&1; then
        if [[ "${BODYCAST_PRODUCTION_MIGRATION_MANIFEST_ID:-}" == "training-session-context-v1" \
          && "${BODYCAST_PRESERVE_PRIOR_APP:-0}" == "1" ]]; then
          load_captured_app_identity || blockers+=("The exact captured prior app cannot be resolved during maintenance recovery.")
        fi
      else
        blockers+=("The exact loaded serving app slot or maintenance route cannot be verified.")
      fi
    else
      blockers+=("The BodyCast route directory is ambiguous.")
    fi
  fi

  app_id=""; app_image_id=""; app_health=""; app_release_sha=""; app_restart=""; app_role=""
  if ! app_names="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}' 2>/dev/null)"; then
    app_state="unknown"
    blockers+=("The old BodyCast app container inventory is unavailable.")
  elif [[ -n "$app_names" ]]; then
    [[ "$app_names" == "$APP_CONTAINER" ]] || blockers+=("The old BodyCast app container inventory is ambiguous.")
    app_id="$(docker inspect --format '{{.Id}}' "$APP_CONTAINER" 2>/dev/null || true)"
    app_image_id="$(docker inspect --format '{{.Image}}' "$APP_CONTAINER" 2>/dev/null || true)"
    app_state="$(docker inspect --format '{{.State.Status}}' "$APP_CONTAINER" 2>/dev/null || true)"
    app_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$APP_CONTAINER" 2>/dev/null || true)"
    app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER" 2>/dev/null || true)"
    app_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER" 2>/dev/null || true)"
    app_role="$(container_role "$APP_CONTAINER" owner 2>/dev/null || true)"
    [[ "$app_id" =~ ^[a-f0-9]{64}$ && "$app_image_id" =~ ^sha256:[a-f0-9]{64}$ \
      && "$app_state" == running && "$app_health" == healthy && "$app_restart" == unless-stopped \
      && ( "$app_release_sha" =~ ^[a-f0-9]{40}$ || "$app_release_sha" == unknown ) \
      && ( "$app_role" == owner || "$app_role" == web ) ]] \
      || blockers+=("The prior app is not a healthy immutable running container with the reviewed restart policy.")
  else
    app_state="absent"
  fi

  worker_id=""; worker_image_id=""; worker_release_sha=""; worker_state="absent"; worker_health=""; worker_restart=""; worker_role=""; worker_networks=""
  if ! worker_names="$(docker ps --all --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}' 2>/dev/null)"; then
    blockers+=("The fixed worker container inventory is unavailable.")
  elif [[ -n "$worker_names" ]]; then
    [[ "$worker_names" == "bodycast-app-worker-prod" ]] || blockers+=("The fixed worker container identity is ambiguous.")
    worker_fields="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' bodycast-app-worker-prod 2>/dev/null || true)"
    IFS='|' read -r worker_id worker_image_id worker_release_sha worker_state worker_health worker_restart <<< "$worker_fields"
    worker_role="$(container_role bodycast-app-worker-prod 2>/dev/null || true)"
    worker_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' bodycast-app-worker-prod 2>/dev/null | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
    [[ "$app_state" == running && "$worker_id" =~ ^[a-f0-9]{64}$ && "$worker_image_id" == "$app_image_id" \
      && "$worker_release_sha" == "$app_release_sha" && "$worker_role" == owner \
      && (( "$worker_state" == running && "$worker_health" == healthy && "$worker_restart" == unless-stopped ) \
        || ( "$worker_state" == exited && "$worker_restart" == no )) ]] \
      || blockers+=("The fixed worker is not the exact prior-app owner or a safely stopped matching worker.")
  fi

  db_id="$(docker inspect --format '{{.Id}}' "$DB_CONTAINER" 2>/dev/null || true)"
  db_state="$(docker inspect --format '{{.State.Status}}' "$DB_CONTAINER" 2>/dev/null || true)"
  db_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$DB_CONTAINER" 2>/dev/null || true)"
  db_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$DB_CONTAINER" 2>/dev/null | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
  db_ports="$(docker port "$DB_CONTAINER" 5432/tcp 2>/dev/null || true)"
  [[ "$db_id" =~ ^[a-f0-9]{64}$ && "$db_state" == running && "$db_health" == healthy \
    && "$db_networks" == "$DB_NETWORK" && -z "$db_ports" ]] \
    || blockers+=("The reviewed private PostgreSQL container is not healthy or its identity/topology is unknown.")

  backend_containers="$(docker network inspect --format '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' "$DB_NETWORK" 2>/dev/null | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
  if [[ "$app_state" == running && "$app_role" == web && "$worker_state" != running \
    && -n "${route_upstream:-}" ]]; then
    blockers+=("The serving web app has no healthy background worker owner.")
  fi

  caddy_state="$(docker inspect --format '{{.State.Status}}' "$CADDY_CONTAINER" 2>/dev/null || true)"
  caddy_validated=false
  if [[ "$caddy_state" == running ]] && docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    caddy_validated=true
  else
    blockers+=("The production Caddy configuration is not positively healthy.")
  fi

  if [[ "$CADDY_ROUTES_PATH" == /* && -d "$CADDY_ROUTES_PATH" ]]; then
    source "$ROOT_DIR/scripts/production-route-path.sh"
    source "$ROOT_DIR/scripts/production-route-primitives.sh"
    bodycast_canonicalize_routes_path || blockers+=("The BodyCast route directory is ambiguous.")
    readonly CADDY_ROUTES_PATH
    route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
    route_sha="$(sha256sum "$route_file" 2>/dev/null | awk '{print $1}')"
    if bodycast_verify_exact_serving_route "$APP_CONTAINER" >/dev/null 2>&1; then
      serving_response=true; maintenance_response=false; contains_reverse_proxy=true
    elif bodycast_verify_exact_maintenance_route >/dev/null 2>&1; then
      maintenance_marker="$(bodycast_maintenance_marker_from_route 2>/dev/null || true)"
      if [[ -n "$maintenance_marker" ]] \
        && bodycast_probe_public_maintenance "$maintenance_marker" >/dev/null 2>&1; then
        serving_response=false; maintenance_response=true; contains_reverse_proxy=false
      else
        blockers+=("The exact maintenance route is not serving publicly.")
        serving_response=false; maintenance_response=false; contains_reverse_proxy=false
      fi
    else
      blockers+=("The BodyCast route is neither the exact serving route nor the exact maintenance route.")
      serving_response=false; maintenance_response=false; contains_reverse_proxy=false
    fi
    if [[ "$app_state" == absent && "$maintenance_response" != true ]]; then
      blockers+=("An absent app requires the exact maintenance-only BodyCast route.")
    fi
  else
    route_sha=""; serving_response=false; maintenance_response=false; contains_reverse_proxy=false
    blockers+=("The BodyCast route directory is missing or unsafe.")
  fi
  [[ "$route_sha" =~ ^[a-f0-9]{64}$ ]] || blockers+=("The BodyCast route digest is unavailable.")

  # The other reviewed slot may remain attached only behind the verified serving route.
  prior_name=""; prior_id=""; prior_image=""; prior_sha=""; prior_state=""; prior_health=""; prior_restart=""
  if [[ "$APP_CONTAINER" == bodycast-app-candidate ]]; then other_slot=bodycast-app-prod
  elif [[ "$APP_CONTAINER" == bodycast-app-prod ]]; then other_slot=bodycast-app-candidate
  else other_slot=""; fi
  if [[ -n "$other_slot" && ",$backend_containers," == *",$other_slot,"* ]]; then
    prior_name="$other_slot"
    prior_id="$(docker inspect --format '{{.Id}}' "$prior_name" 2>/dev/null || true)"
    prior_image="$(docker inspect --format '{{.Image}}' "$prior_name" 2>/dev/null || true)"
    prior_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$prior_name" 2>/dev/null || true)"
    prior_state="$(docker inspect --format '{{.State.Status}}' "$prior_name" 2>/dev/null || true)"
    prior_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$prior_name" 2>/dev/null || true)"
    prior_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$prior_name" 2>/dev/null || true)"
  fi
  expected_backend_containers="$DB_CONTAINER"
  [[ "$app_state" == running ]] && expected_backend_containers="$expected_backend_containers,$APP_CONTAINER" || true
  [[ ",$worker_networks," != *",$DB_NETWORK,"* ]] || expected_backend_containers="$expected_backend_containers,bodycast-app-worker-prod"
  if [[ "$serving_response" == true && "$maintenance_response" == false && "$contains_reverse_proxy" == true
    && -n "${route_upstream:-}" && "$route_upstream" == "$APP_CONTAINER" && "$prior_name" == "$other_slot" && -n "$prior_name"
    && "$prior_id" =~ ^[a-f0-9]{64}$ && "$prior_image" =~ ^sha256:[a-f0-9]{64}$ && "$prior_sha" =~ ^[a-f0-9]{40}$
    && "$prior_state" == running && "$prior_health" == healthy && "$prior_restart" == unless-stopped ]]; then
    expected_backend_containers="$expected_backend_containers,$prior_name"
  fi
  expected_backend_containers="$(printf '%s\n' "$expected_backend_containers" | tr ',' '\n' | sort | paste -sd, -)"
  if [[ "$backend_containers" != "$expected_backend_containers" ]]; then
    safe_backend_observed=unavailable
    safe_backend_expected=unavailable
    [[ ! "$backend_containers" =~ ^[A-Za-z0-9_.-]+(,[A-Za-z0-9_.-]+)*$ ]] || safe_backend_observed="$backend_containers"
    [[ ! "$expected_backend_containers" =~ ^[A-Za-z0-9_.-]+(,[A-Za-z0-9_.-]+)*$ ]] || safe_backend_expected="$expected_backend_containers"
    blockers+=("The PostgreSQL network contains an unknown or unapproved client container (observed members: ${safe_backend_observed}; expected members: ${safe_backend_expected}).")
  fi

  if (( ${#blockers[@]} > 0 )); then
    printf '%s\n' "${blockers[@]}" >&2
    exit 1
  fi

  APP_ID="$app_id" APP_IMAGE_ID="$app_image_id" APP_STATE="$app_state" APP_HEALTH="$app_health" APP_NAME="$APP_CONTAINER" \
    APP_RELEASE_SHA="$app_release_sha" APP_RESTART="$app_restart" APP_ROLE="$app_role" \
    PRIOR_NAME="$prior_name" PRIOR_ID="$prior_id" PRIOR_IMAGE="$prior_image" PRIOR_SHA="$prior_sha" \
    PRIOR_STATE="$prior_state" PRIOR_HEALTH="$prior_health" PRIOR_RESTART="$prior_restart" \
    WORKER_ID="$worker_id" WORKER_IMAGE_ID="$worker_image_id" WORKER_RELEASE_SHA="$worker_release_sha" \
    WORKER_STATE="$worker_state" WORKER_HEALTH="$worker_health" WORKER_RESTART="$worker_restart" \
    WORKER_ROLE="$worker_role" WORKER_NETWORK_ATTACHED="$([[ ",$worker_networks," == *",$DB_NETWORK,"* ]] && echo true || echo false)" \
    DB_ID="$db_id" DB_STATE="$db_state" \
    DB_HEALTH="$db_health" DB_NETWORKS="$db_networks" BACKEND_CONTAINERS="$backend_containers" \
    CADDY_STATE="$caddy_state" CADDY_VALIDATED="$caddy_validated" ROUTE_SHA="$route_sha" \
    ROUTE_SERVING="$serving_response" ROUTE_MAINTENANCE="$maintenance_response" \
    ROUTE_PROXY="$contains_reverse_proxy" OBSERVED_AT="$observed_at" \
    node --input-type=module <<'NODE'
const appState = process.env.APP_STATE;
const app = appState === "running"
  ? { name: process.env.APP_NAME, containerId: process.env.APP_ID, imageId: process.env.APP_IMAGE_ID,
    state: appState, health: process.env.APP_HEALTH, restartPolicy: process.env.APP_RESTART,
    releaseSha: process.env.APP_RELEASE_SHA, role: process.env.APP_ROLE }
  : { name: "bodycast-app-prod", containerId: null, imageId: null, state: "absent", health: null, restartPolicy: null, releaseSha: null };
const worker = process.env.WORKER_STATE === "absent" ? null : {
  name: "bodycast-app-worker-prod", containerId: process.env.WORKER_ID, imageId: process.env.WORKER_IMAGE_ID,
  releaseSha: process.env.WORKER_RELEASE_SHA, state: process.env.WORKER_STATE, health: process.env.WORKER_HEALTH,
  restartPolicy: process.env.WORKER_RESTART, role: process.env.WORKER_ROLE,
  databaseNetworkAttached: process.env.WORKER_NETWORK_ATTACHED === "true",
};
const topology = {
  schemaVersion: 1, contract: process.env.PRE_MAINTENANCE_CONTRACT, ready: true, blockers: [], observedAt: process.env.OBSERVED_AT,
  app, worker,
  priorApp: process.env.PRIOR_NAME ? { name: process.env.PRIOR_NAME, containerId: process.env.PRIOR_ID,
    imageId: process.env.PRIOR_IMAGE, releaseSha: process.env.PRIOR_SHA, state: process.env.PRIOR_STATE,
    health: process.env.PRIOR_HEALTH, restartPolicy: process.env.PRIOR_RESTART, databaseNetworkAttached: true } : null,
  database: { name: "bodycast-db-prod", containerId: process.env.DB_ID, state: process.env.DB_STATE,
    health: process.env.DB_HEALTH, publishedPostgresPort: false, networks: ["bodycast-backend-prod"] },
  backendNetwork: { name: "bodycast-backend-prod", containers: process.env.BACKEND_CONTAINERS.split(",") },
  caddy: { name: "gymbeam-caddy", state: process.env.CADDY_STATE, configValidated: process.env.CADDY_VALIDATED === "true" },
  routeFile: { verified: true, servingResponse: process.env.ROUTE_SERVING === "true",
    maintenanceResponse: process.env.ROUTE_MAINTENANCE === "true", containsReverseProxy: process.env.ROUTE_PROXY === "true", sha256: process.env.ROUTE_SHA },
};
process.stdout.write(`${JSON.stringify(topology)}\n`);
NODE
  exit 0
fi

if [[ ! "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]]; then
  blockers+=("APP_HOST is missing or invalid.")
fi
if [[ "$CADDY_ROUTES_PATH" != /* || ! -d "$CADDY_ROUTES_PATH" || -L "$CADDY_ROUTES_PATH" ]]; then
  blockers+=("CADDY_ROUTES_PATH must be an existing absolute non-symlink directory.")
elif [[ "$(realpath -e "$CADDY_ROUTES_PATH" 2>/dev/null || true)" != "$CADDY_ROUTES_PATH" ]]; then
  blockers+=("CADDY_ROUTES_PATH must be canonical; symlinked or ambiguous paths are not accepted.")
fi

if ! docker info >/dev/null 2>&1; then
  blockers+=("Docker daemon identity/state is unavailable.")
else
  app_name="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}' 2>/dev/null)" || {
    blockers+=("The old BodyCast app container inventory is unavailable.")
  }
  if [[ -z "${app_name:-}" ]]; then
    app_state="absent"
    app_restart=""
  else
    app_state="present"
    app_restart="unknown"
    blockers+=("The old BodyCast app container still exists and could be restarted against the migrated schema.")
  fi
fi

db_meta="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}unknown{{end}}' "$DB_CONTAINER" 2>/dev/null || true)"
IFS='|' read -r db_state db_health <<< "$db_meta"
[[ "$db_state" == "running" && "$db_health" == "healthy" ]] || blockers+=("The reviewed local PostgreSQL container is not healthy or its state is unknown.")
db_ports="$(docker port "$DB_CONTAINER" 5432/tcp 2>/dev/null || true)"
[[ -z "$db_ports" ]] || blockers+=("PostgreSQL has a published port; host/NAT client identity is not proven.")
db_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$DB_CONTAINER" 2>/dev/null | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
[[ "$db_networks" == "$DB_NETWORK" ]] || blockers+=("PostgreSQL is attached to an unreviewed or ambiguous network topology.")

backend_containers="$(docker network inspect --format '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' "$DB_NETWORK" 2>/dev/null | sed '/^[[:space:]]*$/d' | sort | paste -sd, - || true)"
[[ "$backend_containers" == "$DB_CONTAINER" ]] || blockers+=("The internal database network contains an unknown or unapproved client container.")

caddy_state="$(docker inspect --format '{{.State.Status}}' "$CADDY_CONTAINER" 2>/dev/null || true)"
if [[ "$caddy_state" == "running" ]] && docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
  caddy_validated=true
else
  blockers+=("The reviewed Caddy proxy is stopped or its active configuration cannot be validated.")
fi

route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
if [[ -f "$route_file" && ! -L "$route_file" && "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]]; then
  expected_file="$(mktemp)"
  cat > "$expected_file" <<EOF
http://${APP_HOST} {
    redir https://${APP_HOST}{uri} permanent
}

${APP_HOST} {
    encode zstd gzip
    header {
        -Server
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
    }
    ${ROUTE_RESPONSE}
}
EOF
  if cmp -s "$expected_file" "$route_file"; then route_verified=true; fi
  if [[ "$route_verified" != true ]]; then
    marker="$(sed -n 's/^[[:space:]]*X-BodyCast-Deploy-Maintenance "\([A-Za-z0-9][A-Za-z0-9._-]*\)"[[:space:]]*$/\1/p' "$route_file")"
    if [[ "$marker" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
      cat > "$expected_file" <<EOF
http://${APP_HOST} {
    redir https://${APP_HOST}{uri} permanent
}

${APP_HOST} {
    encode zstd gzip
    header {
        -Server
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        Cache-Control "no-store"
        X-BodyCast-Deploy-Maintenance "${marker}"
    }
    ${ROUTE_RESPONSE}
}
EOF
      cmp -s "$expected_file" "$route_file" && route_verified=true
    fi
  fi
  rm -f "$expected_file"
  route_sha="$(sha256sum "$route_file" 2>/dev/null | awk '{print $1}')"
fi
[[ "$route_verified" == true ]] || blockers+=("The configured Caddy route is not the exact maintenance-only route for APP_HOST.")
if [[ "$route_verified" == true ]]; then
  source "$ROOT_DIR/scripts/production-route-path.sh"
  source "$ROOT_DIR/scripts/production-route-primitives.sh"
  maintenance_marker="$(bodycast_maintenance_marker_from_route 2>/dev/null || true)"
  [[ -n "$maintenance_marker" ]] \
    && bodycast_probe_public_maintenance "$maintenance_marker" >/dev/null 2>&1 \
    || blockers+=("The exact maintenance route is not serving publicly.")
fi
[[ "$route_sha" =~ ^[a-f0-9]{64}$ ]] || blockers+=("The maintenance route file digest is unavailable.")

ready=false
[[ "${#blockers[@]}" -eq 0 ]] && ready=true
blocker_json=""
for blocker in "${blockers[@]}"; do
  [[ -z "$blocker_json" ]] || blocker_json+=,
  case "$blocker" in
    "APP_HOST is missing or invalid.") encoded='"APP_HOST is missing or invalid."' ;;
    "CADDY_ROUTES_PATH must be an existing absolute non-symlink directory.") encoded='"CADDY_ROUTES_PATH must be an existing absolute non-symlink directory."' ;;
    "CADDY_ROUTES_PATH must be canonical; symlinked or ambiguous paths are not accepted.") encoded='"CADDY_ROUTES_PATH must be canonical; symlinked or ambiguous paths are not accepted."' ;;
    "Docker daemon identity/state is unavailable.") encoded='"Docker daemon identity/state is unavailable."' ;;
    "The old BodyCast app container inventory is unavailable.") encoded='"The old BodyCast app container inventory is unavailable."' ;;
    "The old BodyCast app container still exists and could be restarted against the migrated schema.") encoded='"The old BodyCast app container still exists and could be restarted against the migrated schema."' ;;
    "The reviewed local PostgreSQL container is not healthy or its state is unknown.") encoded='"The reviewed local PostgreSQL container is not healthy or its state is unknown."' ;;
    "PostgreSQL has a published port; host/NAT client identity is not proven.") encoded='"PostgreSQL has a published port; host/NAT client identity is not proven."' ;;
    "PostgreSQL is attached to an unreviewed or ambiguous network topology.") encoded='"PostgreSQL is attached to an unreviewed or ambiguous network topology."' ;;
    "The internal database network contains an unknown or unapproved client container.") encoded='"The internal database network contains an unknown or unapproved client container."' ;;
    "The reviewed Caddy proxy is stopped or its active configuration cannot be validated.") encoded='"The reviewed Caddy proxy is stopped or its active configuration cannot be validated."' ;;
    "The configured Caddy route is not the exact maintenance-only route for APP_HOST.") encoded='"The configured Caddy route is not the exact maintenance-only route for APP_HOST."' ;;
    "The maintenance route file digest is unavailable.") encoded='"The maintenance route file digest is unavailable."' ;;
    *) encoded='"Unknown writer-drain topology blocker."' ;;
  esac
  blocker_json+="$encoded"
done
[[ -n "$blocker_json" ]] || blocker_json=""

json_array_or_null() { [[ "$2" == "$3" ]] && printf '["%s"]' "$1" || printf 'null'; }
printf '{"schemaVersion":1,"contract":"%s","ready":%s,"blockers":[%s],"observedAt":"%s",' "$CONTRACT" "$ready" "$blocker_json" "$observed_at"
printf '"app":{"name":"%s","state":%s,"restartPolicy":%s},' "$APP_CONTAINER" "$( [[ "$app_state" == absent ]] && printf '"absent"' || printf 'null' )" "$( [[ "$app_restart" == no ]] && printf '"no"' || printf 'null' )"
printf '"database":{"name":"%s","state":%s,"health":%s,"publishedPostgresPort":%s,"networks":%s},' \
  "$DB_CONTAINER" "$( [[ "$db_state" == running ]] && printf '"running"' || printf 'null' )" "$( [[ "$db_health" == healthy ]] && printf '"healthy"' || printf 'null' )" \
  "$( [[ -z "$db_ports" ]] && printf false || printf true )" "$(json_array_or_null "$DB_NETWORK" "$db_networks" "$DB_NETWORK")"
printf '"backendNetwork":{"name":"%s","containers":%s},' "$DB_NETWORK" "$(json_array_or_null "$DB_CONTAINER" "$backend_containers" "$DB_CONTAINER")"
printf '"caddy":{"name":"%s","state":%s,"configValidated":%s},' "$CADDY_CONTAINER" "$( [[ "$caddy_state" == running ]] && printf '"running"' || printf 'null' )" "$caddy_validated"
printf '"routeFile":{"verified":%s,"maintenanceResponse":%s,"containsReverseProxy":false,"sha256":%s}}\n' \
  "$route_verified" "$route_verified" "$( [[ "$route_sha" =~ ^[a-f0-9]{64}$ ]] && printf '"%s"' "$route_sha" || printf 'null' )"

if [[ "$ready" != true ]]; then
  printf '%s\n' "${blockers[@]}" >&2
  exit 1
fi
