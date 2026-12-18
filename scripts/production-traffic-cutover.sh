#!/usr/bin/env bash
# Maintenance and serving route gate for production releases.
set -Eeuo pipefail

MODE="${1:-}"
CHECK_PROFILE_ID=""
if [[ "$MODE" == "check" ]]; then
  [[ "$#" -eq 3 && "${2:-}" == "--profile-id" \
    && "${3:-}" =~ ^[0-9]+$ && "${3:-}" =~ [1-9] ]] || {
    echo "Usage: bash scripts/production-traffic-cutover.sh check --profile-id <positive integer>" >&2
    exit 1
  }
  CHECK_PROFILE_ID="$3"
fi
ROOT_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
cd "$ROOT_DIR"

readonly COMPOSE_FILE="docker-compose.prod.yml"
APP_CONTAINER="bodycast-app-prod"
readonly DB_CONTAINER="bodycast-db-prod"
readonly APP_HOST="${APP_HOST:?APP_HOST is required}"
CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:?CADDY_ROUTES_PATH is required}"
source "${ROOT_DIR}/scripts/production-route-path.sh"
bodycast_canonicalize_routes_path || exit 1
readonly CADDY_ROUTES_PATH
export APP_HOST CADDY_ROUTES_PATH
source "${ROOT_DIR}/scripts/production-release-marker.sh"
source "${ROOT_DIR}/scripts/deploy-main-freshness.sh"
source "${ROOT_DIR}/scripts/production-release-lock.sh"
source "${ROOT_DIR}/scripts/production-v4-recovered-release.sh"
source "${ROOT_DIR}/scripts/production-db-identity.sh"
source "${ROOT_DIR}/scripts/production-deploy-attestation.sh"

[[ "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "APP_HOST is invalid." >&2; exit 1; }
[[ "$MODE" == "maintenance" || "$MODE" == "check" || "$MODE" == "v3-postflight" || "$MODE" == "full-history-recalculate" || "$MODE" == "serve" || "$MODE" == "migration-free-serving" ]] || {
  echo "Usage: APP_HOST=... CADDY_ROUTES_PATH=... bash scripts/production-traffic-cutover.sh maintenance|check --profile-id <positive integer>|v3-postflight|full-history-recalculate|serve|migration-free-serving" >&2
  exit 1
}

bodycast_acquire_production_release_lock
source "${ROOT_DIR}/scripts/production-route-primitives.sh"

blue_green_serving="${BODYCAST_BLUE_GREEN_SERVING:-0}"
schema_change_blue_green="${BODYCAST_SCHEMA_CHANGE_BLUE_GREEN:-0}"
schema_change_maintenance_marker=""
[[ "$schema_change_blue_green" == "0" || "$schema_change_blue_green" == "1" ]] || {
  echo "BODYCAST_SCHEMA_CHANGE_BLUE_GREEN must be 0 or 1." >&2; exit 1;
}
previous_upstream="bodycast-app-prod"
candidate_upstream="bodycast-app-prod"
previous_container="bodycast-app-prod"
candidate_container="bodycast-app-prod"
candidate_image="bodycast-app:latest"
if [[ "$blue_green_serving" == "1" ]]; then
  previous_upstream="${BODYCAST_PREVIOUS_APP_UPSTREAM:-}"
  candidate_upstream="${BODYCAST_CANDIDATE_APP_UPSTREAM:-}"
  case "$previous_upstream:$candidate_upstream" in
    bodycast-app-prod:bodycast-app-candidate)
      previous_container="bodycast-app-prod"
      candidate_container="bodycast-app-candidate"
      candidate_image="bodycast-app-candidate:latest"
      ;;
    bodycast-app-candidate:bodycast-app-prod)
      previous_container="bodycast-app-candidate"
      candidate_container="bodycast-app-prod"
      candidate_image="bodycast-app:latest"
      ;;
    *)
      echo "Blue-green cutover requires two distinct approved BodyCast app slots." >&2
      exit 1
      ;;
  esac
  APP_CONTAINER="$candidate_container"
fi

if [[ "$blue_green_serving" == "1" ]]; then
  if [[ "$schema_change_blue_green" == "1" ]]; then
    [[ "$MODE" == "migration-free-serving" && "${BODYCAST_MIGRATION_FREE_SERVE:-0}" == "1" ]] || {
      echo "Schema-change blue-green requires the exact migration-free candidate handoff." >&2; exit 1;
    }
    schema_prior_slot="$(bodycast_captured_prior_slot)" || exit 1
    if [[ "$schema_prior_slot" == "bodycast-app-prod" ]]; then
      previous_upstream="bodycast-app-prod"
      candidate_upstream="bodycast-app-candidate"
      candidate_image="bodycast-app-candidate:latest"
    else
      previous_upstream="bodycast-app-candidate"
      candidate_upstream="bodycast-app-prod"
      candidate_image="bodycast-app:latest"
    fi
    previous_container="$previous_upstream"
    candidate_container="$candidate_upstream"
    APP_CONTAINER="$candidate_container"
    bodycast_verify_exact_maintenance_route || exit 1
    schema_change_maintenance_marker="$(bodycast_maintenance_marker_from_route)" || exit 1
    bodycast_probe_public_maintenance "$schema_change_maintenance_marker" || exit 1
  else
    loaded_previous_upstream="$(bodycast_current_serving_upstream)" || exit 1
    [[ "$loaded_previous_upstream" == "$previous_upstream" ]] || {
      echo "The authorized previous upstream differs from the exact loaded Caddy route." >&2
      exit 1
    }
  fi
fi

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

require_ready_release_marker() {
  local marker_status app_release_sha
  # Read the marker so BODYCAST_MARKER_* is set for the serve path. The app-ready state requirement is removed.
  if read_bodycast_release_marker; then
    marker_status=0
  else
    marker_status=$?
  fi
  [[ "$marker_status" -eq 0 ]] || {
    echo "A readable release marker is required for this rollout step." >&2
    return 1
  }
  # Unfinished marker states are never served, whatever the release shape.
  case "${BODYCAST_MARKER_STATE:-}" in
    ddl-starting|ddl-started|v4-ready)
      echo "The release marker is unfinished (${BODYCAST_MARKER_STATE}); serving is blocked." >&2
      return 1
      ;;
  esac
  app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")"
  [[ "$app_release_sha" == "$expected_release_sha" ]] || {
    echo "Running app SHA differs from the selected release." >&2
    return 1
  }
  [[ "$(docker inspect --format '{{with index .State "Health"}}{{.Status}}{{else}}{{.State.Status}}{{end}}' "$APP_CONTAINER")" == "healthy" ]] || {
    echo "The exact-SHA app is not healthy." >&2
    return 1
  }
}

# A stopped container keeps its network setting, and the writer drain counts a setting as a live member. Detach the
# stopped worker from PostgreSQL the same way the Training drain does, so maintenance sees only approved live clients.
detach_stopped_maintenance_worker() {
  local names worker_networks
  if ! names="$(docker ps --all --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}')"; then
    echo "The fixed worker listing failed; detaching it cannot be confirmed." >&2
    return 1
  fi
  [[ -n "$names" ]] || return 0
  worker_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' bodycast-app-worker-prod \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  if [[ ",$worker_networks," == *",bodycast-backend-prod,"* ]]; then
    docker network disconnect bodycast-backend-prod bodycast-app-worker-prod >/dev/null || return 1
  fi
  worker_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' bodycast-app-worker-prod \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  [[ ",$worker_networks," != *",bodycast-backend-prod,"* ]] || {
    echo "The background worker remains connected to PostgreSQL after stop; maintenance is blocked." >&2; return 1;
  }
}

stop_old_app() {
  local existing_app app_state app_restart remaining_app stop_failed=0
  if ! existing_app="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')"; then
    echo "Docker app listing failed; app presence is UNKNOWN, not absent." >&2
    return 1
  fi
  if [[ -n "$existing_app" ]]; then
    [[ "$existing_app" == "$APP_CONTAINER" ]] || { echo "App container identity is ambiguous." >&2; return 1; }
    bodycast_blue_green_slot_values "$APP_CONTAINER" || { echo "The serving app slot is not approved." >&2; return 1; }
    if ! docker update --restart=no "$APP_CONTAINER" >/dev/null; then stop_failed=1; fi
    if ! docker compose "${BODYCAST_SLOT_COMPOSE_FILES[@]}" stop "$BODYCAST_SLOT_SERVICE" >/dev/null 2>&1; then stop_failed=1; fi
    # Attempt a direct stop even if the Compose operation failed. This path is
    # also be used if Caddy retained its prior active config.
    if ! docker stop --time 0 "$APP_CONTAINER" >/dev/null 2>&1; then stop_failed=1; fi
    if ! app_state="$(docker inspect --format '{{.State.Status}}' "$APP_CONTAINER")"; then
      app_state="UNKNOWN"
      echo "Docker app state inspection failed; app state is UNKNOWN." >&2
      stop_failed=1
    fi
    if ! app_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER")"; then
      app_restart="UNKNOWN"
      echo "Docker restart-policy inspection failed; restart policy is UNKNOWN." >&2
      stop_failed=1
    fi
    if [[ "$app_state" == "exited" && "$app_restart" == "no" ]]; then
      if ! docker compose "${BODYCAST_SLOT_COMPOSE_FILES[@]}" rm --force "$BODYCAST_SLOT_SERVICE" >/dev/null 2>&1; then stop_failed=1; fi
    else
      echo "Old BodyCast app did not stop with automatic restart disabled." >&2
      stop_failed=1
    fi
  fi
  if ! docker info >/dev/null 2>&1; then stop_failed=1; fi
  if ! remaining_app="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')"; then
    echo "Final Docker app listing failed; app presence is UNKNOWN, not absent." >&2
    return 1
  fi
  if [[ -n "$remaining_app" ]]; then
    echo "Old BodyCast app container still exists and could be manually restarted." >&2
    stop_failed=1
  fi
  [[ "$stop_failed" -eq 0 ]]
}

publish_maintenance_route() {
  local temporary marker reload_failed=false
  marker="$(bodycast_new_maintenance_marker)"
  bodycast_stage_maintenance_route_config "$marker" || return 1
  temporary="$BODYCAST_ROUTE_STAGE_PATH"
  if ! bodycast_publish_staged_route "$temporary"; then
    rm -f -- "$temporary"
    echo "Maintenance route replacement failed." >&2
    return 1
  fi
  if [[ "${BODYCAST_PRESERVE_PRIOR_APP:-0}" == "1" ]]; then
    # Caddy reload gracefully drains requests from the retired route. Bound the
    # wait so a long-lived connection leaves the release safely in maintenance
    # with the old app still connected; never detach PostgreSQL on timeout.
    if ! timeout -k 5s 90s docker exec gymbeam-caddy caddy reload \
      --address unix//run/caddy-admin/admin.sock \
      --config /etc/caddy/Caddyfile; then
      echo "Caddy did not complete its bounded graceful maintenance drain; the prior app remains attached and migrations are blocked." >&2
      return 1
    fi
  elif ! docker exec gymbeam-caddy caddy reload \
    --address unix//run/caddy-admin/admin.sock \
    --config /etc/caddy/Caddyfile; then
    reload_failed=true
  fi
  if ! bodycast_probe_public_maintenance "$marker"; then
    echo "Maintenance was not externally confirmed; the app was not stopped." >&2
    return 1
  fi
  if [[ "$reload_failed" == "true" ]]; then
    echo "Caddy reload failed, but the exact public maintenance response confirms traffic is closed." >&2
  fi
}

