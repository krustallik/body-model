#!/usr/bin/env bash
# Maintenance/serving route gate for the Forecast V2 + Unified V4 release.
set -Eeuo pipefail

MODE="${1:-}"
bodycast_v4_cutover_phase="arguments"
report_bodycast_v4_cutover_failure() {
  local status=$?
  if [[ "$MODE" == "v4-post-ddl-backup" ]] && (( status != 0 )); then
    printf 'BODYCAST_V4_CUTOVER_FAILURE phase=%s status=%s\n' "$bodycast_v4_cutover_phase" "$status" >&2
  fi
}
if [[ "$MODE" == "v4-post-ddl-backup" ]]; then trap report_bodycast_v4_cutover_failure EXIT; fi
ROOT_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
cd "$ROOT_DIR"

readonly COMPOSE_FILE="docker-compose.prod.yml"
APP_CONTAINER="bodycast-app-prod"
readonly DB_CONTAINER="bodycast-db-prod"
readonly APP_HOST="${APP_HOST:?APP_HOST is required}"
CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:?CADDY_ROUTES_PATH is required}"
bodycast_v4_cutover_phase="route-setup"
source "${ROOT_DIR}/scripts/production-route-path.sh"
bodycast_canonicalize_routes_path || exit 1
readonly CADDY_ROUTES_PATH
export APP_HOST CADDY_ROUTES_PATH
bodycast_v4_cutover_phase="release-lock-setup"
source "${ROOT_DIR}/scripts/production-release-marker.sh"
source "${ROOT_DIR}/scripts/deploy-main-freshness.sh"
source "${ROOT_DIR}/scripts/production-release-lock.sh"
source "${ROOT_DIR}/scripts/production-v4-recovered-release.sh"
source "${ROOT_DIR}/scripts/production-db-identity.sh"
source "${ROOT_DIR}/scripts/production-deploy-attestation.sh"

bodycast_v4_cutover_phase="app-host-validation"
[[ "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "APP_HOST is invalid." >&2; exit 1; }
bodycast_v4_cutover_phase="mode-validation"
[[ "$MODE" == "maintenance" || "$MODE" == "check" || "$MODE" == "v3-postflight" || "$MODE" == "full-history-recalculate" || "$MODE" == "serve" || "$MODE" == "migration-free-serving" || "$MODE" == "activate-v4-and-serve" || "$MODE" == "v4-post-ddl-backup" ]] || {
  echo "Usage: APP_HOST=... CADDY_ROUTES_PATH=... bash scripts/production-traffic-cutover.sh maintenance|check|v3-postflight|full-history-recalculate|serve|migration-free-serving|activate-v4-and-serve|v4-post-ddl-backup" >&2
  exit 1
}

bodycast_v4_cutover_phase="release-lock"
bodycast_acquire_production_release_lock
bodycast_v4_cutover_phase="route-primitives"
source "${ROOT_DIR}/scripts/production-route-primitives.sh"

blue_green_serving="${BODYCAST_BLUE_GREEN_SERVING:-0}"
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
  loaded_previous_upstream="$(bodycast_current_serving_upstream)" || exit 1
  [[ "$loaded_previous_upstream" == "$previous_upstream" ]] || {
    echo "The authorized previous upstream differs from the exact loaded Caddy route." >&2
    exit 1
  }
  bodycast_assert_blue_green_rotation_supported || exit 1
fi

if [[ "$MODE" == "v4-post-ddl-backup" ]]; then
  bodycast_v4_cutover_phase="backup-host"
  if BODYCAST_PRODUCTION_RELEASE_LOCK_HELD=1 bash "$ROOT_DIR/scripts/production-v4-post-ddl-backup-host.sh"; then
    exit 0
  else
    cutover_status=$?
    exit "$cutover_status"
  fi
fi

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }

require_ready_release_marker() {
  local marker_status app_release_sha
  if read_bodycast_release_marker; then
    marker_status=0
  else
    marker_status=$?
  fi
  [[ "$marker_status" -eq 0 && "$BODYCAST_MARKER_STATE" == "app-ready" ]] || {
    echo "The exact-SHA app-ready marker is required for this rollout step." >&2
    return 1
  }
  app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")"
  [[ "$app_release_sha" == "$BODYCAST_MARKER_RELEASE_SHA" ]] || {
    echo "Running app SHA differs from the release marker." >&2
    return 1
  }
  [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$APP_CONTAINER")" == "healthy" ]] || {
    echo "The exact-SHA app is not healthy." >&2
    return 1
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
    if ! docker update --restart=no "$APP_CONTAINER" >/dev/null; then stop_failed=1; fi
    if ! compose stop app >/dev/null 2>&1; then stop_failed=1; fi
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
      if ! compose rm --force app >/dev/null 2>&1; then stop_failed=1; fi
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
  if ! docker exec gymbeam-caddy caddy reload \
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
      -e "s/^targetSha=[a-f0-9]{40}$/targetSha=$target_sha/" \
      -e "s/^previousContainerId=[a-f0-9]{64}$/previousContainerId=$previous_container_id/" \
      "$record_path")"
    [[ "$normalized_existing_capture" == "$capture_text" ]] || {
      echo "The existing pre-DDL recovery capture differs from fresh live app or database provenance; it was preserved for review." >&2
      return 1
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
    docker image tag "$previous_image_id" bodycast-app:rollback
    pinned_id="$(docker image inspect --format '{{.Id}}' bodycast-app:rollback)"
    [[ "$pinned_id" == "$previous_image_id" ]] || { echo "Prior-app image pin does not match the captured immutable image." >&2; return 1; }
  fi
  record_tmp="$(mktemp "$git_dir/bodycast-production-pre-ddl-release.new.XXXXXX")"
  trap 'rm -f -- "$record_tmp"' RETURN
  chmod 600 "$record_tmp"
  printf '%s\n' "$capture_text" > "$record_tmp"
  sync -f "$record_tmp"
  if [[ "$existing_capture" == "true" ]]; then
    mv -f -- "$record_tmp" "$record_path"
  else
    ln -- "$record_tmp" "$record_path"
  fi
  rm -f -- "$record_tmp"
  sync -f "$git_dir"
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
  # Staged bytes are validated before the final canonical-main fence. No route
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
      echo "Refusing stale release SHA after the fenced currentness check." >&2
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
  # durable maintenance-route backup until the database fence commits.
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
interrupt_blue_green_route_transition() {
  local exit_status="$1" route_parent
  trap '' INT TERM
  if [[ "$blue_green_route_transition_active" == "true" ]]; then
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
  if ! bodycast_verify_exact_serving_route "$previous_upstream" \
    || ! bodycast_probe_public_current_app; then
    mark_blue_green_route_unknown
    return 1
  fi
  SERVING_COMMIT_OCCURRED=false
  blue_green_route_state_verified=true
  echo "Prior app route was restored and confirmed healthy after the candidate probe failed." >&2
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
  if ! bodycast_verify_exact_serving_route "$previous_upstream" \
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
  local fence_status fence_route_budget_ms app_release_sha app_health expected_raw_source_fingerprint expected_health_sync_audit_retention_baseline expected_health_sync_audit_prune_events expected_prisma_database_identity serving_db_identity stepper_diagnostic_workout_id target_strength_session_id require_absent_marker=false route_marker_sha migration_free_marker_mode=none blue_green_publish_status
  local blue_green_serving="${BODYCAST_BLUE_GREEN_SERVING:-0}" previous_route_stage expected_previous_identity previous_app_identity
  stepper_diagnostic_workout_id=""
  target_strength_session_id=""
  local recovered_v4_release=false recovery_marker_path recovery_marker_digest
  previous_route_stage=""

  [[ "$expected_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Training serving requires an exact requested release SHA." >&2; return 1;
  }
  route_marker_sha="$expected_release_sha"
  bodycast_assert_current_main_sha "$expected_release_sha"
  git cat-file -e "$expected_release_sha:prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql" 2>/dev/null || {
    echo "The exact requested SHA does not contain the Training queue migration." >&2; return 1;
  }
  if [[ "$migration_free_serving" != "true" && "${BODYCAST_RECOVERED_V4_SERVE:-0}" != "1" ]]; then
    require_ready_release_marker || return 1
  fi
  if [[ "$migration_free_serving" == "true" ]]; then
    [[ "$blue_green_serving" == "0" || "$blue_green_serving" == "1" ]] || {
      echo "Blue-green serving mode must be 0 or 1." >&2; return 1;
    }
    [[ "${BODYCAST_MIGRATION_FREE_SERVE:-0}" == "1" ]] || {
      echo "Migration-free serving requires the owner-authorized release runner context." >&2; return 1;
    }
    bodycast_assert_migration_free_attestation_receipt "$expected_release_sha" \
      "${BODYCAST_RELEASE_WORKFLOW_RUN_ID:-}" "${BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT:-}" || return 1
    migration_free_marker_mode="${BODYCAST_MIGRATION_FREE_MARKER_MODE:-none}"
    [[ "$migration_free_marker_mode" == "none" || "$migration_free_marker_mode" == "auth" \
      || "$migration_free_marker_mode" == "training" ]] || {
      echo "Migration-free release marker mode is malformed." >&2; return 1;
    }
    if [[ "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" ]]; then
      BODYCAST_AUTH_MULTIUSER_SERVE=1
    else
      BODYCAST_AUTH_MULTIUSER_SERVE=0
    fi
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
      else
        [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
          && "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" ]] || {
          echo "Training migration-free serving requires a Training V3 handoff marker." >&2
          return 1
        }
      fi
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
    if [[ "$blue_green_serving" != "1" ]]; then
      expected_raw_source_fingerprint="${BODYCAST_EXPECTED_RAW_SOURCE_FINGERPRINT:-}"
      [[ "$expected_raw_source_fingerprint" =~ ^[a-f0-9]{64}$ ]] || {
        echo "Legacy migration-free serving requires the exact pre-deploy raw-source fingerprint." >&2; return 1;
      }
      expected_health_sync_audit_retention_baseline="${BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE:-}"
      expected_health_sync_audit_prune_events="${BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS:-}"
      [[ "$expected_health_sync_audit_retention_baseline" == \{*\} \
        && "$expected_health_sync_audit_prune_events" == \[*\] ]] || {
        echo "Legacy migration-free serving requires the captured HealthSyncAudit retention baseline and candidate cleanup evidence." >&2; return 1;
      }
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
    [[ "${BODYCAST_EXPECTED_PREVIOUS_APP_SHA:-}" =~ ^[a-f0-9]{40}$ \
      && "${BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID:-}" =~ ^sha256:[a-f0-9]{64}$ \
      && "${BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID:-}" =~ ^[a-f0-9]{64}$ ]] || {
      echo "Blue-green serving requires the exact captured prior app SHA/image/container identity." >&2; return 1;
    }
    expected_previous_identity="${BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID}|${BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID}|${BODYCAST_EXPECTED_PREVIOUS_APP_SHA}|running|healthy"
    previous_app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$previous_container")"
    [[ "$previous_app_identity" == "$expected_previous_identity" ]] || {
      echo "The prior app identity/health changed before the blue-green route transition." >&2; return 1;
    }
    bodycast_verify_exact_serving_route "$previous_upstream"
    bodycast_probe_public_current_app
  fi
  if [[ "$migration_free_serving" == "true" ]]; then
    app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$candidate_container")"
    app_health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$candidate_container")"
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
    if [[ "$blue_green_serving" != "1" ]]; then
      if ! timeout 20m docker compose -f "$COMPOSE_FILE" --profile tools run --rm --no-deps \
        -e BODYCAST_EXPECTED_PRISMA_DB_IDENTITY="$expected_prisma_database_identity" --entrypoint node migrate \
        /app/scripts/unified-v4-traffic-check.mjs --profile-id 1 --wait-training-refresh-current; then
        echo "Training or Unified V4 currentness is stale; traffic remains in maintenance. Run the separately authorized data operation before serving." >&2
        return 1
      fi
      bodycast_assert_production_db_identity_unchanged "${BODYCAST_EXPECTED_DB_IDENTITY:-}" || return 1
    fi
  fi
  if [[ "$recovered_v4_release" == "true" ]]; then
    bodycast_assert_completed_v4_recovery_for_release "$expected_release_sha"
  fi
  if [[ "$migration_free_serving" != "true" && "$recovered_v4_release" != "true" ]]; then
    serving_db_identity="$(bodycast_capture_production_db_identity "$DB_CONTAINER")" || return 1
    expected_prisma_database_identity="$(bodycast_production_db_endpoint_from_identity "$serving_db_identity")" || return 1
    if ! timeout 20m docker compose -f "$COMPOSE_FILE" --profile tools run --rm --no-deps \
      -e "BODYCAST_EXPECTED_PRISMA_DB_IDENTITY=$expected_prisma_database_identity" --entrypoint node migrate \
      /app/scripts/unified-v4-traffic-check.mjs --profile-id 1 --wait-training-refresh-current; then
      echo "Training refresh and Unified V4 did not converge; traffic remains in maintenance." >&2
      return 1
    fi
    bodycast_assert_production_db_identity_unchanged "$serving_db_identity" || return 1
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    bodycast_stage_serving_route_config "$candidate_upstream"
    staged_route="$BODYCAST_ROUTE_STAGE_PATH"
    bodycast_stage_serving_route_config "$previous_upstream"
    previous_route_stage="$BODYCAST_ROUTE_STAGE_PATH"
  else
    bodycast_stage_serving_route_config
    staged_route="$BODYCAST_ROUTE_STAGE_PATH"
  fi
  # Ordinary blue-green app-only releases use schema/DB identity and health
  # gates. Profile-scoped currentness and its write fence remain for explicit
  # serving/data operations below.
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
    elif [[ "$migration_free_serving" == "true" ]]; then
      timeout 425s docker compose -f "$COMPOSE_FILE" --profile tools run --rm --no-deps --interactive --no-TTY \
        -e BODYCAST_EXPECTED_PRISMA_DB_IDENTITY="$expected_prisma_database_identity" \
        -e BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_RETENTION_BASELINE="$expected_health_sync_audit_retention_baseline" \
        -e BODYCAST_EXPECTED_HEALTH_SYNC_AUDIT_PRUNE_EVENTS="$expected_health_sync_audit_prune_events" --entrypoint node migrate \
        /app/scripts/unified-v4-traffic-check.mjs \
        --profile-id 1 --hold-currentness-fence --expected-raw-input-fingerprint "$expected_raw_source_fingerprint"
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
      if [[ "$fence_line" == BODYCAST_STEPPER_DIAGNOSTIC_WORKOUT_ID\ * ]]; then
        stepper_diagnostic_workout_id="${fence_line#BODYCAST_STEPPER_DIAGNOSTIC_WORKOUT_ID }"
        [[ "$stepper_diagnostic_workout_id" =~ ^[1-9][0-9]*$ ]] || {
          (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
          exec {fence_input_fd}>&-
          if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
          exec {fence_output_fd}<&-
          echo "Held currentness fence returned an invalid Stepper diagnostic target." >&2
          return 1
        }
        continue
      fi
      if [[ "$fence_line" == BODYCAST_TARGET_STRENGTH_SESSION_ID\ * ]]; then
        target_strength_session_id="${fence_line#BODYCAST_TARGET_STRENGTH_SESSION_ID }"
        [[ "$target_strength_session_id" =~ ^[1-9][0-9]*$ ]] || {
          (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
          exec {fence_input_fd}>&-
          if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
          exec {fence_output_fd}<&-
          echo "Held currentness fence returned an invalid Strength session target." >&2
          return 1
        }
        continue
      fi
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
  if [[ "$migration_free_serving" == "true" && "$blue_green_serving" != "1" \
    && ! "$stepper_diagnostic_workout_id" =~ ^[1-9][0-9]*$ ]]; then
    (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
    exec {fence_input_fd}>&-
    if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
    exec {fence_output_fd}<&-
    remove_staged_route_files "$staged_route" "$previous_route_stage"
    echo "Migration-free serving is blocked because the held fence did not select a Stepper diagnostic target." >&2
    return 1
  fi
  if [[ "$migration_free_serving" == "true" && "$blue_green_serving" != "1" \
    && ! "$target_strength_session_id" =~ ^[1-9][0-9]*$ ]]; then
    (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
    exec {fence_input_fd}>&-
    if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
    exec {fence_output_fd}<&-
    remove_staged_route_files "$staged_route" "$previous_route_stage"
    echo "Migration-free serving is blocked because the held fence did not select the accepted Strength session." >&2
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
  if [[ "$migration_free_serving" == "true" ]]; then
    bodycast_assert_production_db_identity_unchanged "${BODYCAST_EXPECTED_DB_IDENTITY:-}" || {
      (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
      exec {fence_input_fd}>&-
      if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
      exec {fence_output_fd}<&-
      remove_staged_route_files "$staged_route" "$previous_route_stage"
      return 1
    }
    if [[ "$blue_green_serving" == "1" ]]; then
      bodycast_assert_prisma_database_identity_matches "${BODYCAST_EXPECTED_DB_IDENTITY:-}" || {
        (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
        exec {fence_input_fd}>&-
        if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
        exec {fence_output_fd}<&-
        remove_staged_route_files "$staged_route" "$previous_route_stage"
        echo "Prisma database identity changed before the blue-green route publication." >&2
        return 1
      }
    fi
    bodycast_assert_migration_free_attestation_receipt "$expected_release_sha" \
      "${BODYCAST_RELEASE_WORKFLOW_RUN_ID:-}" "${BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT:-}" || {
        (printf 'abort\n' >&"$fence_input_fd") 2>/dev/null || true
        exec {fence_input_fd}>&-
        if wait "$fence_pid"; then fence_status=0; else fence_status=$?; fi
        exec {fence_output_fd}<&-
        remove_staged_route_files "$staged_route" "$previous_route_stage"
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
  elif ! BODYCAST_STEPPER_DIAGNOSTIC_WORKOUT_ID="$stepper_diagnostic_workout_id" \
      BODYCAST_TARGET_STRENGTH_SESSION_ID="$target_strength_session_id" \
      publish_candidate_route "$expected_release_sha" "$marker_digest" "app-ready" "$staged_route" true "$fence_pid" true "$require_absent_marker"; then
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
    echo "Training serving was committed by the PostgreSQL fence, but final marker/route verification failed; the serving route and recovery evidence are retained for operator inspection." >&2
    return 1
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
    expected_serving_upstream="$candidate_upstream"
  else
    expected_serving_upstream="bodycast-app-prod"
  fi
  if ! bodycast_verify_exact_serving_route "$expected_serving_upstream"; then
    if [[ "$migration_free_serving" == "true" ]]; then
      if [[ "$blue_green_serving" == "1" ]]; then
        echo "Migration-free candidate route verification failed after the currentness fence; restoring the prior app route." >&2
        if restore_blue_green_prior_route "$previous_route_stage"; then
          remove_staged_route_files "$previous_route_stage"
          return 1
        fi
        echo "Blue-green route state is UNKNOWN; both app slots remain running." >&2
        return 75
      else
        echo "Migration-free route verification failed after the currentness fence; restoring and confirming maintenance before returning failure." >&2
        if restore_training_maintenance_after_fence_failure; then
          echo "Maintenance is confirmed after the post-fence route verification failure; the candidate remains available for diagnosis." >&2
        else
          echo "Maintenance is UNKNOWN after the post-fence route verification failure; the candidate and route backup remain in place for recovery." >&2
        fi
      fi
    else
      echo "Training serving was committed by the PostgreSQL fence, but final route verification failed; the serving route and recovery evidence are retained for operator inspection." >&2
    fi
    return 1
  fi
  if [[ "$migration_free_serving" == "true" && "$migration_free_marker_mode" == "none" ]]; then
    if [[ "$blue_green_serving" == "1" ]]; then
      if ! remove_staged_route_files "$previous_route_stage"; then
        echo "Candidate is serving, but the prior Blue-Green route stage could not be removed; automatic slot rotation remains blocked." >&2
        return 1
      fi
      finish_blue_green_route_transition
      echo "Exact migration-free SHA is serving after DB identity, candidate health, and blue-green route verification."
      return 0
    fi
    if [[ -n "${BODYCAST_TRAINING_MAINTENANCE_BACKUP:-}" ]]; then
      if ! rm -f -- "$BODYCAST_TRAINING_MAINTENANCE_BACKUP"; then
        echo "POST-COMMIT CLEANUP WARNING: migration-free serving is committed; the prior maintenance route backup remains at $BODYCAST_TRAINING_MAINTENANCE_BACKUP." >&2
      else
        BODYCAST_TRAINING_MAINTENANCE_BACKUP=""
      fi
    fi
    echo "Exact migration-free SHA is serving under unchanged DB/raw-input identity and the held Training/Unified currentness fence."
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
  else
    local marker_backup marker_directory marker_tmp
    marker_directory="$(dirname "$BODYCAST_MARKER_FILE_PATH")"
    marker_backup="$(mktemp "$marker_directory/.bodycast-training-marker-backup.XXXXXX")"
    chmod 0600 "$marker_backup"
    if ! cp -- "$BODYCAST_MARKER_FILE_PATH" "$marker_backup" || ! sync -f "$marker_backup"; then
      rm -f -- "$marker_backup"
      echo "Training serving was committed by the PostgreSQL fence, but marker cleanup could not be prepared; the serving route and release marker are retained for operator inspection." >&2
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
      echo "Training serving was committed by the PostgreSQL fence, but release marker cleanup failed; the serving route and recovery evidence are retained for operator inspection." >&2
      return 1
    fi
    rm -f -- "$marker_backup"
  fi
  if [[ "$blue_green_serving" == "1" ]]; then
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
  if [[ "$migration_free_serving" == "true" && "$blue_green_serving" == "1" ]]; then
    echo "Exact migration-free SHA is serving after DB identity, candidate health, and blue-green route verification."
  elif [[ "$migration_free_marker_mode" == "auth" ]]; then
    echo "Exact Auth app-ready SHA is serving after unchanged DB/raw-input identity and the held Training/Unified currentness fence."
  elif [[ "$migration_free_serving" == "true" ]]; then
    echo "Exact migration-free SHA is serving under unchanged DB/raw-input identity and the held Training/Unified currentness fence."
  else
    echo "Training exact-SHA route is serving after V3 marker, immutable image, and fenced Unified V4 currentness checks."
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
  node --input-type=module - "$ROOT_DIR/scripts/production-migration-manifests.mjs" "$manifest_id" <<'NODE'
import { pathToFileURL } from "node:url";
const [modulePath, id] = process.argv.slice(2);
const { getProductionMigrationManifest } = await import(pathToFileURL(modulePath));
if (getProductionMigrationManifest(id).ciOnly === true) throw new Error("CI-only manifest cannot enter production maintenance.");
NODE
  bodycast_assert_current_main_sha "$target_sha"
  if read_bodycast_release_marker; then
    [[ "$manifest_id" == "training-session-context-v1" \
      && "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
      && "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" \
      && "$BODYCAST_MARKER_STATE" == "app-ready" ]] || {
      echo "Only the exact retained Auth app-ready marker can precede the Training session-context manifest." >&2
      exit 1
    }
    app_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")" \
      || { echo "The running predecessor app release SHA is unavailable." >&2; exit 1; }
    git merge-base --is-ancestor "$app_sha" "$target_sha" \
      || { echo "The retained Auth app-ready release is not an ancestor of the exact Training release." >&2; exit 1; }
    source_marker_json="$(node --input-type=module - "$BODYCAST_MARKER_FILE_PATH" "$app_sha" "$ROOT_DIR" <<'NODE'
import { readFileSync } from "node:fs";
import { validateAuthMarkerForTrainingMigrationHandoff } from "./scripts/production-schema-deploy-handoff.mjs";
const [markerPath, liveAppSha, repositoryPath] = process.argv.slice(2);
const marker = validateAuthMarkerForTrainingMigrationHandoff(readFileSync(markerPath, "utf8"), { liveAppSha, repositoryPath });
process.stdout.write(JSON.stringify({ ...marker, liveAppSha }));
NODE
    )" || { echo "The retained Auth marker is not an exact compatible app-ready predecessor." >&2; exit 1; }
    source_marker_args=(--source-release-marker-json "$source_marker_json")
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
  local preflight_result_path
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
      if ! bodycast_verify_exact_serving_route; then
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
  stop_old_app
}

if [[ "$MODE" == "maintenance" ]]; then
  enter_maintenance
  bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert
  echo "Traffic is in maintenance mode; the old app container is removed and PostgreSQL writers are drained."
  exit 0
fi

if [[ "$MODE" == "check" ]]; then
  compose --profile tools build migrate
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v4-traffic-check.mjs --profile-id 1
  exit 0
fi

if [[ "$MODE" == "v3-postflight" ]]; then
  require_ready_release_marker
  bodycast_verify_exact_maintenance_route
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

inspect_unified_v4_lifecycle() {
  local output
  output="$(compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v4-activate-replay.mjs --inspect-lifecycle --profile-id 1)" || return 1
  case "$output" in
    '{"command":"unified-v4-activate-replay","profileId":1,"state":"v3-ready"}') printf '%s\n' "v3-ready" ;;
    '{"command":"unified-v4-activate-replay","profileId":1,"state":"v4-replayable"}') printf '%s\n' "v4-replayable" ;;
    '{"command":"unified-v4-activate-replay","profileId":1,"state":"v4-current"}') printf '%s\n' "v4-current" ;;
    *) echo "Unified lifecycle inspection returned unknown or malformed evidence." >&2; return 1 ;;
  esac
}

activate_v4_and_serve() {
  local expected_release_sha app_release_sha candidate_image_id candidate_image_after marker_status maintenance_marker marker_digest lifecycle_state lifecycle_state_after expected_raw_fingerprint current_raw_fingerprint
  local expected_binding_b64 expected_replay_stable_state_fingerprint expected_replay_lifecycle_digest migration_run_b64 pre_ddl_raw_fingerprint pg_restore_version
  expected_release_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
  expected_raw_fingerprint="${BODYCAST_V4_REPLAY_INPUT_FINGERPRINT:-}"
  expected_binding_b64="${BODYCAST_V4_RECOVERY_BINDING_B64:-}"
  expected_replay_stable_state_fingerprint="${BODYCAST_V4_EXPECTED_REPLAY_STABLE_STATE_FINGERPRINT:-}"
  expected_replay_lifecycle_digest="${BODYCAST_V4_EXPECTED_REPLAY_LIFECYCLE_DIGEST:-}"
  migration_run_b64="${BODYCAST_V4_MIGRATION_RUN_B64:-}"
  pre_ddl_raw_fingerprint="${BODYCAST_EXPECTED_PRE_DDL_RAW_FINGERPRINT:-}"
  pg_restore_version="${BODYCAST_PG_RESTORE_VERSION:-}"
  [[ "$expected_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Owner-authorized V4 activation requires a full exact release SHA." >&2
    return 1
  }
  [[ "$expected_raw_fingerprint" =~ ^[a-f0-9]{64}$ ]] || {
    echo "V4 activation requires the raw-source fingerprint from the verified post-DDL backup and rehearsal." >&2
    return 1
  }
  [[ "$expected_binding_b64" =~ ^[A-Za-z0-9+/]+=*$ && "$expected_replay_stable_state_fingerprint" =~ ^[a-f0-9]{64}$ \
    && "$expected_replay_lifecycle_digest" =~ ^[a-f0-9]{64}$ \
    && -n "$migration_run_b64" && "$pre_ddl_raw_fingerprint" == "$expected_raw_fingerprint" \
    && "$pg_restore_version" =~ ^pg_restore\ \(PostgreSQL\)\ 17\.[0-9]+$ ]] || {
    echo "V4 activation requires the verified backup binding and isolated rehearsal's deterministic post-replay stable-state fingerprint." >&2
    return 1
  }

  assert_v4_replay_source_unchanged() {
    current_raw_fingerprint="$(bash "$ROOT_DIR/scripts/production-db-data-fingerprint.sh" --production-container "$DB_CONTAINER" --v4-replay-inputs)" || return 1
    [[ "$current_raw_fingerprint" == "$expected_raw_fingerprint" ]] || {
      echo "Production V4 replay-input fingerprint changed after backup rehearsal; activation is blocked." >&2
      return 1
    }
  }

  assert_v4_recovery_boundary() {
    local phase="$1" boundary_tmp observed_json
    boundary_tmp="$(mktemp -d /tmp/bodycast-v4-boundary.XXXXXX)" || return 1
    chmod 700 "$boundary_tmp"
    if ! printf '%s' "$expected_binding_b64" | base64 --decode > "$boundary_tmp/expected.json" \
      || [[ "$(base64 -w0 "$boundary_tmp/expected.json")" != "$expected_binding_b64" ]]; then
      rm -rf -- "$boundary_tmp"
      echo "Verified V4 recovery binding is not canonical base64." >&2
      return 1
    fi
    if ! observed_json="$(BODYCAST_PRODUCTION_RELEASE_LOCK_HELD=1 BODYCAST_V4_CANDIDATE_APP_IMAGE_ID="$candidate_image_id" \
      BODYCAST_V4_MIGRATION_RUN_B64="$migration_run_b64" BODYCAST_EXPECTED_PRE_DDL_RAW_FINGERPRINT="$pre_ddl_raw_fingerprint" \
      BODYCAST_PG_RESTORE_VERSION="$pg_restore_version" bash "$ROOT_DIR/scripts/production-v4-post-ddl-backup-host.sh" snapshot-only)"; then
      rm -rf -- "$boundary_tmp"
      echo "Fresh read-only V4 production boundary capture failed." >&2
      return 1
    fi
    printf '%s\n' "$observed_json" > "$boundary_tmp/observed.json"
    if ! node "$ROOT_DIR/scripts/production-v4-recovery.mjs" --assert-replay-boundary \
      "$boundary_tmp/expected.json" "$boundary_tmp/observed.json" "$phase" "$expected_replay_stable_state_fingerprint" \
      "$expected_replay_lifecycle_digest" >/dev/null; then
      rm -rf -- "$boundary_tmp"
      return 1
    fi
    rm -rf -- "$boundary_tmp"
  }

  # A route-file failure can happen after V4 replay has committed and v4-ready
  # was durably written. Reconcile that state by repeating only read-only
  # readiness checks and route publication; never repeat activation/replay.
  if read_bodycast_release_marker; then
    marker_status=0
    if [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" \
      && "$BODYCAST_MARKER_STATE" == "v4-ready" ]]; then
      bodycast_assert_current_main_sha "$expected_release_sha"
      marker_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
      bodycast_verify_exact_maintenance_route
      maintenance_marker="$(bodycast_maintenance_marker_from_route)"
      bodycast_probe_public_maintenance "$maintenance_marker"
      assert_v4_replay_source_unchanged
      local app_identity app_id app_image app_sha app_state app_health
      app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{.State.Health.Status}}' "$APP_CONTAINER")"
      IFS='|' read -r app_id app_image app_sha app_state app_health <<< "$app_identity"
      [[ "$app_id" =~ ^[a-f0-9]{64}$ && "$app_image" =~ ^sha256:[a-f0-9]{64}$ \
        && "$app_sha" == "$expected_release_sha" && "$app_state" == "running" && "$app_health" == "healthy" \
        && "$(docker image inspect --format '{{.Id}}' bodycast-app:latest)" == "$app_image" ]] || {
        echo "The v4-ready route resume requires the exact healthy app and matching immutable image pin." >&2
        return 1
      }
      compose --profile tools build migrate
      compose --profile tools run --rm --no-deps --entrypoint node migrate \
        /app/scripts/unified-v4-traffic-check.mjs --profile-id 1
      bodycast_assert_current_main_sha "$expected_release_sha"
      assert_bodycast_release_marker_matches "$expected_release_sha" "v4-ready" "$marker_digest"
      SERVING_COMMIT_OCCURRED=false
      publish_candidate_route "$expected_release_sha" "$marker_digest"
      cleanup_pre_ddl_recovery_pin_after_serving_commit "$expected_release_sha"
      return 0
    fi
  else
    marker_status=$?
  fi

  require_ready_release_marker
  [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" ]] || {
    echo "V4 activation is blocked because the app-ready marker belongs to another SHA." >&2
    return 1
  }
  bodycast_assert_current_main_sha "$expected_release_sha"
  bodycast_verify_exact_maintenance_route
  maintenance_marker="$(bodycast_maintenance_marker_from_route)"
  bodycast_probe_public_maintenance "$maintenance_marker"

  # Capture the exact immutable app image before removing its container. It is
  # restarted only from that same image after V4 passes, still behind maintenance.
  candidate_image_id="$(docker inspect --format '{{.Image}}' "$APP_CONTAINER")"
  [[ "$candidate_image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || {
    echo "The candidate app image identity is not an immutable image digest." >&2
    return 1
  }

  compose --profile tools build migrate
  lifecycle_state="$(inspect_unified_v4_lifecycle)" || return 1
  if [[ "$lifecycle_state" == "v3-ready" ]]; then
    compose --profile tools run --rm --no-deps --entrypoint node migrate \
      /app/scripts/unified-v3-postflight.mjs --profile-id 1
  fi

  # Stop/remove the app so the fixed topology can prove there are no persistent
  # database writers while activation/replay runs. Any failure remains under
  # maintenance with the release marker intact.
  stop_old_app
  bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert
  bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"

  # Recheck all mutable release/database predicates immediately before V4 DML.
  bodycast_assert_current_main_sha "$expected_release_sha"
  if read_bodycast_release_marker; then
    marker_status=0
  else
    marker_status=$?
  fi
  [[ "$marker_status" -eq 0 \
    && "$BODYCAST_MARKER_RELEASE_SHA" == "$expected_release_sha" \
    && "$BODYCAST_MARKER_STATE" == "app-ready" ]] || {
    echo "V4 activation is blocked by a missing, conflicting, or changed migration/recovery marker." >&2
    return 1
  }
  [[ "$(git rev-parse HEAD)" == "$expected_release_sha" ]] || {
    echo "The checked-out deployed revision differs from the exact V4 release SHA." >&2
    return 1
  }
  candidate_image_after="$(docker image inspect --format '{{.Id}}' bodycast-app:latest)"
  [[ "$candidate_image_after" == "$candidate_image_id" ]] || {
    echo "The immutable deployed app image changed before V4 activation." >&2
    return 1
  }
  bodycast_verify_exact_maintenance_route
  bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert
  bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"
  lifecycle_state_after="$(inspect_unified_v4_lifecycle)" || return 1
  [[ "$lifecycle_state_after" == "$lifecycle_state" ]] || {
    echo "Unified lifecycle changed between inspection and V4 activation." >&2
    return 1
  }
  if [[ "$lifecycle_state_after" == "v3-ready" ]]; then
    compose --profile tools run --rm --no-deps --entrypoint node migrate \
      /app/scripts/unified-v3-postflight.mjs --profile-id 1
  fi

  assert_v4_replay_source_unchanged

  # Rebind the complete live DB/schema/history/raw-data state to the verified
  # backup and rehearsal immediately before the owner-authorized V4 DML.
  assert_v4_recovery_boundary before-replay

  # Lifecycle/schema checks are read-only but can take long enough for canonical main
  # to advance. Refresh it as the final gate immediately before V4 DML.
  bodycast_assert_current_main_sha "$expected_release_sha"

  # This fixed owner-authorized execution path holds the global flock from the
  # first V3 check through activation, postflight, app restart, and serving.
  if [[ "$lifecycle_state_after" != "v4-current" ]]; then
    compose --profile tools run --rm --no-deps --entrypoint node migrate \
      /app/scripts/unified-v4-activate-replay.mjs --activate-v4 --owner-authorized --profile-id 1
  else
    echo "Unified V4 is already current; resume serving without repeating production replay."
  fi
  assert_v4_replay_source_unchanged
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v4-traffic-check.mjs --profile-id 1

  # Confirm the actual replay matches the isolated rehearsal before restarting
  # the application or changing the maintenance route.
  assert_v4_recovery_boundary after-replay

  bodycast_assert_current_main_sha "$expected_release_sha"
  [[ "$(docker image inspect --format '{{.Id}}' bodycast-app:latest)" == "$candidate_image_id" ]] || {
    echo "The immutable candidate image changed after V4 activation." >&2
    return 1
  }
  BODYCAST_DEPLOY_SHA="$expected_release_sha" compose up -d --no-deps --no-build app
  bash "$ROOT_DIR/scripts/production-app-container-health-wait.sh" "$expected_release_sha" "$candidate_image_id"
  compose --profile tools run --rm --no-deps --entrypoint node migrate \
    /app/scripts/unified-v4-traffic-check.mjs --profile-id 1
  bodycast_assert_current_main_sha "$expected_release_sha"
  write_bodycast_release_marker "$expected_release_sha" v4-ready
  marker_status=0
  SERVING_COMMIT_OCCURRED=false
  publish_candidate_route
  if [[ "$SERVING_COMMIT_OCCURRED" == "true" ]]; then
    cleanup_pre_ddl_recovery_pin_after_serving_commit "$expected_release_sha"
  fi
}

if [[ "$MODE" == "activate-v4-and-serve" ]]; then
  activate_v4_and_serve
  echo "Unified V4 activation/replay, currentness gates, and exact-SHA serve completed under one production lock."
  exit 0
fi

if [[ "$MODE" == "migration-free-serving" ]]; then
  requested_release_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
  [[ "$requested_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Migration-free serving requires an exact requested release SHA." >&2; exit 1;
  }
  git cat-file -e "$requested_release_sha:prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql" 2>/dev/null || {
    echo "Migration-free serving is restricted to the exact Training mutation-ledger release lineage." >&2; exit 1;
  }
  serve_training_release "$requested_release_sha" true
  exit 0
fi

if [[ "$MODE" == "serve" ]]; then
  requested_release_sha="$BODYCAST_DEPLOY_SHA"
  [[ -n "$requested_release_sha" ]] || requested_release_sha="$DEPLOY_SHA"
  [[ "$requested_release_sha" =~ ^[a-f0-9]{40}$ ]] || {
    echo "Serving requires an exact requested release SHA for migration-tree classification." >&2; exit 1;
  }
  git cat-file -e "$requested_release_sha^{commit}" 2>/dev/null || {
    echo "Serving is blocked because the exact release tree is unavailable; migration lineage cannot be classified." >&2; exit 1;
  }
  if git cat-file -e "$requested_release_sha:prisma/migrations/20261016120000_training_mutation_ledger_queue/migration.sql" 2>/dev/null; then
    serve_training_release "$requested_release_sha"
    exit $?
  fi
fi

app_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$APP_CONTAINER")"
[[ "$app_status" == "healthy" ]] || { echo "Forecast V2 serving requires a healthy app container." >&2; exit 1; }
app_release_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")"
expected_release_sha="${BODYCAST_DEPLOY_SHA:-${DEPLOY_SHA:-}}"
[[ "$expected_release_sha" =~ ^[a-f0-9]{40}$ && "$app_release_sha" == "$expected_release_sha" ]] || {
  echo "Forecast V2 serving requires the healthy app to match the exact requested release SHA." >&2; exit 1;
}
bodycast_verify_exact_maintenance_route
marker_status=1
if read_bodycast_release_marker; then
  marker_status=0
else
  marker_status=$?
fi
if [[ "$marker_status" -eq 0 ]]; then
  [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$app_release_sha" \
    && "$BODYCAST_MARKER_STATE" == "v4-ready" ]] || {
    echo "Serving is blocked: the running exact-SHA app does not satisfy the pending schema-cutover marker." >&2
    exit 1
  }
elif [[ "$marker_status" -ne 1 ]]; then
  echo "Serving is blocked by an invalid release marker." >&2
  exit 1
fi
compose --profile tools build migrate
compose --profile tools run --rm --no-deps --entrypoint node migrate \
  /app/scripts/unified-v4-traffic-check.mjs --profile-id 1
publish_candidate_route
exit 0