capture_pre_ddl_previous_release() {
  [[ "${BODYCAST_CAPTURE_PRE_DDL_RELEASE:-0}" == "1" ]] || return 0
  local target_sha preflight_result_path existing_app capture_text provenance_kind previous_sha previous_image_id previous_container_id previous_health previous_runtime_digest pinned_id
  local record_path record_tmp git_dir existing_image_pin existing_image_id existing_schema normalized_existing_capture existing_capture=false
  local -a capture_args
  preflight_result_path="${1:-}"
  [[ "$#" -le 1 && ( -z "$preflight_result_path" || ( "$preflight_result_path" == /* && -f "$preflight_result_path" && ! -L "$preflight_result_path" ) ) ]] || {
    echo "Pre-maintenance evidence path is not a private regular file." >&2; return 1;
  }
  target_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
  [[ "$target_sha" =~ ^[a-f0-9]{40}$ ]] || { echo "Pre-DDL recovery capture requires the exact target SHA." >&2; return 1; }
  git_dir="$(git rev-parse --absolute-git-dir)"
  record_path="$git_dir/bodycast-production-pre-ddl-release"
  existing_app="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')"
  [[ "$existing_app" == "$APP_CONTAINER" ]] || { echo "A healthy prior app is required for recoverable migration preflight." >&2; return 1; }
  if [[ -e "$record_path" || -L "$record_path" ]]; then
    existing_capture=true
    [[ -f "$record_path" && ! -L "$record_path" ]] || { echo "The existing pre-DDL recovery capture is not a regular file." >&2; return 1; }
    if ! node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" --verify-record < "$record_path" >/dev/null; then
      echo "The existing pre-DDL recovery capture is invalid and was preserved for review." >&2
      return 1
    fi
    existing_schema="$(sed -n 's/^schemaVersion=//p' "$record_path")"
    existing_image_id="$(sed -n 's/^previousImageId=//p' "$record_path")"
    case "$existing_schema" in
      2) existing_image_pin="bodycast-app:rollback" ;;
      3) existing_image_pin="$(sed -n 's/^previousImagePin=//p' "$record_path")" ;;
      *) echo "The existing pre-DDL recovery capture has an unsupported schema." >&2; return 1 ;;
    esac
    pinned_id="$(docker image inspect --format '{{.Id}}' "$existing_image_pin" 2>/dev/null || true)"
    [[ "$pinned_id" == "$existing_image_id" ]] || {
      echo "The existing pre-DDL recovery image pin does not match its captured image; the capture was preserved." >&2
      return 1
    }
    capture_args=(capture "$target_sha")
    [[ "$existing_schema" != "3" ]] || capture_args+=("$existing_image_pin")
  else
    capture_args=(capture "$target_sha")
  fi
  [[ -z "$preflight_result_path" ]] || capture_args+=(--pre-maintenance-result "$preflight_result_path")
  if ! capture_text="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" "${capture_args[@]}")"; then
    echo "The prior app image/runtime or read-only database migration/schema/data snapshot could not be verified." >&2
    return 1
  fi
  if [[ "$existing_capture" == "true" ]]; then
    previous_container_id="$(printf '%s\n' "$capture_text" | sed -n 's/^previousContainerId=//p')"
    normalized_existing_capture="$(sed -E \
      -e "s/^previousContainerId=[a-f0-9]{64}$/previousContainerId=$previous_container_id/" \
      "$record_path")"
    [[ "$normalized_existing_capture" == "$capture_text" ]] || {
      local -a differing_fields=() unsafe_fields=() capture_args
      local field stored_value live_value refresh_run_id refresh_attempt new_image_pin archive_path
      while IFS='=' read -r field stored_value; do
        [[ "$field" == "targetSha" || "$field" == "previousContainerId" ]] && continue
        live_value="$(printf '%s\n' "$capture_text" | sed -n "s/^${field}=//p")"
        [[ "$stored_value" == "$live_value" ]] || differing_fields+=("$field")
      done < "$record_path"
      for field in "${differing_fields[@]}"; do
        case "$field" in
          provenanceKind|previousSha|previousImageId|previousRuntimeConfigDigest|preDdlMigrationHistoryDigest|preDdlSchemaInventoryDigest|preDdlDatabaseCompatibilityDigest) ;;
          preDdlDatabaseIdentityDigest)
            # A capture for an earlier target can retain a previous container address.
            # Refresh only after the current snapshot verifies the same schema/history.
            [[ -n "$preflight_result_path" && "$(sed -n 's/^targetSha=//p' "$record_path")" != "$target_sha" \
              && "$(sed -n 's/^preDdlMigrationHistoryDigest=//p' "$record_path")" == "$(printf '%s\n' "$capture_text" | sed -n 's/^preDdlMigrationHistoryDigest=//p')" \
              && "$(sed -n 's/^preDdlSchemaInventoryDigest=//p' "$record_path")" == "$(printf '%s\n' "$capture_text" | sed -n 's/^preDdlSchemaInventoryDigest=//p')" ]] || unsafe_fields+=("$field")
            ;;
          schemaVersion) [[ "$existing_schema" == "2" ]] || unsafe_fields+=("$field") ;;
          *) unsafe_fields+=("$field") ;;
        esac
      done
      if [[ ${#unsafe_fields[@]} -gt 0 ]]; then
        printf 'The existing pre-DDL recovery capture differs in non-refreshable fields (fields: %s); it was preserved.\n' \
          "${unsafe_fields[*]}" >&2
        return 1
      fi
      refresh_run_id="${BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ID:-}"
      refresh_attempt="${BODYCAST_PRE_DDL_CAPTURE_CURRENT_RUN_ATTEMPT:-}"
      [[ "$refresh_run_id" =~ ^[1-9][0-9]*$ && "$refresh_attempt" =~ ^[1-9][0-9]*$ ]] || {
        echo "Refreshing stale pre-DDL capture requires the current protected workflow attempt identity." >&2
        return 1
      }
      new_image_pin="bodycast-app:rollback-preflight-$refresh_run_id-$refresh_attempt"
      archive_path="$git_dir/bodycast-production-pre-ddl-release.archive-$target_sha-$refresh_run_id-$refresh_attempt"
      if docker image inspect --format '{{.Id}}' "$new_image_pin" >/dev/null 2>&1 \
        || [[ -e "$archive_path" || -L "$archive_path" ]]; then
        echo "The attempt-bound recovery image pin or preserved capture archive already exists." >&2
        return 1
      fi
      capture_args=(capture "$target_sha" "$new_image_pin")
      [[ -z "$preflight_result_path" ]] || capture_args+=(--pre-maintenance-result "$preflight_result_path")
      if ! capture_text="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" "${capture_args[@]}")"; then
        echo "Fresh prior-app provenance could not be verified against the read-only pre-maintenance snapshot." >&2
        return 1
      fi
      previous_image_id="$(printf '%s\n' "$capture_text" | sed -n 's/^previousImageId=//p')"
      [[ "$previous_image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || {
        echo "Fresh prior-app image identity is invalid; the existing capture was preserved." >&2
        return 1
      }
      if ! docker image tag "$previous_image_id" "$new_image_pin"; then
        echo "Could not create the attempt-bound prior-app image pin; the existing capture was preserved." >&2
        return 1
      fi
      if ! pinned_id="$(docker image inspect --format '{{.Id}}' "$new_image_pin")"; then
        echo "Could not verify the attempt-bound prior-app image pin; the existing capture was preserved." >&2
        return 1
      fi
      [[ "$pinned_id" == "$previous_image_id" ]] || {
        echo "Fresh prior-app image pin does not match the captured immutable image." >&2
        return 1
      }
      if ! ln -- "$record_path" "$archive_path"; then
        echo "Could not preserve the previous recovery capture; the canonical capture was left unchanged." >&2
        return 1
      fi
      if ! sync -f "$archive_path"; then
        echo "Could not durably sync the previous recovery capture archive; migration remains blocked." >&2
        return 1
      fi
      echo "Refreshed stale pre-DDL capture from the healthy current app and exact read-only database snapshot; prior capture retained in the Git metadata archive."
    }
  fi
  provenance_kind="$(printf '%s\n' "$capture_text" | sed -n 's/^provenanceKind=//p')"
  previous_sha="$(printf '%s\n' "$capture_text" | sed -n 's/^previousSha=//p')"
  previous_image_id="$(printf '%s\n' "$capture_text" | sed -n 's/^previousImageId=//p')"
  previous_container_id="$(printf '%s\n' "$capture_text" | sed -n 's/^previousContainerId=//p')"
  previous_health="$(printf '%s\n' "$capture_text" | sed -n 's/^previousHealth=//p')"
  previous_runtime_digest="$(printf '%s\n' "$capture_text" | sed -n 's/^previousRuntimeConfigDigest=//p')"
  [[ "$provenance_kind" == "release-sha-v1" && "$previous_sha" =~ ^[a-f0-9]{40}$ \
    || "$provenance_kind" =~ ^legacy-(unlabeled|cutback-receipt)-v1$ && "$previous_sha" == "unavailable" ]] || {
    echo "The previous app does not satisfy a supported versioned provenance contract." >&2
    return 1
  }
  [[ "$previous_image_id" =~ ^sha256:[a-f0-9]{64}$ && "$previous_container_id" =~ ^[a-f0-9]{64}$ \
    && "$previous_health" == "healthy" && "$previous_runtime_digest" =~ ^[a-f0-9]{64}$ ]] || {
    echo "The prior app immutable image/container, health, or runtime identity is invalid." >&2
    return 1
  }
  if [[ "$existing_capture" == "false" ]]; then
    if docker image inspect --format '{{.Id}}' bodycast-app:rollback >/dev/null 2>&1; then
      echo "A previous-app image pin already exists without its recovery capture." >&2
      return 1
    fi
    docker image tag "$previous_image_id" bodycast-app:rollback || {
      echo "Could not pin the immutable prior-app image." >&2; return 1;
    }
    pinned_id="$(docker image inspect --format '{{.Id}}' bodycast-app:rollback)" || {
      echo "Could not verify the immutable prior-app image pin." >&2; return 1;
    }
    [[ "$pinned_id" == "$previous_image_id" ]] || { echo "Prior-app image pin does not match the captured immutable image." >&2; return 1; }
  fi
  record_tmp="$(mktemp "$git_dir/bodycast-production-pre-ddl-release.new.XXXXXX")" || {
    echo "Could not create a temporary recovery capture file." >&2; return 1;
  }
  trap 'rm -f -- "$record_tmp"' RETURN
  chmod 600 "$record_tmp" || { echo "Could not secure the temporary recovery capture file." >&2; return 1; }
  printf '%s\n' "$capture_text" > "$record_tmp" || { echo "Could not write the recovery capture." >&2; return 1; }
  sync -f "$record_tmp" || { echo "Could not durably sync the recovery capture." >&2; return 1; }
  if [[ "$existing_capture" == "true" ]]; then
    mv -f -- "$record_tmp" "$record_path" || { echo "Could not atomically update the recovery capture." >&2; return 1; }
  else
    ln -- "$record_tmp" "$record_path" || { echo "Could not publish the recovery capture." >&2; return 1; }
  fi
  rm -f -- "$record_tmp" || { echo "Could not remove the temporary recovery capture link." >&2; return 1; }
  sync -f "$git_dir" || { echo "Could not durably sync the recovery capture directory." >&2; return 1; }
  trap - RETURN
  echo "Captured versioned prior-app provenance and read-only pre-DDL database compatibility digests for manual cutback."
}

publish_candidate_route() {
  local temporary marker reload_failed=false reload_unknown=false route_file maintenance_backup marker_status require_absent_marker
  local expected_marker_sha="${1:-}" expected_marker_digest="${2:-}" expected_marker_state="${3:-v4-ready}"
  local staged_route="${4:-}" main_sha_already_refreshed="${5:-false}"
  local fence_pid="${6:-}" defer_fence_finalize="${7:-false}"
  require_absent_marker="${8:-false}"
  marker="$(bodycast_maintenance_marker_from_route)" || return 1
  bodycast_verify_exact_maintenance_route || return 1
  if [[ -n "$staged_route" ]]; then
    [[ "$staged_route" == "${BODYCAST_ROUTE_STAGE_PATH:-}" && -f "$staged_route" && ! -L "$staged_route" ]] || {
      echo "Prevalidated serving route staging path changed before publication." >&2
      return 1
    }
    temporary="$staged_route"
  else
    bodycast_stage_serving_route_config || return 1
    temporary="$BODYCAST_ROUTE_STAGE_PATH"
  fi
  bodycast_probe_public_maintenance "$marker" || { rm -f -- "$temporary"; return 1; }
  # Staged bytes are validated before the final canonical-main check. No route
  # mutation occurs unless this mode's required exact SHA remains current.
  if [[ "$main_sha_already_refreshed" == "true" ]]; then
    local cached_main_sha
    cached_main_sha="$(git rev-parse --verify 'refs/remotes/origin/main^{commit}')" || {
      rm -f -- "$temporary"
      echo "Canonical origin/main is unavailable after its bounded refresh." >&2
      return 1
    }
    if [[ "$cached_main_sha" != "$expected_release_sha" ]]; then
      rm -f -- "$temporary"
      echo "Refusing stale release SHA before route publication." >&2
      return 1
    fi
  elif ! bodycast_assert_current_main_sha "$expected_release_sha"; then
    rm -f -- "$temporary"
    return 1
  fi
  if ! bodycast_assert_safe_routes_location; then
    rm -f -- "$temporary"
    return 1
  fi
  route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
  if [[ "$require_absent_marker" == "true" ]]; then
    if read_bodycast_release_marker; then
      rm -f -- "$temporary"
      echo "A production release marker appeared before the recovered-V4 route commit." >&2
      return 1
    else
      marker_status=$?
    fi
    [[ "$marker_status" -eq 1 ]] || {
      rm -f -- "$temporary"
      echo "Production release marker state is unreadable before recovered-V4 route commit." >&2
      return 1
    }
  elif [[ -n "$expected_marker_sha$expected_marker_digest" ]]; then
    [[ -n "$expected_marker_sha" && -n "$expected_marker_digest" ]] || {
      rm -f -- "$temporary"
      echo "Route resume marker compare is incomplete." >&2
      return 1
    }
    assert_bodycast_release_marker_matches "$expected_marker_sha" "$expected_marker_state" "$expected_marker_digest" || {
      rm -f -- "$temporary"
      return 1
    }
    marker_status=0
  else
    if read_bodycast_release_marker; then marker_status=0; else marker_status=$?; fi
    [[ "$marker_status" -eq 0 || "$marker_status" -eq 1 ]] || {
      rm -f -- "$temporary"
      echo "Production release marker is unreadable before route publication." >&2
      return 1
    }
  fi
  maintenance_backup="$(mktemp "$(dirname "$route_file")/.bodycast-maintenance-backup.XXXXXX")" || {
    rm -f -- "$temporary"
    return 1
  }
  if ! cp -- "$route_file" "$maintenance_backup" || ! chmod 0644 "$maintenance_backup" \
    || ! sync -f "$maintenance_backup" || ! sync -f "$(dirname "$route_file")"; then
    rm -f -- "$temporary" "$maintenance_backup"
    echo "Maintenance-route recovery copy could not be made durable before publication." >&2
    return 1
  fi
  if [[ -n "$fence_pid" ]] && ! kill -0 "$fence_pid" 2>/dev/null; then
    rm -f -- "$temporary" "$maintenance_backup"
    echo "Unified V4 database fence exited before the atomic route swap." >&2
    return 1
  fi
  # Recheck the externally visible maintenance response immediately before
  # the first serving effect. The earlier probe may be separated from this
  # point by the bounded canonical-main refresh and durable backup write.
  if ! bodycast_probe_public_maintenance "$marker"; then
    rm -f -- "$temporary" "$maintenance_backup"
    echo "Maintenance 503 was not confirmed immediately before route publication." >&2
    return 1
  fi
  if ! bodycast_publish_staged_route "$temporary"; then
    rm -f -- "$temporary"
    rm -f -- "$maintenance_backup"
    echo "Serving-route replacement failed before serving commit." >&2
    return 1
  fi
  if ! sync -f "$(dirname "$route_file")"; then
    reload_failed=true
    echo "Serving route rename could not be durably synchronized." >&2
  fi
  # The live rename is the first possible serving effect. Training keeps a
  # durable maintenance-route backup until its route and marker postconditions pass.
  SERVING_COMMIT_OCCURRED=true
  set +e
  if [[ "$reload_failed" == "false" ]]; then
    if [[ -n "$fence_pid" ]] && ! kill -0 "$fence_pid" 2>/dev/null; then
      reload_failed=true
      echo "Unified V4 database fence exited during the route transition." >&2
    elif ! timeout 8s docker exec gymbeam-caddy caddy reload \
      --address unix//run/caddy-admin/admin.sock \
      --config /etc/caddy/Caddyfile; then
      reload_failed=true
      reload_unknown=true
      echo "Caddy serving reload returned a non-success status; its server-side completion is unknown." >&2
    fi
  fi
  if [[ "$reload_failed" == "false" ]] && ! bodycast_probe_public_candidate_observational; then
    reload_failed=true
    echo "POST-COMMIT VERIFICATION FAILED: candidate health probe failed." >&2
  fi
  if [[ "$reload_failed" == "false" && -n "$fence_pid" ]] && ! kill -0 "$fence_pid" 2>/dev/null; then
    reload_failed=true
    echo "Unified V4 database fence exited before route verification completed." >&2
  fi
  if [[ "$reload_failed" == "false" && "$marker_status" -eq 0 && "$defer_fence_finalize" != "true" ]]; then
    if [[ -n "$expected_marker_sha" ]]; then
      clear_bodycast_release_marker "$expected_marker_sha" "$expected_marker_state" "$expected_marker_digest" || reload_failed=true
    else
      clear_bodycast_release_marker || reload_failed=true
    fi
  fi
  if [[ "$reload_failed" == "true" ]]; then
    set -e
    if [[ "$defer_fence_finalize" == "true" ]]; then
      BODYCAST_TRAINING_MAINTENANCE_BACKUP="$maintenance_backup"
      if [[ "$reload_unknown" == "true" ]]; then
        contain_ambiguous_training_reload "$maintenance_backup" || true
      else
        restore_training_maintenance_after_fence_failure || true
      fi
      echo "Training serving did not finalize; the release marker is retained. Follow the route recovery status above before any further action." >&2
      return 1
    fi
    local recovery_route
    recovery_route="$(mktemp "$(dirname "$route_file")/.bodycast-maintenance-recovery.XXXXXX")" || recovery_route=""
    if [[ -n "$recovery_route" ]] && cp -- "$maintenance_backup" "$recovery_route" \
      && chmod 0644 "$recovery_route" && mv -f -- "$recovery_route" "$route_file"; then
      if ! timeout 8s docker exec gymbeam-caddy caddy reload \
        --address unix//run/caddy-admin/admin.sock \
        --config /etc/caddy/Caddyfile; then
        echo "ROUTE RECOVERY WARNING: maintenance config was restored on disk but Caddy reload failed." >&2
      fi
      if ! bodycast_probe_public_maintenance "$marker"; then
        echo "ROUTE RECOVERY UNRESOLVED: public maintenance 503 could not be confirmed after rollback; serving state requires operator inspection. Backup retained at $maintenance_backup." >&2
      else
        SERVING_COMMIT_OCCURRED=false
        rm -f -- "$maintenance_backup"
        BODYCAST_TRAINING_MAINTENANCE_BACKUP=""
      fi
    else
      [[ -z "$recovery_route" ]] || rm -f -- "$recovery_route"
      echo "ROUTE RECOVERY FAILURE: could not restore maintenance config; release marker is retained." >&2
    fi
    echo "Serving-route verification failed; maintenance marker is retained for safe recovery." >&2
    return 1
  fi
  set -e
  if [[ "$defer_fence_finalize" == "true" ]]; then
    BODYCAST_TRAINING_MAINTENANCE_BACKUP="$maintenance_backup"
  elif ! rm -f -- "$maintenance_backup"; then
    echo "POST-COMMIT CLEANUP WARNING: maintenance backup remains at $maintenance_backup." >&2
  fi
}

write_training_maintenance_route_from_backup() {
  local backup="$1" routes_dir route_file temporary
  bodycast_assert_safe_routes_location || return 1
  routes_dir="$CADDY_ROUTES_PATH"
  route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
  [[ "$backup" == "$routes_dir"/.bodycast-maintenance-backup.* && -f "$backup" && ! -L "$backup" ]] || {
    echo "Training maintenance backup path is unsafe or unavailable." >&2
    return 1
  }
  temporary="$(mktemp "$routes_dir/.bodycast-maintenance-recovery.XXXXXX")" || return 1
  if ! cp -- "$backup" "$temporary" || ! chmod 0644 "$temporary" || ! mv -f -- "$temporary" "$route_file"; then
    rm -f -- "$temporary"
    echo "Training maintenance route could not be atomically restored; backup retained at $backup." >&2
    return 1
  fi
  if ! sync -f "$routes_dir"; then
    echo "Training maintenance route rename did not confirm directory durability." >&2
  fi
  bodycast_maintenance_marker_from_route >/dev/null
}

contain_ambiguous_training_reload() {
  local backup="$1"
  BODYCAST_TRAINING_MAINTENANCE_BACKUP="$backup"
  if restore_training_maintenance_after_fence_failure; then
    echo "Ambiguous Caddy reload reconciled: the maintenance reload completed and the exact public 503 was confirmed. The candidate remains running; the release marker is retained." >&2
    return 0
  fi
  echo "Caddy state remains UNKNOWN; the candidate remains running, and the release marker plus route backup require operator inspection. Maintenance is not confirmed." >&2
  return 1
}

restore_training_maintenance_after_fence_failure() {
  local route_file backup routes_dir temporary maintenance_marker
  backup="${BODYCAST_TRAINING_MAINTENANCE_BACKUP:-}"
  [[ -n "$backup" ]] || {
    echo "Training route backup is missing; maintenance recovery cannot be proven." >&2
    return 1
  }
  bodycast_assert_safe_routes_location || return 1
  routes_dir="$CADDY_ROUTES_PATH"
  route_file="${CADDY_ROUTES_PATH%/}/bodycast.caddy"
  [[ "$backup" == "$routes_dir"/.bodycast-maintenance-backup.* && -f "$backup" && ! -L "$backup" ]] || {
    echo "Training maintenance backup path is unsafe or unavailable." >&2
    return 1
  }
  maintenance_marker="$(sed -n 's/^[[:space:]]*X-BodyCast-Deploy-Maintenance "\([A-Za-z0-9][A-Za-z0-9._-]*\)"[[:space:]]*$/\1/p' "$backup")"
  [[ "$maintenance_marker" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || {
    echo "Training maintenance backup does not contain a valid maintenance route marker." >&2
    return 1
  }
  write_training_maintenance_route_from_backup "$backup" || return 1
  if ! timeout 8s docker exec gymbeam-caddy caddy reload \
    --address unix//run/caddy-admin/admin.sock \
    --config /etc/caddy/Caddyfile; then
    echo "Training maintenance reload outcome is UNKNOWN; candidate remains running and marker/backup are retained. Maintenance is not confirmed." >&2
    return 1
  fi
  if ! bodycast_probe_public_maintenance "$maintenance_marker"; then
    echo "Training recovery unresolved: external maintenance 503 was not confirmed; candidate remains running and marker/backup are retained. Maintenance is not confirmed." >&2
    return 1
  fi
  SERVING_COMMIT_OCCURRED=false
  if ! rm -f -- "$backup"; then
    echo "Training maintenance is confirmed, but its extra recovery backup remains at $backup." >&2
  fi
  BODYCAST_TRAINING_MAINTENANCE_BACKUP=""
}

mark_blue_green_route_unknown() {
  bodycast_mark_route_state_unknown || echo "Automatic retry must remain blocked; unresolved route sentinel could not be confirmed." >&2
}
blue_green_route_transition_active=false
blue_green_candidate_route_stage=""
blue_green_previous_route_stage=""
blue_green_route_state_verified=false
blue_green_worker_handoff_active=false
blue_green_worker_handoff_committed=false
blue_green_worker_previous_owner_kind=""
blue_green_worker_previous_upstream=""
blue_green_worker_previous_container=""
blue_green_worker_previous_image_id=""
blue_green_worker_previous_sha=""
blue_green_worker_previous_image_ref=""
interrupt_blue_green_route_transition() {
  local exit_status="$1" route_parent
  trap '' INT TERM
  if [[ "$blue_green_route_transition_active" == "true" ]]; then
    if [[ "$blue_green_worker_handoff_active" == "true" ]]; then
      if bodycast_abort_blue_green_worker_handoff; then
        echo "Interrupted worker handoff was rolled back to the verified prior owner and route." >&2
        remove_staged_route_files "$blue_green_candidate_route_stage" "$blue_green_previous_route_stage" || {
          mark_blue_green_route_unknown || true
          exit 75
        }
        finish_blue_green_route_transition
        exit "$exit_status"
      else
        echo "Interrupted worker handoff remains unresolved; owner/route evidence is retained without automatic route reconciliation." >&2
        exit 75
      fi
    fi
    if [[ "$blue_green_worker_handoff_committed" == "true" ]]; then
      if remove_staged_route_files "$blue_green_previous_route_stage"; then
        echo "Interrupted after verified worker handoff; keeping the matching candidate route and owner." >&2
        finish_blue_green_route_transition
        exit "$exit_status"
      fi
      blue_green_worker_handoff_committed=false
      blue_green_worker_handoff_active=true
      if bodycast_abort_blue_green_worker_handoff; then
        echo "Interrupted handoff cleanup failed; the previous owner and matching route were restored." >&2
      else
        echo "Interrupted handoff cleanup and rollback could not be confirmed; route evidence is retained without automatic reconciliation." >&2
      fi
      exit 75
    fi
    route_parent="$(dirname "$CADDY_ROUTES_PATH")"
    if [[ "$blue_green_candidate_route_stage" == "$route_parent"/.bodycast-route-stage.* \
      && -f "$blue_green_candidate_route_stage" && ! -L "$blue_green_candidate_route_stage" ]]; then
      rm -f -- "$blue_green_candidate_route_stage" || \
        echo "Interrupted candidate route staging file remains; exact prior-route recovery stays fail-closed." >&2
    fi
    if [[ "$blue_green_route_state_verified" == "true" \
      && ! -e "$blue_green_previous_route_stage" && ! -L "$blue_green_previous_route_stage" ]]; then
      echo "Signal arrived after the exact serving route was verified and its rollback stage was cleared." >&2
    else
      mark_blue_green_route_unknown || true
    fi
  fi
  exit "$exit_status"
}
finish_blue_green_route_transition() {
  blue_green_route_transition_active=false
  trap - INT TERM
  blue_green_candidate_route_stage=""
  blue_green_previous_route_stage=""
  blue_green_route_state_verified=false
  blue_green_worker_handoff_committed=false
}
load_schema_change_previous_app_identity() {
  local git_dir capture fields
  git_dir="$(git rev-parse --absolute-git-dir)" || return 1
  capture="$git_dir/bodycast-production-pre-ddl-release"
  [[ -f "$capture" && ! -L "$capture" ]] || { echo "The exact captured prior-app provenance is unavailable." >&2; return 1; }
  read_bodycast_release_marker || return 1
  fields="$(BODYCAST_EXPECTED_CANDIDATE_SHA="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}" \
    BODYCAST_SCHEMA_MARKER_VERSION="$BODYCAST_MARKER_SCHEMA_VERSION" \
    BODYCAST_SCHEMA_MARKER_MANIFEST="$BODYCAST_MARKER_MANIFEST_ID" \
    BODYCAST_SCHEMA_MARKER_RELEASE_SHA="$BODYCAST_MARKER_RELEASE_SHA" \
    BODYCAST_SCHEMA_MARKER_MIGRATION_ORIGIN_SHA="$BODYCAST_MARKER_MIGRATION_ORIGIN_SHA" \
    BODYCAST_SCHEMA_CAPTURE_TARGET_SHA="${BODYCAST_SCHEMA_CAPTURE_TARGET_SHA:-}" \
    BODYCAST_SCHEMA_MARKER_STATE="$BODYCAST_MARKER_STATE" node --input-type=module -e '
    import { readPreviousAppProvenanceFromStdin, verifyPreviousAppProvenanceForSchemaHandoff } from "./scripts/production-previous-app-provenance.mjs";
    const record = await readPreviousAppProvenanceFromStdin();
    verifyPreviousAppProvenanceForSchemaHandoff(record, {
      candidateSha: process.env.BODYCAST_EXPECTED_CANDIDATE_SHA,
      captureTargetSha: process.env.BODYCAST_SCHEMA_CAPTURE_TARGET_SHA,
      marker: {
        schemaVersion: Number(process.env.BODYCAST_SCHEMA_MARKER_VERSION),
        manifestId: process.env.BODYCAST_SCHEMA_MARKER_MANIFEST,
        releaseSha: process.env.BODYCAST_SCHEMA_MARKER_RELEASE_SHA,
        migrationOriginSha: process.env.BODYCAST_SCHEMA_MARKER_MIGRATION_ORIGIN_SHA,
        state: process.env.BODYCAST_SCHEMA_MARKER_STATE,
      },
    });
    if (!record || record.previousHealth !== "healthy"
      || !/^[a-f0-9]{64}$/.test(record.previousContainerId ?? "")
      || !/^sha256:[a-f0-9]{64}$/.test(record.previousImageId ?? "")
      || !/^[a-f0-9]{40}$/.test(record.previousSha ?? "")) throw new Error("Captured prior-app identity is incomplete or bound to another release.");
    process.stdout.write([record.previousContainerId, record.previousImageId, record.previousSha, record.previousHealth].join("\n"));
  ' < "$capture")" || {
    echo "The exact captured prior-app provenance could not be verified for schema handoff." >&2; return 1;
  }
  mapfile -t fields <<< "$fields"
  [[ "${#fields[@]}" -eq 4 ]] || { echo "The verified prior-app identity fields are incomplete." >&2; return 1; }
  BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID="${fields[0]}"
  BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID="${fields[1]}"
  BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA="${fields[2]}"
  BODYCAST_EXPECTED_ISOLATED_APP_HEALTH="${fields[3]}"
  export BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID
  export BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA BODYCAST_EXPECTED_ISOLATED_APP_HEALTH
}

assert_schema_change_previous_app_isolated() {
  local identity networks app_id image_id release_sha state health restart
  load_schema_change_previous_app_identity || return 1
  identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' "$previous_container")" || return 1
  IFS='|' read -r app_id image_id release_sha state health restart <<< "$identity"
  [[ "$app_id" == "$BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID" \
    && "$image_id" == "$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID" \
    && "$release_sha" == "$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA" \
    && "$state" == "running" && "$restart" == "unless-stopped" \
    && "$health" =~ ^(healthy|unhealthy|starting|none)$ ]] || {
    echo "The exact old app is not the captured still-running pre-DDL container." >&2; return 1;
  }
  networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$previous_container" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  [[ ",$networks," != *",bodycast-backend-prod,"* ]] || {
    echo "The old app is still attached to PostgreSQL after DDL; it cannot be retained as a rollback target." >&2; return 1;
  }
  if [[ "${BODYCAST_SCHEMA_REQUIRE_MAINTENANCE_ROUTE:-1}" == "1" ]]; then
    bodycast_verify_exact_maintenance_route || return 1
    bodycast_probe_public_maintenance "$schema_change_maintenance_marker"
  fi
}

stop_schema_change_previous_app_after_commit() {
  local identity current_networks state restart
  BODYCAST_SCHEMA_REQUIRE_MAINTENANCE_ROUTE=0 assert_schema_change_previous_app_isolated || return 1
  bodycast_verify_exact_serving_route "$candidate_upstream" || return 1
  bodycast_probe_public_candidate_observational || return 1
  identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}' "$previous_container")" || return 1
  [[ "$identity" == "$BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID|$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID|$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA" ]] || return 1
  current_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$previous_container" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  [[ ",$current_networks," != *",bodycast-backend-prod,"* ]] || return 1
  docker update --restart=no "$previous_container" >/dev/null || return 1
  docker stop --time 10 "$previous_container" >/dev/null || return 1
  state="$(docker inspect --format '{{.State.Status}}' "$previous_container")" || return 1
  restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$previous_container")" || return 1
  [[ "$state" == "exited" && "$restart" == "no" ]] || return 1
  docker rm "$previous_container" >/dev/null || return 1
  [[ -z "$(docker ps --all --filter "name=^/${previous_container}$" --format '{{.Names}}')" ]]
}
restore_blue_green_prior_route() {
  local previous_route_stage="$1" route_parent
  blue_green_route_state_verified=false
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  [[ "$previous_route_stage" == "$route_parent"/.bodycast-route-stage.* \
    && -f "$previous_route_stage" && ! -L "$previous_route_stage" ]] || {
    mark_blue_green_route_unknown
    return 1
  }
  if ! bodycast_publish_staged_route "$previous_route_stage"; then
    mark_blue_green_route_unknown
    return 1
  fi
  if ! sync -f "$CADDY_ROUTES_PATH"; then
    mark_blue_green_route_unknown
    return 1
  fi
  if ! timeout 8s docker exec gymbeam-caddy caddy reload \
    --address unix//run/caddy-admin/admin.sock \
    --config /etc/caddy/Caddyfile; then
    mark_blue_green_route_unknown
    return 1
  fi
  if [[ "$schema_change_blue_green" == "1" ]]; then
    if ! bodycast_verify_exact_maintenance_route \
      || ! bodycast_probe_public_maintenance "$schema_change_maintenance_marker"; then
      mark_blue_green_route_unknown
      return 1
    fi
  elif ! bodycast_verify_exact_serving_route "$previous_upstream" \
    || ! bodycast_probe_public_current_app; then
    mark_blue_green_route_unknown
    return 1
  fi
  SERVING_COMMIT_OCCURRED=false
  blue_green_route_state_verified=true
  if [[ "$schema_change_blue_green" == "1" ]]; then
    echo "Verified maintenance route was restored after the schema-change candidate probe failed." >&2
  else
    echo "Prior app route was restored and confirmed healthy after the candidate probe failed." >&2
  fi
}

publish_blue_green_candidate_route() {
  local candidate_route_stage="$1" previous_route_stage="$2" fence_pid="$3"
  local route_parent
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  [[ "$candidate_route_stage" == "$route_parent"/.bodycast-route-stage.* \
    && -f "$candidate_route_stage" && ! -L "$candidate_route_stage" ]] || {
    echo "Prevalidated candidate route stage is unavailable or unsafe." >&2
    return 1
  }
  bodycast_assert_slot_alias "$candidate_upstream" "$candidate_container" || {
    echo "The candidate Docker DNS alias is duplicated or belongs to a stale rollback container; route publication is blocked." >&2
    return 1
  }
  bodycast_assert_slot_alias "$previous_upstream" "$previous_container" || {
    echo "The prior app Docker DNS alias is duplicated or no longer identifies its rollback slot; route publication is blocked." >&2
    return 1
  }
  if [[ "$schema_change_blue_green" == "1" ]]; then
    bodycast_verify_exact_maintenance_route \
      && bodycast_probe_public_maintenance "$schema_change_maintenance_marker" || {
      echo "The exact public maintenance route was not confirmed immediately before schema-change candidate publication." >&2
      return 1
    }
  elif ! bodycast_verify_exact_serving_route "$previous_upstream" \
    || ! bodycast_probe_public_current_app; then
    echo "Prior app route/health was not confirmed immediately before blue-green publication." >&2
    return 1
  fi
  if [[ -n "$fence_pid" ]] && ! kill -0 "$fence_pid" 2>/dev/null; then
    echo "Unified V4 database fence exited before the blue-green route swap." >&2
    return 1
  fi
  blue_green_candidate_route_stage="$candidate_route_stage"
  blue_green_previous_route_stage="$previous_route_stage"
  blue_green_route_state_verified=false
  blue_green_route_transition_active=true
  trap 'interrupt_blue_green_route_transition 130' INT
  trap 'interrupt_blue_green_route_transition 143' TERM
  if ! bodycast_publish_staged_route "$candidate_route_stage"; then
    echo "Candidate route replacement failed before route publication." >&2
    return 1
  fi
  SERVING_COMMIT_OCCURRED=true
  if ! sync -f "$CADDY_ROUTES_PATH" \
    || ! timeout 8s docker exec gymbeam-caddy caddy reload \
      --address unix//run/caddy-admin/admin.sock \
      --config /etc/caddy/Caddyfile \
    || ! bodycast_verify_exact_serving_route "$candidate_upstream" \
    || ! bodycast_probe_public_candidate_observational; then
    echo "Candidate route/reload/health postcondition failed; restoring the previous app route." >&2
    if restore_blue_green_prior_route "$previous_route_stage"; then
      return 1
    fi
    echo "Blue-green route state is UNKNOWN; both app slots remain running and candidate cleanup is blocked." >&2
    return 75
  fi
  blue_green_route_state_verified=true
  echo "Exact candidate route and public readiness/authorization probes passed." >&2
}

bodycast_blue_green_slot_values() {
  local upstream="$1"
  case "$upstream" in
    bodycast-app-prod)
      BODYCAST_SLOT_CONTAINER=bodycast-app-prod
      BODYCAST_SLOT_SERVICE=app
      BODYCAST_SLOT_IMAGE=bodycast-app:latest
      BODYCAST_SLOT_COMPOSE_FILES=(-f "$COMPOSE_FILE")
      ;;
    bodycast-app-candidate)
      BODYCAST_SLOT_CONTAINER=bodycast-app-candidate
      BODYCAST_SLOT_SERVICE=app-candidate
      BODYCAST_SLOT_IMAGE=bodycast-app-candidate:latest
      BODYCAST_SLOT_COMPOSE_FILES=(-f "$COMPOSE_FILE" -f "$ROOT_DIR/docker-compose.candidate.prod.yml" --profile candidate)
      ;;
    *) return 1 ;;
  esac
}

bodycast_container_role() {
  local container="$1" default_role="${2:-}" env disabled_count disabled role
  env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$container")" || return 1
  disabled_count="$(printf '%s\n' "$env" | awk -F= '$1 == "BODYCAST_DISABLE_BACKGROUND_WORKERS" { count++ } END { print count + 0 }')"
  [[ "$disabled_count" -le 1 ]] || return 1
  disabled="$(printf '%s\n' "$env" | sed -n 's/^BODYCAST_DISABLE_BACKGROUND_WORKERS=//p')"
  case "$disabled" in
    1) role=web ;;
    0) role=owner ;;
    "")
      [[ "$default_role" == "owner" || "$default_role" == "web" ]] || return 1
      role="$default_role"
      ;;
    *) return 1 ;;
  esac
  printf '%s\n' "$role"
}

bodycast_assert_blue_green_container() {
  local container="$1" expected_sha="$2" expected_image_id="$3" expected_role="$4" default_role="${5:-}"
  local fields container_id image_id release_sha state health role
  fields="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}' "$container")" || return 1
  IFS='|' read -r container_id image_id release_sha state health <<< "$fields"
  [[ "$container_id" =~ ^[a-f0-9]{64}$ && "$image_id" =~ ^sha256:[a-f0-9]{64}$ \
    && "$release_sha" == "$expected_sha" && "$image_id" == "$expected_image_id" \
    && "$state" == "running" && "$health" == "healthy" ]] || return 1
  role="$(bodycast_container_role "$container" "$default_role")" || return 1
  [[ "$role" == "$expected_role" ]] || return 1
}

select_training_migration_app_slot() {
  # Every maintenance run must stop the slot that actually serves traffic. Without this, a release served from
  # bodycast-app-candidate would leave APP_CONTAINER on the absent bodycast-app-prod, and nothing would be stopped.
  [[ "$MODE" == maintenance ]] || return 0
  local upstream capture_path verified_capture captured_id captured_name
  if upstream="$(bodycast_current_serving_upstream 2>/dev/null)"; then
    APP_CONTAINER="$upstream"
    return 0
  fi
  bodycast_verify_exact_maintenance_route >/dev/null 2>&1 || {
    echo "Training migration requires the exact loaded serving slot or verified maintenance route." >&2
    return 1
  }
  capture_path="$(git rev-parse --absolute-git-dir)/bodycast-production-pre-ddl-release"
  [[ -f "$capture_path" && ! -L "$capture_path" ]] || {
    echo "Maintenance recovery requires a valid captured prior-app identity." >&2
    return 1
  }
  verified_capture="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" --verify-record < "$capture_path")" || {
    echo "Maintenance recovery requires a valid captured prior-app identity." >&2
    return 1
  }
  captured_id="$(printf '%s' "$verified_capture" | node --input-type=module -e '
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const record = JSON.parse(input);
    if (!record || record.previousHealth !== "healthy" || !/^[a-f0-9]{64}$/.test(record.previousContainerId ?? ""))
      throw new Error("Captured prior-app container ID is invalid.");
    process.stdout.write(record.previousContainerId);
  ' )" || return 1
  [[ "$captured_id" =~ ^[a-f0-9]{64}$ ]] || { echo "Captured prior-app container ID is malformed." >&2; return 1; }
  captured_name="$(docker inspect --format '{{.Name}}' "$captured_id" 2>/dev/null | sed 's#^/##')" || {
    echo "Captured prior-app container is unavailable during maintenance recovery." >&2; return 1;
  }
  [[ "$captured_name" == "bodycast-app-prod" || "$captured_name" == "bodycast-app-candidate" ]] || {
    echo "Captured prior-app ID does not resolve to an approved slot." >&2; return 1;
  }
  APP_CONTAINER="$captured_name"
}

select_training_migration_app_slot || exit 1

bodycast_wait_blue_green_container() {
  local container="$1" release_sha="$2" image_id="$3" role="$4" default_role="${5:-}" current_state attempt
  if [[ "$container" == "$APP_CONTAINER" ]]; then
    bash "$ROOT_DIR/scripts/production-app-container-health-wait.sh" "$release_sha" "$image_id" || return 1
    bodycast_assert_blue_green_container "$container" "$release_sha" "$image_id" "$role" "$default_role"
    return $?
  fi
  for ((attempt = 1; attempt <= 30; attempt += 1)); do
    bodycast_assert_blue_green_container "$container" "$release_sha" "$image_id" "$role" "$default_role" && return 0
    current_state="$(docker inspect --format '{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}' "$container" 2>/dev/null)" || return 1
    [[ "$current_state" == "running|starting" || "$current_state" == "running|unhealthy" ]] \
      && [[ "$attempt" -lt 30 ]] || break
    sleep 5
  done
  echo "The exact blue-green container did not become ready within the bounded wait (last state: ${current_state:-unknown})." >&2
  return 1
}

bodycast_assert_blue_green_worker_topology() {
  local previous_upstream="$1" previous_sha="$2" previous_image_id="$3"
  local previous_container="$4" candidate_container="$5"
  local previous_role candidate_role worker_names worker_fields worker_id worker_image worker_sha worker_state worker_health worker_restart worker_role
  local running_owners=0

  previous_role="$(bodycast_container_role "$previous_container" owner)" || {
    echo "The previous active app role is unknown." >&2; return 1;
  }
  candidate_role="$(bodycast_container_role "$candidate_container" "")" || {
    echo "The candidate app role is unknown." >&2; return 1;
  }
  [[ "$candidate_role" == "web" ]] || { echo "The candidate app must be worker-disabled web role." >&2; return 1; }
  if [[ "$previous_role" == "owner" && "$previous_upstream" != "bodycast-app-prod" ]]; then
    echo "A legacy owner in the candidate slot cannot be restored with the fixed web-only Compose overlay." >&2
    return 1
  fi

  if ! docker image inspect --format '{{.Id}}' "$BODYCAST_PREVIOUS_SLOT_IMAGE" 2>/dev/null \
    | grep -Fxq "$previous_image_id"; then
    echo "The previous slot image tag is not pinned to its exact active image; rollback cannot be guaranteed." >&2
    return 1
  fi
  if ! worker_names="$(docker ps --all --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}')"; then
    echo "The fixed worker container listing failed; worker ownership is unknown." >&2
    return 1
  fi
  [[ -z "$worker_names" || "$worker_names" == "bodycast-app-worker-prod" ]] || {
    echo "The fixed worker container identity is ambiguous." >&2; return 1;
  }
  if [[ -n "$worker_names" ]]; then
    worker_fields="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' bodycast-app-worker-prod)" || {
      echo "The fixed worker identity could not be inspected." >&2; return 1;
    }
    IFS='|' read -r worker_id worker_image worker_sha worker_state worker_health worker_restart <<< "$worker_fields"
  if [[ "$worker_state" == running && "$worker_health" == none && "$worker_id" =~ ^[a-f0-9]{64}$ ]]; then worker_health="$(node "$ROOT_DIR/scripts/production-container-readiness.mjs" "$worker_id")" || return 1; fi
    worker_role="$(bodycast_container_role bodycast-app-worker-prod "")" || {
      echo "The fixed worker role is unknown." >&2; return 1;
    }
    [[ "$worker_role" == "owner" && "$worker_id" =~ ^[a-f0-9]{64}$ ]] || {
      echo "The fixed worker is not a valid owner container." >&2; return 1;
    }
    if [[ "$worker_image" != "$previous_image_id" || "$worker_sha" != "$previous_sha" ]]; then
      # A healthy sidecar left on an earlier release, while the serving app is worker-disabled web,
      # is a stale owner, not the rollback target. The handoff stops it and starts the candidate
      # worker; a failed handoff restores the serving app's exact image, never this stale image.
      [[ "$previous_role" == "web" && "$worker_state" == "running" && "$worker_health" == "healthy" ]] || {
        echo "The fixed worker does not match the previous active slot's exact image/SHA owner." >&2; return 1;
      }
      echo "The fixed worker runs a stale release; the handoff replaces it with the serving app's exact image." >&2
    fi
    if [[ "$worker_state" == "running" && "$worker_health" == "healthy" ]]; then
      running_owners=$((running_owners + 1))
      BODYCAST_PREVIOUS_WORKER_OWNER_KIND=sidecar
    elif [[ "$worker_state" == "exited" && "$worker_restart" == "no" ]]; then
      : # A stopped, restart-disabled sidecar is not an active owner.
    else
      echo "The fixed worker is neither a healthy running owner nor safely stopped." >&2
      return 1
    fi
  fi
  if [[ "$previous_role" == "owner" ]]; then running_owners=$((running_owners + 1)); fi
  [[ "$running_owners" -eq 1 ]] || {
    echo "Blue-green serving requires exactly one healthy background worker owner before route publication." >&2
    return 1
  }
  if [[ "$previous_role" == "owner" ]]; then
    BODYCAST_PREVIOUS_WORKER_OWNER_KIND=app
    [[ -z "$worker_names" || "$worker_state" == "exited" ]] || {
      echo "The previous app and fixed sidecar both claim worker ownership." >&2; return 1;
    }
  elif [[ "$worker_names" != "bodycast-app-worker-prod" || "$worker_state" != "running" ]]; then
    echo "The previous app is web-role but no healthy fixed worker sidecar owns the workers." >&2
    return 1
  fi
}

bodycast_compose_previous_slot_role() {
  local upstream="$1" role="$2" release_sha="$3" disable_workers
  [[ "$role" == "owner" || "$role" == "web" ]] || return 1
  disable_workers=0
  [[ "$role" != "web" ]] || disable_workers=1
  bodycast_blue_green_slot_values "$upstream" || return 1
  BODYCAST_DISABLE_BACKGROUND_WORKERS="$disable_workers" \
    BODYCAST_DEPLOY_SHA="$release_sha" docker compose "${BODYCAST_SLOT_COMPOSE_FILES[@]}" \
    up -d --no-deps --no-build --force-recreate "$BODYCAST_SLOT_SERVICE"
}

bodycast_start_worker_owner() {
  local image_ref="$1" image_id="$2" release_sha="$3"
  BODYCAST_WORKER_IMAGE="$image_ref" BODYCAST_DEPLOY_SHA="$release_sha" \
    docker compose -f "$COMPOSE_FILE" --profile worker up -d --no-deps --no-build --force-recreate app-worker || return 1
  bodycast_wait_blue_green_container bodycast-app-worker-prod "$release_sha" "$image_id" owner
}

bodycast_stop_worker_owner() {
  local worker_names worker_state worker_restart current_worker_id inspected_worker_id worker_target expected_worker_id="${1:-}"
  if ! worker_names="$(docker ps --all --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}')"; then
    echo "The fixed worker listing failed; stopping it cannot be confirmed." >&2
    return 1
  fi
  [[ -z "$worker_names" || "$worker_names" == "bodycast-app-worker-prod" ]] || return 1
  if [[ -z "$worker_names" ]]; then
    [[ -z "$expected_worker_id" ]] && return 0
    echo "The inspected fixed worker disappeared or was renamed; no mutation was made." >&2
    return 1
  fi
  current_worker_id="$(docker inspect --format '{{.Id}}' bodycast-app-worker-prod)" || return 1
  [[ "$current_worker_id" =~ ^[a-f0-9]{64}$ ]] || return 1
  inspected_worker_id="$current_worker_id"
  if [[ -n "$expected_worker_id" && "$current_worker_id" != "$expected_worker_id" ]]; then
    echo "The fixed worker ID changed after it was inspected; no worker mutation was made." >&2
    return 1
  fi
  worker_target="${expected_worker_id:-bodycast-app-worker-prod}"
  docker update --restart=no "$worker_target" >/dev/null || return 1
  worker_state="$(docker inspect --format '{{.State.Status}}' "$worker_target")" || return 1
  if [[ "$worker_state" == running ]]; then
    docker stop --time 10 "$worker_target" >/dev/null || return 1
  elif [[ "$worker_state" != exited ]]; then
    return 1
  fi
  current_worker_id="$(docker inspect --format '{{.Id}}' "$worker_target")" || return 1
  worker_state="$(docker inspect --format '{{.State.Status}}' "$worker_target")" || return 1
  worker_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$worker_target")" || return 1
  [[ "$current_worker_id" == "$inspected_worker_id" \
    && "$worker_state" == "exited" && "$worker_restart" == "no" ]]
}

bodycast_drain_training_migration_worker() {
  local app_fields app_id app_image app_sha app_state app_health app_restart app_role
  local worker_names worker_fields worker_id worker_image worker_sha worker_state worker_health worker_restart worker_role worker_networks
  local maintenance_marker capture_path verified_capture captured_fields captured_app_id captured_app_image captured_app_sha
  bodycast_verify_exact_maintenance_route || {
    echo "The exact loaded maintenance route must be verified before stopping the prior worker." >&2; return 1;
  }
  maintenance_marker="$(bodycast_maintenance_marker_from_route)" \
    && bodycast_probe_public_maintenance "$maintenance_marker" || {
    echo "Public maintenance must be confirmed before stopping the prior worker." >&2; return 1;
  }
  capture_path="$(git rev-parse --absolute-git-dir)/bodycast-production-pre-ddl-release" || return 1
  [[ -f "$capture_path" && ! -L "$capture_path" ]] || {
    echo "The durable captured prior-app identity is unavailable; worker drain is blocked." >&2; return 1;
  }
  verified_capture="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" --verify-record < "$capture_path")" || {
    echo "The durable captured prior-app identity could not be verified; worker drain is blocked." >&2; return 1;
  }
  captured_fields="$(printf '%s' "$verified_capture" | node --input-type=module -e '
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const record = JSON.parse(input);
    if (!record || record.previousHealth !== "healthy" || !/^[a-f0-9]{64}$/.test(record.previousContainerId ?? "")
      || !/^sha256:[a-f0-9]{64}$/.test(record.previousImageId ?? "") || !/^[a-f0-9]{40}$/.test(record.previousSha ?? ""))
      throw new Error("Captured prior-app identity is incomplete.");
    process.stdout.write([record.previousContainerId, record.previousImageId, record.previousSha].join("|"));
  ' )" || return 1
  IFS='|' read -r captured_app_id captured_app_image captured_app_sha <<< "$captured_fields"
  [[ "$captured_app_id" =~ ^[a-f0-9]{64}$ && "$captured_app_image" =~ ^sha256:[a-f0-9]{64}$ \
    && "$captured_app_sha" =~ ^[a-f0-9]{40}$ ]] || return 1
  app_fields="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' "$APP_CONTAINER")" || return 1
  IFS='|' read -r app_id app_image app_sha app_state app_health app_restart <<< "$app_fields"
  if [[ "$app_health" == none ]]; then app_health="$(node "$ROOT_DIR/scripts/production-container-readiness.mjs" "$app_id")" || return 1; fi
  app_role="$(bodycast_container_role "$APP_CONTAINER" owner)" || return 1
  [[ "$app_id" == "$captured_app_id" && "$app_image" == "$captured_app_image" && "$app_sha" == "$captured_app_sha" \
    && "$app_state" == running && "$app_health" == healthy && "$app_restart" == unless-stopped ]] || {
    echo "The captured prior app changed before its migration worker was drained." >&2; return 1;
  }
  worker_names="$(docker ps --all --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}')" || return 1
  [[ -z "$worker_names" || "$worker_names" == "bodycast-app-worker-prod" ]] || {
    echo "The fixed background worker identity is ambiguous." >&2; return 1;
  }
  if [[ -z "$worker_names" ]]; then
    [[ "$app_role" == owner || "$app_role" == web ]] || { echo "The captured app's worker role is unknown." >&2; return 1; }
    return 0
  fi
  worker_fields="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' bodycast-app-worker-prod)" || return 1
  IFS='|' read -r worker_id worker_image worker_sha worker_state worker_health worker_restart <<< "$worker_fields"
  if [[ "$worker_state" == running && "$worker_health" == none && "$worker_id" =~ ^[a-f0-9]{64}$ ]]; then worker_health="$(node "$ROOT_DIR/scripts/production-container-readiness.mjs" "$worker_id")" || return 1; fi
  worker_role="$(bodycast_container_role bodycast-app-worker-prod)" || return 1
  [[ "$worker_id" =~ ^[a-f0-9]{64}$ && "$worker_image" == "$app_image" && "$worker_sha" == "$app_sha" \
    && "$worker_role" == owner ]] || { echo "The fixed worker does not match the captured prior app's exact image/SHA owner." >&2; return 1; }
  if [[ "$app_role" == web ]]; then
    [[ ( "$worker_state" == running && "$worker_health" == healthy \
      && ( "$worker_restart" == unless-stopped || "$worker_restart" == no ) ) \
      || ( "$worker_state" == exited && ( "$worker_restart" == no || "$worker_restart" == unless-stopped ) ) ]] || {
      echo "The prior web app's worker is neither healthy nor in a recoverable stopped state." >&2; return 1;
    }
    bodycast_stop_worker_owner "$worker_id" || { echo "The exact prior worker owner could not be safely stopped." >&2; return 1; }
  else
    [[ "$worker_state" == exited && ( "$worker_restart" == no || "$worker_restart" == unless-stopped ) ]] || {
      echo "The app and sidecar both claim worker ownership; migration drain is blocked." >&2; return 1;
    }
    bodycast_stop_worker_owner "$worker_id" || { echo "The exact inactive prior sidecar could not be made restart-safe." >&2; return 1; }
  fi
  worker_fields="$(docker inspect --format '{{.Id}}|{{.State.Status}}|{{.HostConfig.RestartPolicy.Name}}' "$worker_id")" || return 1
  IFS='|' read -r worker_id worker_state worker_restart <<< "$worker_fields"
  [[ "$worker_id" =~ ^[a-f0-9]{64}$ && "$worker_state" == exited && "$worker_restart" == no ]] || {
    echo "The exact worker must be stopped with restart disabled before database network isolation." >&2; return 1;
  }
  worker_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$worker_id" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  if [[ ",$worker_networks," == *",bodycast-backend-prod,"* ]]; then
    docker network disconnect bodycast-backend-prod "$worker_id" || {
      echo "The stopped prior worker could not be detached from PostgreSQL; migration is blocked." >&2; return 1;
    }
  fi
  worker_networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$worker_id" \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || return 1
  [[ ",$worker_networks," != *",bodycast-backend-prod,"* ]] || {
    echo "The prior worker remains connected to PostgreSQL after stop; migration is blocked." >&2; return 1;
  }
  worker_fields="$(docker inspect --format '{{.Id}}|{{.State.Status}}|{{.HostConfig.RestartPolicy.Name}}' "$worker_id")" || return 1
  IFS='|' read -r worker_id worker_state worker_restart <<< "$worker_fields"
  [[ "$worker_id" =~ ^[a-f0-9]{64}$ && "$worker_state" == exited && "$worker_restart" == no ]] || {
    echo "The exact prior worker changed after database network isolation; migration is blocked." >&2; return 1;
  }
}

bodycast_restore_blue_green_worker_owner() {
  local previous_upstream="$1" previous_owner_kind="$2" previous_container="$3"
  local previous_image_id="$4" previous_sha="$5" previous_image_ref="$6"
  if [[ "$previous_owner_kind" == "isolated" ]]; then
    BODYCAST_SCHEMA_REQUIRE_MAINTENANCE_ROUTE=0 assert_schema_change_previous_app_isolated
  elif [[ "$previous_owner_kind" == "app" ]]; then
    if ! bodycast_compose_previous_slot_role "$previous_upstream" owner "$previous_sha"; then
      echo "The previous app worker owner could not be recreated." >&2
      return 1
    fi
    bodycast_wait_blue_green_container "$previous_container" "$previous_sha" "$previous_image_id" owner owner || {
      echo "The previous app worker owner did not return with its exact image/SHA and readiness." >&2
      return 1
    }
  elif [[ "$previous_owner_kind" == "sidecar" ]]; then
    if ! bodycast_start_worker_owner "$previous_image_ref" "$previous_image_id" "$previous_sha"; then
      echo "The previous fixed worker owner could not be restored and verified." >&2
      return 1
    fi
  else
    echo "The previous worker owner kind is unknown; route restoration is blocked." >&2
    return 1
  fi
}

bodycast_handoff_blue_green_worker_owner() {
  local previous_upstream="$1" candidate_upstream="$2" previous_owner_kind="$3"
  local previous_container="$4" previous_image_id="$5" previous_sha="$6" previous_image_ref="$7"
  local candidate_image_ref="$8" candidate_image_id="$9" candidate_sha="${10}"
  local previous_route_stage="${11}"
  blue_green_worker_handoff_active=true
  blue_green_worker_previous_owner_kind="$previous_owner_kind"
  blue_green_worker_previous_upstream="$previous_upstream"
  blue_green_worker_previous_container="$previous_container"
  blue_green_worker_previous_image_id="$previous_image_id"
  blue_green_worker_previous_sha="$previous_sha"
  blue_green_worker_previous_image_ref="$previous_image_ref"
  if [[ "$previous_owner_kind" == "app" ]]; then
    if ! bodycast_compose_previous_slot_role "$previous_upstream" web "$previous_sha" \
      || ! bodycast_wait_blue_green_container "$previous_container" "$previous_sha" "$previous_image_id" web owner; then
      echo "The previous app could not be retained as an exact healthy web rollback slot." >&2
      if ! bodycast_restore_blue_green_worker_owner "$previous_upstream" app "$previous_container" \
        "$previous_image_id" "$previous_sha" "$previous_image_ref"; then
        echo "The previous worker owner could not be restored; the candidate route and recovery evidence are retained." >&2
        return 75
      fi
      restore_blue_green_prior_route "$previous_route_stage" "$previous_upstream" || return 75
      blue_green_worker_handoff_active=false
      return 1
    fi
  elif [[ "$previous_owner_kind" == "sidecar" ]]; then
    if ! bodycast_stop_worker_owner; then
      echo "The previous fixed worker owner could not be confirmed stopped; candidate worker start is blocked." >&2
      return 75
    fi
  elif [[ "$previous_owner_kind" != "isolated" ]]; then
    echo "The previous worker owner kind is unknown; worker handoff is blocked." >&2
    blue_green_worker_handoff_active=false
    return 1
  fi

  if bodycast_start_worker_owner "$candidate_image_ref" "$candidate_image_id" "$candidate_sha" \
    && bodycast_verify_exact_serving_route "$candidate_upstream" \
    && bodycast_probe_public_current_app; then
    if [[ "$previous_owner_kind" == "isolated" ]]; then
      if ! stop_schema_change_previous_app_after_commit; then
        echo "The new app and worker are serving; the exact prior app remains isolated because post-cutover cleanup could not be confirmed." >&2
      fi
    fi
    blue_green_worker_handoff_committed=true
    blue_green_worker_handoff_active=false
    return 0
  fi
  echo "Candidate worker readiness or serving-route verification failed; restoring the previous worker owner before the prior route." >&2
  if ! bodycast_stop_worker_owner; then
    echo "Candidate worker stop is UNKNOWN; the prior worker owner and route were not restored." >&2
    return 75
  fi
  if [[ "$previous_owner_kind" == "isolated" ]]; then
    if ! restore_blue_green_prior_route "$previous_route_stage"; then
      echo "Schema-change candidate failed; the prior maintenance route could not be restored." >&2
      return 75
    fi
    blue_green_worker_handoff_active=false
    return 1
  fi
  if ! bodycast_restore_blue_green_worker_owner "$previous_upstream" "$previous_owner_kind" \
    "$previous_container" "$previous_image_id" "$previous_sha" "$previous_image_ref"; then
    echo "The prior worker owner is not healthy; the candidate route is retained for recovery." >&2
    return 75
  fi
  if ! restore_blue_green_prior_route "$previous_route_stage" "$previous_upstream"; then
    echo "The prior worker owner is healthy, but its exact route could not be restored." >&2
    return 75
  fi
  blue_green_worker_handoff_active=false
  return 1
}

bodycast_abort_blue_green_worker_handoff() {
  [[ "$blue_green_worker_handoff_active" == "true" ]] || return 0
  bodycast_stop_worker_owner || return 1
  bodycast_restore_blue_green_worker_owner "$blue_green_worker_previous_upstream" \
    "$blue_green_worker_previous_owner_kind" "$blue_green_worker_previous_container" \
    "$blue_green_worker_previous_image_id" "$blue_green_worker_previous_sha" \
    "$blue_green_worker_previous_image_ref" || return 1
  restore_blue_green_prior_route "$blue_green_previous_route_stage" \
    "$blue_green_worker_previous_upstream" || return 1
  blue_green_worker_handoff_active=false
}

remove_staged_route_files() {
  local route_parent staged
  route_parent="$(dirname "$CADDY_ROUTES_PATH")"
  for staged in "$@"; do
    [[ -n "$staged" ]] || continue
    if [[ "$staged" == "$route_parent"/.bodycast-route-stage.* && -f "$staged" && ! -L "$staged" ]]; then
      rm -f -- "$staged" || return 1
    fi
  done
  return 0
}

serve_training_release() {
  local expected_release_sha="$1" migration_free_serving="${2:-false}" marker_digest="" app_image_id latest_image_id maintenance_marker staged_route
  local fence_output_fd fence_input_fd fence_pid fence_deadline fence_remaining fence_line fence_ready=false
  local fence_status fence_route_budget_ms app_release_sha app_health expected_prisma_database_identity serving_db_identity require_absent_marker=false route_marker_sha migration_free_marker_mode=none blue_green_publish_status
  local blue_green_serving="${BODYCAST_BLUE_GREEN_SERVING:-0}" previous_route_stage expected_previous_identity previous_app_identity
  local previous_app_sha previous_app_image_id previous_image_ref previous_worker_owner_kind
  local BODYCAST_PREVIOUS_SLOT_IMAGE BODYCAST_PREVIOUS_WORKER_OWNER_KIND
  local recovered_v4_release=false recovery_marker_path recovery_marker_digest
  previous_route_stage=""

  [[ "$expected_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Training serving requires an exact requested release SHA." >&2; return 1;
  }
  route_marker_sha="$expected_release_sha"
  local route_marker_sha_arg="$expected_release_sha" route_marker_state_arg="app-ready"
  bodycast_assert_current_main_sha "$expected_release_sha"
  if [[ "$migration_free_serving" != "true" && "${BODYCAST_RECOVERED_V4_SERVE:-0}" != "1" ]]; then
    require_ready_release_marker || return 1
  fi
  if [[ "$migration_free_serving" == "true" ]]; then
    [[ "$blue_green_serving" == "1" ]] || {
      echo "Migration-free serving requires the Blue-Green candidate path." >&2; return 1;
    }
    [[ "${BODYCAST_MIGRATION_FREE_SERVE:-0}" == "1" ]] || {
      echo "Migration-free serving requires the owner-authorized release runner context." >&2; return 1;
    }
    bodycast_assert_migration_free_attestation_receipt "$expected_release_sha" \
      "${BODYCAST_RELEASE_WORKFLOW_RUN_ID:-}" "${BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT:-}" || return 1
    migration_free_marker_mode="${BODYCAST_MIGRATION_FREE_MARKER_MODE:-none}"
    [[ "$migration_free_marker_mode" == "none" || "$migration_free_marker_mode" == "auth" \
      || "$migration_free_marker_mode" == "training" || "$migration_free_marker_mode" == "glossary" ]] || {
      echo "Migration-free release marker mode is malformed." >&2; return 1;
    }
    # Marker cleanup does not change the app's Auth boundary. Probe it for every
    # migration-free candidate, including later releases with no handoff marker.
    BODYCAST_AUTH_MULTIUSER_SERVE=1
    export BODYCAST_AUTH_MULTIUSER_SERVE
    if [[ "$migration_free_marker_mode" == "none" ]]; then
      if read_bodycast_release_marker; then
        echo "Migration-free serving is blocked by any present schema/release marker." >&2
        return 1
      else
        local release_marker_status=$?
        [[ "$release_marker_status" -eq 1 ]] || return 1
      fi
      require_absent_marker=true
      route_marker_sha=""
    else
      if ! read_bodycast_release_marker; then
        echo "Migration-free serving requires the selected app-ready schema handoff marker." >&2
        return 1
      fi
      if [[ "$migration_free_marker_mode" == "auth" ]]; then
        [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
          && "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" ]] || {
          echo "Auth migration-free serving requires the Auth V3 handoff marker." >&2
          return 1
        }
      elif [[ "$schema_change_blue_green" == "1" \
        && "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" ]]; then
        # A schema-ready cutover serves the exact SHA that applied DDL. Its
        # V2 marker is advanced only to app-ready after that candidate passes
        # health and schema checks; no descendant commit is needed.
        [[ "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \
          && "$BODYCAST_MARKER_STATE" == "app-ready" \
          && "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]] || {
          echo "Schema-ready serving requires the exact V2 app-ready Training marker for the migration SHA." >&2
          return 1
        }
        marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
        [[ "$marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Schema-ready handoff marker digest is invalid." >&2; return 1; }
      elif [[ "${BODYCAST_ONLINE_INBODY_EXPANSION:-0}" == "1" \
        && "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" ]]; then
        # Online InBody expansion whose migration SHA is the candidate SHA: the reviewed
        # V2 schema-applied marker is admitted unchanged by the handoff ("not-needed"),
        # and the healthy candidate then writes its exact V2 app-ready marker. Accept
        # only that exact state; no other V2 marker is admitted on this path.
        [[ "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \
          && "$BODYCAST_MARKER_STATE" == "app-ready" \
          && "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]] || {
          echo "Online InBody serving requires the exact V2 app-ready Training marker for the candidate SHA." >&2
          return 1
        }
        marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
        [[ "$marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Online InBody handoff marker digest is invalid." >&2; return 1; }
      elif [[ "$migration_free_marker_mode" == "glossary" ]]; then
        [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" \
          && "$BODYCAST_MARKER_MANIFEST_ID" == "glossary-import-v1" \
          && "$BODYCAST_MARKER_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || {
          echo "Glossary migration-free serving requires the V2 schema-applied glossary marker." >&2
          return 1
        }
        # The glossary marker is lineage evidence, not a candidate handoff: no app-ready marker
        # is compared or advanced for this mode.
        route_marker_sha_arg=""
        route_marker_state_arg=""
      else
        [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
          && "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" ]] || {
          echo "Training migration-free serving requires a Training V3 handoff marker." >&2
          return 1
        }
      fi
      if [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" ]]; then
        [[ "$BODYCAST_MARKER_STATE" == "app-ready" \
          && "$BODYCAST_MARKER_DEPLOY_SHA" == "$expected_release_sha" ]] || {
          echo "Migration-free serving requires an app-ready marker for the exact candidate SHA." >&2
          return 1
        }
        node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
          "$BODYCAST_MARKER_FILE_PATH" "$expected_release_sha" "$ROOT_DIR"
        marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
        [[ "$marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Schema handoff marker digest is invalid." >&2; return 1; }
      fi
    fi
    bodycast_assert_production_db_identity_unchanged "${BODYCAST_EXPECTED_DB_IDENTITY:-}"
    expected_prisma_database_identity="$(bodycast_production_db_endpoint_from_identity "${BODYCAST_EXPECTED_DB_IDENTITY:-}")" || return 1
    [[ "${BODYCAST_EXPECTED_PRISMA_DB_IDENTITY:-}" == "$expected_prisma_database_identity" ]] || {
      echo "Migration-free serving requires the Prisma endpoint identity bound to the fixed production database." >&2; return 1;
    }
    bodycast_assert_prisma_database_identity_matches "${BODYCAST_EXPECTED_DB_IDENTITY:-}"
  elif [[ "${BODYCAST_RECOVERED_V4_SERVE:-0}" == "1" ]]; then
    [[ "${BODYCAST_RECOVERED_V4_SERVE}" == "1" ]] || return 1
    if read_bodycast_release_marker; then
      echo "Recovered-V4 serving cannot override an existing schema/deploy release marker." >&2
      return 1
    else
      local release_marker_status=$?
      [[ "$release_marker_status" -eq 1 ]] || return 1
    fi
    bodycast_assert_completed_v4_recovery_for_release "$expected_release_sha"
    recovery_marker_path="/var/lib/bodycast/recovery/unified-v4-derived-$(node --input-type=module -e 'import { LEGACY_V4_RECOVERY } from "./scripts/production-v4-derived-recovery.mjs"; process.stdout.write(LEGACY_V4_RECOVERY.sourceSha)').json"
    recovery_marker_digest="$(sha256sum "$recovery_marker_path" | awk '{print $1}')"
    [[ "$recovery_marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Completed V4 recovery marker digest is invalid." >&2; return 1; }
    recovered_v4_release=true
  elif [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" \
    && "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \
    && "$BODYCAST_MARKER_STATE" == "app-ready" \
    && "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]]; then
    marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
    [[ "$marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Training session-context release marker digest is invalid." >&2; return 1; }
  elif [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
    && "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \
    && "$BODYCAST_MARKER_STATE" == "app-ready" \
    && "$BODYCAST_MARKER_DEPLOY_SHA" == "$expected_release_sha" ]]; then
    node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
      "$BODYCAST_MARKER_FILE_PATH" "$expected_release_sha" "$ROOT_DIR"
    marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
    [[ "$marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Training session-context V3 marker digest is invalid." >&2; return 1; }
  else
    [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
      && "$BODYCAST_MARKER_MANIFEST_ID" == "training-mutation-ledger-refresh-queue-v1" \
      && "$BODYCAST_MARKER_STATE" == "app-ready" \
      && "$BODYCAST_MARKER_MIGRATION_ORIGIN_SHA" == "$expected_release_sha" \
      && "$BODYCAST_MARKER_DEPLOY_SHA" == "$expected_release_sha" ]] || {
      echo "Training serving requires the exact V3 app-ready marker bound to the migration and deploy SHA." >&2
      return 1
    }
    node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
      "$BODYCAST_MARKER_FILE_PATH" "$expected_release_sha" "$ROOT_DIR"
    marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
    [[ "$marker_digest" =~ ^[a-f0-9]{64}$ ]] || { echo "Training V3 marker digest is invalid." >&2; return 1; }
  fi

  if [[ "$blue_green_serving" != "1" ]]; then
    candidate_container="$APP_CONTAINER"
    candidate_image="bodycast-app:latest"
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    if [[ "$schema_change_blue_green" == "1" ]]; then
      assert_schema_change_previous_app_isolated || return 1
      previous_app_sha="$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA"
      previous_app_image_id="$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID"
      BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID="$BODYCAST_EXPECTED_ISOLATED_APP_CONTAINER_ID"
      BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID="$BODYCAST_EXPECTED_ISOLATED_APP_IMAGE_ID"
      BODYCAST_EXPECTED_PREVIOUS_APP_SHA="$BODYCAST_EXPECTED_ISOLATED_APP_RELEASE_SHA"
      export BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID BODYCAST_EXPECTED_PREVIOUS_APP_SHA
    else
      [[ "${BODYCAST_EXPECTED_PREVIOUS_APP_SHA:-}" =~ ^[a-f0-9]{40}$ \
        && "${BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID:-}" =~ ^sha256:[a-f0-9]{64}$ \
        && "${BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID:-}" =~ ^[a-f0-9]{64}$ ]] || {
        echo "Blue-green serving requires the exact captured prior app SHA/image/container identity." >&2; return 1;
      }
      previous_app_sha="$BODYCAST_EXPECTED_PREVIOUS_APP_SHA"
      previous_app_image_id="$BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID"
    fi
    bodycast_blue_green_slot_values "$previous_upstream" || return 1
    previous_image_ref="$BODYCAST_SLOT_IMAGE"
    if [[ "$schema_change_blue_green" == "1" ]]; then
      # The isolated prior container may predate the current mutable slot tag.
      # Its captured image ID is already pinned for rollback by deploy.sh.
      previous_image_ref="$previous_app_image_id"
    fi
    BODYCAST_PREVIOUS_SLOT_IMAGE="$previous_image_ref"
    if [[ "$schema_change_blue_green" == "1" ]]; then
      [[ "$(docker image inspect --format '{{.Id}}' "$previous_image_ref")" == "$previous_app_image_id" ]] || {
        echo "The old app slot image is not pinned to its captured immutable image." >&2; return 1;
      }
      previous_worker_owner_kind="isolated"
    else
      expected_previous_identity="${BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID}|${BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID}|${BODYCAST_EXPECTED_PREVIOUS_APP_SHA}|running|healthy"
      previous_app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}' "$previous_container")"
      [[ "$previous_app_identity" == "$expected_previous_identity" ]] || {
        echo "The prior app identity/health changed before the blue-green route transition." >&2; return 1;
      }
      bodycast_verify_exact_serving_route "$previous_upstream"
      bodycast_probe_public_current_app
      bodycast_assert_blue_green_worker_topology "$previous_upstream" "$previous_app_sha" \
        "$previous_app_image_id" "$previous_container" "$candidate_container" || return 1
      previous_worker_owner_kind="$BODYCAST_PREVIOUS_WORKER_OWNER_KIND"
    fi
  fi
  if [[ "$migration_free_serving" == "true" ]]; then
    app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$candidate_container")"
    app_health="$(docker inspect --format '{{with index .State "Health"}}{{.Status}}{{else}}{{.State.Status}}{{end}}' "$candidate_container")"
    [[ "$app_release_sha" == "$expected_release_sha" && "$app_health" == "healthy" ]] || {
      echo "Migration-free serving requires the exact healthy candidate app SHA." >&2; return 1;
    }
  fi
  app_image_id="$(docker inspect --format '{{.Image}}' "$candidate_container")"
  latest_image_id="$(docker image inspect --format '{{.Id}}' "$candidate_image")"
  [[ "$app_image_id" =~ ^sha256:[a-f0-9]{64}$ && "$latest_image_id" == "$app_image_id" ]] || {
    echo "Training serving requires the exact healthy candidate's immutable image to match its Compose image tag." >&2
    return 1
  }
  if [[ "$blue_green_serving" == "1" ]]; then
    : # deploy.sh built the exact app and migrator before starting the candidate.
  else
    bodycast_verify_exact_maintenance_route
    maintenance_marker="$(bodycast_maintenance_marker_from_route)"
    bodycast_probe_public_maintenance "$maintenance_marker"
    compose --profile tools build migrate
  fi
  if [[ "$migration_free_serving" == "true" ]]; then
    bodycast_assert_production_db_identity_unchanged "${BODYCAST_EXPECTED_DB_IDENTITY:-}"
    BODYCAST_EXPECTED_PRODUCTION_DB_IDENTITY="${BODYCAST_EXPECTED_DB_IDENTITY:-}" \
      bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"
    bodycast_assert_prisma_database_identity_matches "${BODYCAST_EXPECTED_DB_IDENTITY:-}"
  fi
  if [[ "$recovered_v4_release" == "true" ]]; then
    bodycast_assert_completed_v4_recovery_for_release "$expected_release_sha"
  fi
  if [[ "$migration_free_serving" != "true" && "$recovered_v4_release" != "true" ]]; then
    serving_db_identity="$(bodycast_capture_production_db_identity "$DB_CONTAINER")" || return 1
    expected_prisma_database_identity="$(bodycast_production_db_endpoint_from_identity "$serving_db_identity")" || return 1
    if ! timeout 20m docker compose -f "$COMPOSE_FILE" --profile tools run --rm --no-deps \
      -e "BODYCAST_EXPECTED_PRISMA_DB_IDENTITY=$expected_prisma_database_identity" --entrypoint node migrate \
      /app/scripts/unified-v4-traffic-check.mjs --assert-prisma-database-identity; then
      echo "Prisma database identity could not be confirmed; traffic remains in maintenance." >&2
      return 1
    fi
    bodycast_assert_production_db_identity_unchanged "$serving_db_identity" || return 1
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    bodycast_stage_serving_route_config "$candidate_upstream"
    staged_route="$BODYCAST_ROUTE_STAGE_PATH"
    if [[ "$schema_change_blue_green" == "1" ]]; then
      bodycast_stage_maintenance_route_config "$schema_change_maintenance_marker"
    else
      bodycast_stage_serving_route_config "$previous_upstream"
    fi
    previous_route_stage="$BODYCAST_ROUTE_STAGE_PATH"
  else
    bodycast_stage_serving_route_config
    staged_route="$BODYCAST_ROUTE_STAGE_PATH"
  fi
  # App route activation uses exact app/schema/DB evidence. Profile-scoped
  # currentness and its write fence are reserved for the recovered-V4 data path.
  if [[ "$migration_free_serving" == "true" && "$blue_green_serving" == "1" ]]; then
    bodycast_assert_current_main_sha "$expected_release_sha" || {
      remove_staged_route_files "$staged_route" "$previous_route_stage"
      return 1
    }
    bodycast_assert_production_db_identity_unchanged "${BODYCAST_EXPECTED_DB_IDENTITY:-}" || {
      remove_staged_route_files "$staged_route" "$previous_route_stage"
      return 1
    }
    bodycast_assert_prisma_database_identity_matches "${BODYCAST_EXPECTED_DB_IDENTITY:-}" || {
      remove_staged_route_files "$staged_route" "$previous_route_stage"
      echo "Prisma database identity changed before the blue-green route publication." >&2
      return 1
    }
    bodycast_assert_migration_free_attestation_receipt "$expected_release_sha" \
      "${BODYCAST_RELEASE_WORKFLOW_RUN_ID:-}" "${BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT:-}" || {
        remove_staged_route_files "$staged_route" "$previous_route_stage"
        return 1
      }
    blue_green_publish_status=0
    if publish_blue_green_candidate_route "$staged_route" "$previous_route_stage" ""; then
      :
    else
      blue_green_publish_status=$?
      if [[ "$blue_green_publish_status" -eq 75 ]]; then
        remove_staged_route_files "$staged_route"
      else
        remove_staged_route_files "$staged_route" "$previous_route_stage"
        finish_blue_green_route_transition
      fi
      return "$blue_green_publish_status"
    fi
  elif [[ "$recovered_v4_release" != "true" ]]; then
    # A schema-ready dispatch only opens traffic for the already staged app;
    # it is not a data-currentness operation and must not use Profile 1 as a
    # proxy for every profile served by the global route.
    SERVING_COMMIT_OCCURRED=false
    if ! bodycast_assert_current_main_sha "$expected_release_sha" \
      || ! bodycast_assert_production_db_identity_unchanged "$serving_db_identity"; then
      remove_staged_route_files "$staged_route" "$previous_route_stage"
      return 1
    fi
    if [[ "$blue_green_serving" == "1" ]]; then
      blue_green_publish_status=0
      if publish_blue_green_candidate_route "$staged_route" "$previous_route_stage" ""; then
        :
      else
        blue_green_publish_status=$?
        if [[ "$blue_green_publish_status" -eq 75 ]]; then
          remove_staged_route_files "$staged_route"
        else
          remove_staged_route_files "$staged_route" "$previous_route_stage"
          finish_blue_green_route_transition
        fi
        return "$blue_green_publish_status"
      fi
    elif ! publish_candidate_route "$route_marker_sha_arg" "$marker_digest" "$route_marker_state_arg" \
      "$staged_route" true "" true "$require_absent_marker"; then
      return 1
    fi
  else
  # Hold the same profile advisory transaction lock used by Training/Health
  # mutations until the route and its health postcondition pass.
  # Keep the outer runner bounds above the Prisma fence timeout so the reserved
  # route-transition window remains available after production verification.
  coproc BODYCAST_TRAINING_V4_FENCE {
    if [[ "$blue_green_serving" == "1" ]]; then
      timeout 425s docker compose -f "$COMPOSE_FILE" --profile tools run --rm --no-deps --interactive --no-TTY \
        -e BODYCAST_EXPECTED_PRISMA_DB_IDENTITY="$expected_prisma_database_identity" --entrypoint node migrate \
        /app/scripts/unified-v4-traffic-check.mjs --profile-id 1 --hold-currentness-fence
    else
      timeout 425s docker compose -f "$COMPOSE_FILE" --profile tools run --rm --no-deps --interactive --no-TTY \
        --entrypoint node migrate /app/scripts/unified-v4-traffic-check.mjs \
        --profile-id 1 --hold-currentness-fence
    fi
  }
  fence_pid="$BODYCAST_TRAINING_V4_FENCE_PID"
  exec {fence_output_fd}<&"${BODYCAST_TRAINING_V4_FENCE[0]}"
  exec {fence_input_fd}>&"${BODYCAST_TRAINING_V4_FENCE[1]}"
  fence_deadline=$((SECONDS + 425))
  while (( SECONDS < fence_deadline )); do
    fence_remaining=$((fence_deadline - SECONDS))
    if IFS= read -r -t "$fence_remaining" -u "$fence_output_fd" fence_line; then
      if [[ "$fence_line" == BODYCAST_UNIFIED_V4_FENCE_READY\ * ]]; then
        fence_route_budget_ms="${fence_line#BODYCAST_UNIFIED_V4_FENCE_READY }"
        [[ "$fence_route_budget_ms" =~ ^[0-9]+$ && "$fence_route_budget_ms" -ge 120000 ]] || {
          (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
          exec {fence_input_fd}>&-
          if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
          exec {fence_output_fd}<&-
          remove_staged_route_files "$staged_route" "$previous_route_stage"
          echo "Training serve blocked: the fenced currentness check left too little time for a bounded route transition." >&2
          return 1
        }
        fence_ready=true
        break
      fi
      printf '%s\n' "$fence_line" >&2
    else
      break
    fi
  done
  if [[ "$fence_ready" != true ]]; then
    (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
    exec {fence_input_fd}>&-
    if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
    exec {fence_output_fd}<&-
    remove_staged_route_files "$staged_route" "$previous_route_stage"
    echo "Training serve blocked: Unified V4 did not establish a currentness fence." >&2
    return 1
  fi
  SERVING_COMMIT_OCCURRED=false
  if ! bodycast_assert_current_main_sha "$expected_release_sha"; then
    (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
    exec {fence_input_fd}>&-
    if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
    exec {fence_output_fd}<&-
    remove_staged_route_files "$staged_route" "$previous_route_stage"
    echo "Training serve blocked: canonical-main freshness could not be confirmed within the fenced route budget." >&2
    return 1
  fi
  if [[ "$recovered_v4_release" == "true" ]]; then
    # The held currentness fence already owns this profile's advisory lock.
    # Re-running the full recovery/currentness check here opens another DB
    # transaction and waits on that same lock before the route can be committed.
    # The fence itself rechecks V4 currentness; the immutable recovery marker
    # digest is checked below while the fence remains held.
    [[ "$(sha256sum "$recovery_marker_path" | awk '{print $1}')" == "$recovery_marker_digest" ]] || {
      (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
      exec {fence_input_fd}>&-
      if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
      exec {fence_output_fd}<&-
      remove_staged_route_files "$staged_route" "$previous_route_stage"
      echo "Completed V4 recovery evidence changed during the currentness fence." >&2
      return 1
    }
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    blue_green_publish_status=0
    if publish_blue_green_candidate_route "$staged_route" "$previous_route_stage" "$fence_pid"; then
      :
    else
      blue_green_publish_status=$?
      (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
      exec {fence_input_fd}>&-
      if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
      exec {fence_output_fd}<&-
      if [[ "$blue_green_publish_status" -eq 75 ]]; then
        remove_staged_route_files "$staged_route"
      else
        remove_staged_route_files "$staged_route" "$previous_route_stage"
        finish_blue_green_route_transition
      fi
      return "$blue_green_publish_status"
    fi
  elif [[ "$recovered_v4_release" == "true" ]]; then
    if ! publish_candidate_route "" "" "" "$staged_route" true "$fence_pid" true true; then
      (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
      exec {fence_input_fd}>&-
      if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
      exec {fence_output_fd}<&-
      return 1
    fi
  elif ! publish_candidate_route "$route_marker_sha_arg" "$marker_digest" "$route_marker_state_arg" "$staged_route" true "$fence_pid" true "$require_absent_marker"; then
    (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
    exec {fence_input_fd}>&-
    if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
    exec {fence_output_fd}<&-
    return 1
  fi
  if ! (printf 'route-committed\n' >&"$fence_input_fd"); then
    exec {fence_input_fd}>&-
    if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
    exec {fence_output_fd}<&-
    if [[ "$blue_green_serving" == "1" ]]; then
      echo "Candidate route was published, but the currentness fence acknowledgement was lost; restoring the prior app route." >&2
      if restore_blue_green_prior_route "$previous_route_stage"; then
        remove_staged_route_files "$previous_route_stage"
        return 1
      fi
      echo "Blue-green route state is UNKNOWN; both app slots remain running." >&2
      return 75
    fi
    echo "Serving route committed, but the bounded Unified V4 fence acknowledgement was lost; restoring maintenance." >&2
    restore_training_maintenance_after_fence_failure || true
    return 1
  fi
  exec {fence_input_fd}>&-
  if wait "$fence_pid"; then
    fence_status=0
  else
    fence_status=$?
  fi
  while IFS= read -r -t 1 -u "$fence_output_fd" fence_line; do printf '%s\n' "$fence_line" >&2; done
  exec {fence_output_fd}<&-
  [[ "$fence_status" -eq 0 ]] || {
    if [[ "$blue_green_serving" == "1" ]]; then
      echo "Candidate route was published, but the currentness fence did not complete; restoring the prior app route." >&2
      if restore_blue_green_prior_route "$previous_route_stage"; then
        remove_staged_route_files "$previous_route_stage"
        return 1
      fi
      echo "Blue-green route state is UNKNOWN; both app slots remain running." >&2
      return 75
    fi
    echo "Serving route committed, but the PostgreSQL currentness fence did not complete cleanly; restoring maintenance." >&2
    restore_training_maintenance_after_fence_failure || true
    return 1
  }
  fi
  if [[ "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" ]] \
    && ! assert_bodycast_release_marker_matches "$expected_release_sha" "app-ready" "$marker_digest"; then
    echo "App-ready schema handoff changed during route publication." >&2
    if [[ "$blue_green_serving" == "1" ]]; then
      if restore_blue_green_prior_route "$previous_route_stage"; then
        remove_staged_route_files "$previous_route_stage"
        return 1
      fi
      echo "Blue-green route state is UNKNOWN; both app slots remain running." >&2
      return 75
    fi
    restore_training_maintenance_after_fence_failure || true
    return 1
  fi
  if [[ "$recovered_v4_release" != "true" && "$migration_free_serving" != "true" ]] \
    && ! assert_bodycast_release_marker_matches "$expected_release_sha" "app-ready" "$marker_digest"; then
    echo "Training serving completed, but final marker/route verification failed; the serving route and recovery evidence are retained for operator inspection." >&2
    return 1
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    expected_serving_upstream="$candidate_upstream"
  else
    expected_serving_upstream="bodycast-app-prod"
  fi
  if ! bodycast_verify_exact_serving_route "$expected_serving_upstream"; then
    if [[ "$migration_free_serving" == "true" ]]; then
      echo "Migration-free candidate route verification failed; restoring the prior app route." >&2
      if restore_blue_green_prior_route "$previous_route_stage"; then
        remove_staged_route_files "$previous_route_stage"
        return 1
      fi
      echo "Blue-green route state is UNKNOWN; both app slots remain running." >&2
      return 75
    else
      echo "Training serving completed, but final route verification failed; the serving route and recovery evidence are retained for operator inspection." >&2
    fi
    return 1
  fi
  if [[ "$migration_free_serving" == "true" && "$migration_free_marker_mode" == "none" ]]; then
    if [[ "$blue_green_serving" == "1" ]]; then
      if bodycast_handoff_blue_green_worker_owner "$previous_upstream" "$candidate_upstream" \
        "$previous_worker_owner_kind" "$previous_container" "$previous_app_image_id" \
        "$previous_app_sha" "$previous_image_ref" "$candidate_image" "$app_image_id" \
        "$expected_release_sha" "$previous_route_stage"; then
        :
      else
        local worker_handoff_status=$?
        if [[ "$worker_handoff_status" -eq 1 ]]; then
          remove_staged_route_files "$staged_route" "$previous_route_stage" || return 75
          finish_blue_green_route_transition
        fi
        return "$worker_handoff_status"
      fi
    fi
    if ! remove_staged_route_files "$previous_route_stage"; then
      echo "Candidate is serving, but the prior Blue-Green route stage could not be removed; automatic slot rotation remains blocked." >&2
      return 1
    fi
    finish_blue_green_route_transition
    echo "Exact migration-free SHA is serving after DB identity, candidate health, and blue-green route verification."
    return 0
  fi
  if [[ "$recovered_v4_release" == "true" ]]; then
    if ! rm -f -- "$BODYCAST_TRAINING_MAINTENANCE_BACKUP"; then
      echo "Training serving committed with V4 recovery provenance; route backup remains at $BODYCAST_TRAINING_MAINTENANCE_BACKUP." >&2
      return 1
    fi
    BODYCAST_TRAINING_MAINTENANCE_BACKUP=""
    echo "Exact recovered V4 release is serving under the atomic currentness fence; the terminal recovery marker is retained."
    return 0
  fi
  if [[ "$migration_free_marker_mode" == "auth" ]]; then
    # Keep the Auth schema handoff as durable lineage. The next migration-free
    # app release must validate and advance this marker before replacing the app.
    echo "Auth schema handoff retained at app-ready for the next compatible app-only release."
  elif [[ "$migration_free_marker_mode" == "glossary" ]]; then
    # The glossary import marker is durable schema lineage at schema-applied. It is not an
    # app-ready handoff, so the serving commit neither clears nor advances it.
    echo "Glossary schema lineage retained at schema-applied; no app handoff marker is cleared."
  elif [[ "$schema_change_blue_green" == "1" ]]; then
    # Keep the Training schema handoff as durable lineage. It is the proof that
    # this app is the first compatible release after the reviewed DDL boundary.
    echo "Training schema handoff retained at app-ready after blue-green route and worker verification."
  else
    local marker_backup marker_directory marker_tmp
    marker_directory="$(dirname "$BODYCAST_MARKER_FILE_PATH")"
    marker_backup="$(mktemp "$marker_directory/.bodycast-training-marker-backup.XXXXXX")"
    chmod 0600 "$marker_backup"
    if ! cp -- "$BODYCAST_MARKER_FILE_PATH" "$marker_backup" || ! sync -f "$marker_backup"; then
      rm -f -- "$marker_backup"
      echo "Training serving is active, but marker cleanup could not be prepared; the serving route and release marker are retained for operator inspection." >&2
      return 1
    fi
    if ! clear_bodycast_release_marker "$expected_release_sha" "app-ready" "$marker_digest"; then
      if [[ ! -f "$BODYCAST_MARKER_FILE_PATH" || -L "$BODYCAST_MARKER_FILE_PATH" ]]; then
        marker_tmp="$(mktemp "$marker_directory/.bodycast-training-marker-restore.XXXXXX")"
        cp -- "$marker_backup" "$marker_tmp"
        chmod 0600 "$marker_tmp"
        mv -f -- "$marker_tmp" "$BODYCAST_MARKER_FILE_PATH"
        sync -f "$marker_directory"
      fi
      rm -f -- "$marker_backup"
      echo "Training serving is active, but release marker cleanup failed; the serving route and recovery evidence are retained for operator inspection." >&2
      return 1
    fi
    rm -f -- "$marker_backup"
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    if bodycast_handoff_blue_green_worker_owner "$previous_upstream" "$candidate_upstream" \
      "$previous_worker_owner_kind" "$previous_container" "$previous_app_image_id" \
      "$previous_app_sha" "$previous_image_ref" "$candidate_image" "$app_image_id" \
      "$expected_release_sha" "$previous_route_stage"; then
      :
    else
      local worker_handoff_status=$?
      if [[ "$worker_handoff_status" -eq 1 ]]; then
        remove_staged_route_files "$staged_route" "$previous_route_stage" || return 75
        finish_blue_green_route_transition
      fi
      return "$worker_handoff_status"
    fi
    if ! remove_staged_route_files "$previous_route_stage"; then
      echo "Candidate is serving, but the prior Blue-Green route stage could not be removed; automatic slot rotation remains blocked." >&2
      return 1
    fi
    finish_blue_green_route_transition
  fi
  if [[ -n "${BODYCAST_TRAINING_MAINTENANCE_BACKUP:-}" ]]; then
    if ! rm -f -- "$BODYCAST_TRAINING_MAINTENANCE_BACKUP"; then
      echo "Training is serving, but the prior maintenance route backup remains at $BODYCAST_TRAINING_MAINTENANCE_BACKUP." >&2
    fi
    BODYCAST_TRAINING_MAINTENANCE_BACKUP=""
  fi
  cleanup_pre_ddl_recovery_pin_after_serving_commit "$expected_release_sha"
  if [[ "$migration_free_serving" == "true" ]]; then
    echo "Exact migration-free SHA is serving after DB identity, candidate health, and blue-green route verification."
  else
    echo "Training exact-SHA route is serving after V3 marker, immutable image, database identity, and route verification."
  fi
}

cleanup_pre_ddl_recovery_pin_after_serving_commit() {
  local release_sha="$1" recovery_record recovery_image_id recovery_image_pin marker_status
  [[ "$release_sha" =~ ^[a-f0-9]{40}$ && "$SERVING_COMMIT_OCCURRED" == "true" ]] || return 0
  recovery_record="$(git rev-parse --absolute-git-dir)/bodycast-production-pre-ddl-release"
  marker_status=1
  if read_bodycast_release_marker; then marker_status=0; else marker_status=$?; fi
  if [[ "$marker_status" -eq 1 && -f "$recovery_record" && ! -L "$recovery_record" ]] \
    && grep -Fqx "targetSha=$release_sha" "$recovery_record"; then
    recovery_image_id="$(sed -n 's/^previousImageId=//p' "$recovery_record")"
    recovery_image_pin="$(sed -n 's/^previousImagePin=//p' "$recovery_record")"
    [[ -n "$recovery_image_pin" ]] || recovery_image_pin="bodycast-app:rollback"
    if [[ "$recovery_image_id" =~ ^sha256:[a-f0-9]{64}$ \
      && ( "$recovery_image_pin" == "bodycast-app:rollback" \
        || "$recovery_image_pin" =~ ^bodycast-app:rollback-preflight-[1-9][0-9]*-[1-9][0-9]*$ ) \
      && "$(docker image inspect --format '{{.Id}}' "$recovery_image_pin" 2>/dev/null || true)" == "$recovery_image_id" ]]; then
      if docker image rm "$recovery_image_pin" >/dev/null 2>&1; then
        rm -f -- "$recovery_record"
        sync -f "$(dirname "$recovery_record")"
      else
        echo "POST-COMMIT CLEANUP WARNING: prior-app recovery pin remains after successful serving commit." >&2
      fi
    fi
  elif [[ "$marker_status" -ne 1 ]]; then
    echo "POST-COMMIT CLEANUP WARNING: keeping the pre-DDL image pin because the release marker remains present or invalid." >&2
  fi
}

assert_pre_maintenance_migration_state() (
  set -Eeuo pipefail
  local target_sha manifest_id marker_status report_path result_path source_marker_json app_sha
  local -a source_marker_args=()
  result_path="${1:-}"
  [[ "$#" -eq 1 && "$result_path" == /* && -f "$result_path" && ! -L "$result_path" ]] || {
    echo "Pre-maintenance evidence output path is missing or unsafe." >&2; exit 1;
  }
  target_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
  manifest_id="${BODYCAST_PRODUCTION_MIGRATION_MANIFEST_ID:-}"
  [[ "$target_sha" =~ ^[a-f0-9]{40}$ ]] || { echo "Pre-maintenance checks require the exact release SHA." >&2; exit 1; }
  bodycast_assert_current_main_sha "$target_sha"
  if [[ "$manifest_id" == "training-session-context-v1" ]] \
    && bodycast_verify_exact_maintenance_route >/dev/null 2>&1; then
    # APP_HOST and CADDY_ROUTES_PATH are already validated, readonly, and
    # exported by this entrypoint. Reassigning either here fails under Bash.
    BODYCAST_DEPLOY_SHA="$target_sha" \
      bash "$ROOT_DIR/scripts/production-writer-drain.sh" --restore-captured-app-network || exit 1
  fi
  node --input-type=module - "$ROOT_DIR/scripts/production-migration-manifests.mjs" "$manifest_id" <<'NODE'
import { pathToFileURL } from "node:url";
const [modulePath, id] = process.argv.slice(2);
const { getProductionMigrationManifest } = await import(pathToFileURL(modulePath));
if (getProductionMigrationManifest(id).ciOnly === true) throw new Error("CI-only manifest cannot enter production maintenance.");
NODE
  if read_bodycast_release_marker; then
    if [[ "$manifest_id" == "training-session-context-v1" \
      && "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
      && ( "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" \
        || "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" ) \
      && "$BODYCAST_MARKER_STATE" == "app-ready" ]]; then
      app_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")" \
        || { echo "The running predecessor app release SHA is unavailable." >&2; exit 1; }
      git merge-base --is-ancestor "$app_sha" "$target_sha" \
        || { echo "The retained app-ready release is not an ancestor of the exact Training release." >&2; exit 1; }
      source_marker_json="$(node --input-type=module - "$BODYCAST_MARKER_FILE_PATH" "$app_sha" "$ROOT_DIR" <<'NODE'
import { readFileSync } from "node:fs";
import { validateTrainingMigrationSourceMarkerForHandoff } from "./scripts/production-schema-deploy-handoff.mjs";
const [markerPath, liveAppSha, repositoryPath] = process.argv.slice(2);
const marker = validateTrainingMigrationSourceMarkerForHandoff(readFileSync(markerPath, "utf8"), { liveAppSha, repositoryPath });
process.stdout.write(marker === null ? "" : JSON.stringify({ ...marker, liveAppSha }));
NODE
      )" || { echo "The retained app-ready marker is not an exact compatible predecessor." >&2; exit 1; }
      if [[ -n "$source_marker_json" ]]; then
        source_marker_args=(--source-release-marker-json "$source_marker_json")
      fi
    fi
  else
    marker_status=$?
    [[ "$marker_status" -eq 1 ]] || { echo "Release-marker state is unknown; maintenance is blocked." >&2; exit 1; }
  fi

  report_path="$(mktemp /tmp/bodycast-pre-maintenance-report.XXXXXX)"
  chmod 0600 "$report_path"
  trap 'rm -f -- "$report_path"' EXIT
  node "$ROOT_DIR/scripts/production-db-preflight.mjs" --manifest "$manifest_id" \
    | BODYCAST_DB_PREFLIGHT_MANIFEST="$manifest_id" bash "$ROOT_DIR/scripts/production-db-target.sh" \
      --pre-maintenance-snapshot bodycast-db-prod > "$report_path"
  if ! node "$ROOT_DIR/scripts/production-migration-preflight.mjs" --pre-maintenance \
    --manifest "$manifest_id" --release-sha "$target_sha" --repository "$ROOT_DIR" --report "$report_path" \
    "${source_marker_args[@]}" > "$result_path"; then
    echo "Read-only pre-maintenance database, schema, ownership, recovery-topology, or manifest checks failed; maintenance was not entered." >&2
    exit 1
  fi
  node --input-type=module - "$result_path" "$target_sha" "$manifest_id" <<'NODE'
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
const [resultPath, releaseSha, manifestId] = process.argv.slice(2);
const result = JSON.parse(readFileSync(resultPath, "utf8"));
if (result.manifestId !== manifestId || result.readyForPreMaintenance !== true
  || result.readyForOwnerAuthorization !== false || !Array.isArray(result.blockers) || result.blockers.length !== 0) {
  throw new Error("Cannot bind an unsuccessful or wrong-manifest pre-maintenance result.");
}
const temporaryPath = `${resultPath}.bound-${process.pid}`;
try {
  writeFileSync(temporaryPath, `${JSON.stringify({ ...result, preflightMode: "pre-maintenance", releaseSha })}\n`,
    { encoding: "utf8", mode: 0o600, flag: "wx" });
  renameSync(temporaryPath, resultPath);
  chmodSync(resultPath, 0o600);
} finally {
  try { unlinkSync(temporaryPath); } catch (error) { if (error?.code !== "ENOENT") throw error; }
}
NODE
  bodycast_assert_current_main_sha "$target_sha"
  echo "Exact-SHA read-only pre-maintenance DB/schema/Profile 1 and recovery-topology gates passed under the production release lock."
)

enter_maintenance() {
  local preflight_result_path live_serving_upstream
  preflight_result_path=""
  if [[ -n "${BODYCAST_PRODUCTION_MIGRATION_MANIFEST_ID:-}" ]]; then
    [[ "${BODYCAST_CAPTURE_PRE_DDL_RELEASE:-0}" == "1" ]] || {
      echo "Migration maintenance requires the existing owner-authorized prior-app capture path." >&2; return 1;
    }
    preflight_result_path="$(mktemp /tmp/bodycast-pre-maintenance-result.XXXXXX)" || return 1
    chmod 0600 "$preflight_result_path"
    if ! assert_pre_maintenance_migration_state "$preflight_result_path"; then
      rm -f -- "$preflight_result_path"
      return 1
    fi
    if ! capture_pre_ddl_previous_release "$preflight_result_path"; then
      rm -f -- "$preflight_result_path"
      return 1
    fi
    rm -f -- "$preflight_result_path"
    bodycast_assert_current_main_sha "${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}" || return 1
    if bodycast_verify_exact_maintenance_route >/dev/null 2>&1; then
      maintenance_marker="$(bodycast_maintenance_marker_from_route)" || return 1
      bodycast_probe_public_maintenance "$maintenance_marker" || return 1
    else
      if ! live_serving_upstream="$(bodycast_serving_upstream_from_route_file 2>/dev/null)" \
        || ! bodycast_verify_exact_serving_route "$live_serving_upstream"; then
        echo "Current BodyCast traffic route is neither serving nor verified maintenance." >&2
        return 1
      fi
      publish_maintenance_route || return 1
    fi
  else
    if ! publish_maintenance_route; then
      return 1
    fi
    capture_pre_ddl_previous_release
  fi
  if [[ "${BODYCAST_PRESERVE_PRIOR_APP:-0}" == "1" ]]; then
    [[ "${BODYCAST_PRODUCTION_MIGRATION_MANIFEST_ID:-}" == "training-session-context-v1" ]] || {
      echo "Preserving the prior app is supported only for the exact Training schema migration manifest." >&2
      return 1
    }
    bodycast_drain_training_migration_worker || return 1
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --isolate-preserved-app
  else
    # The background worker writes to PostgreSQL, so it stops with restart disabled and is detached before the serving
    # app is removed. The serve step recreates it from compose, which reattaches the declared networks.
    stop_old_app || return 1
    bodycast_stop_worker_owner || { echo "The background worker could not be stopped for maintenance." >&2; return 1; }
    detach_stopped_maintenance_worker || return 1
  fi
}

if [[ "$MODE" == "maintenance" ]]; then
  enter_maintenance
  if [[ "${BODYCAST_PRESERVE_PRIOR_APP:-0}" == "1" ]]; then
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert-preserved-app-isolated
    echo "Traffic is in maintenance mode; the exact prior app remains running but isolated, and PostgreSQL writers are drained."
  else
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert
    echo "Traffic is in maintenance mode; the old app container is removed and PostgreSQL writers are drained."
  fi
  exit 0
fi

if [[ "$MODE" == "check" ]]; then
  compose --profile tools build migrate
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v4-traffic-check.mjs --profile-id "$CHECK_PROFILE_ID"
  exit 0
fi

if [[ "$MODE" == "v3-postflight" ]]; then
  require_ready_release_marker
  bodycast_verify_exact_maintenance_route
  maintenance_marker="$(bodycast_maintenance_marker_from_route)"
  bodycast_probe_public_maintenance "$maintenance_marker"
  compose --profile tools build migrate
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v3-postflight.mjs --profile-id 1
  echo "Unified V3 postflight passed while traffic remains in maintenance; V4 activation/replay is still separate."
  exit 0
fi

if [[ "$MODE" == "full-history-recalculate" ]]; then
  expected_release_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
  [[ "$expected_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Owner-authorized full-history recalculation requires a full exact release SHA." >&2
    exit 1
  }
  require_ready_release_marker
  read_bodycast_release_marker || { echo "Full-history recalculation could not read the release marker." >&2; exit 1; }
  [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]] || {
    echo "Full-history recalculation is blocked because the app-ready marker belongs to another SHA." >&2
    exit 1
  }
  bodycast_assert_current_main_sha "$expected_release_sha"
  bodycast_verify_exact_maintenance_route
  maintenance_marker="$(bodycast_maintenance_marker_from_route)"
  bodycast_probe_public_maintenance "$maintenance_marker"
  candidate_image_id="$(docker inspect --format '{{.Image}}' "$APP_CONTAINER")"
  [[ "$candidate_image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || {
    echo "The candidate app image identity is not an immutable image digest." >&2
    exit 1
  }

  # Stop the app so recalculation DML cannot race persistent application writers.
  stop_old_app
  bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert
  bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"
  bodycast_assert_current_main_sha "$expected_release_sha"
  [[ "$(git rev-parse HEAD)" == "$expected_release_sha" ]] || {
    echo "The checked-out deployed revision differs from the exact recalculation release SHA." >&2
    exit 1
  }
  [[ "$(docker image inspect --format '{{.Id}}' bodycast-app:latest)" == "$candidate_image_id" ]] || {
    echo "The immutable deployed app image changed before full-history recalculation." >&2
    exit 1
  }
  bodycast_verify_exact_maintenance_route
  bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert

  compose --profile tools build migrate
  # Building the migrator may take long enough for canonical main to advance.
  # Revalidate the owner-authorized release immediately before its first DML.
  bodycast_assert_current_main_sha "$expected_release_sha"
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/production-full-history-recalculate.mjs \
    --full-history-recalculate --owner-authorized --profile-id 1
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v3-postflight.mjs --profile-id 1

  bodycast_assert_current_main_sha "$expected_release_sha"
  [[ "$(docker image inspect --format '{{.Id}}' bodycast-app:latest)" == "$candidate_image_id" ]] || {
    echo "The immutable candidate image changed after full-history recalculation." >&2
    exit 1
  }
  BODYCAST_DEPLOY_SHA="$expected_release_sha" compose up -d --no-deps --no-build app
  bash "$ROOT_DIR/scripts/production-app-container-health-wait.sh" "$expected_release_sha" "$candidate_image_id"
  echo "Owner-authorized full-history recalculation and Unified V3 postflight completed; traffic remains in maintenance."
  exit 0
fi

if [[ "$MODE" == "migration-free-serving" ]]; then
  requested_release_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
  [[ "$requested_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Migration-free serving requires an exact requested release SHA." >&2; exit 1;
  }
  serve_training_release "$requested_release_sha" true
  exit 0
fi

if [[ "$MODE" == "serve" ]]; then
  requested_release_sha="$BODYCAST_DEPLOY_SHA"
  [[ -n "$requested_release_sha" ]] || requested_release_sha="$DEPLOY_SHA"
  [[ "$requested_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Serving requires an exact requested release SHA." >&2; exit 1;
  }
  serve_training_release "$requested_release_sha"
  exit $?
fi
