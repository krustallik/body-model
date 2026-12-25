#!/usr/bin/env bash
# Exact-SHA production app release. Ordinary deploy is migration-free.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
cd "$ROOT_DIR"

readonly COMPOSE_FILE="docker-compose.prod.yml"
readonly CANDIDATE_COMPOSE_FILE="docker-compose.candidate.prod.yml"
APP_SERVICE="app"
APP_CONTAINER="bodycast-app-prod"
readonly DB_CONTAINER="bodycast-db-prod"
CURRENT_IMAGE="bodycast-app:latest"
# Keep the per-deploy app image separate from the immutable pre-DDL image pin
# consumed by production-database-cutback.sh.
readonly DEPLOY_ROLLBACK_IMAGE="bodycast-app:deploy-rollback"
readonly APP_HOST="${APP_HOST:?APP_HOST is required}"
CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:?CADDY_ROUTES_PATH is required}"
source "$ROOT_DIR/scripts/production-route-path.sh"
bodycast_canonicalize_routes_path || exit 1
readonly CADDY_ROUTES_PATH
export APP_HOST CADDY_ROUTES_PATH
source "$ROOT_DIR/scripts/production-release-marker.sh"
read_release_marker() {
  if read_bodycast_release_marker; then return 0; else return $?; fi
}
source "$ROOT_DIR/scripts/deploy-main-freshness.sh"
source "$ROOT_DIR/scripts/production-release-lock.sh"
source "$ROOT_DIR/scripts/production-v4-recovered-release.sh"
source "$ROOT_DIR/scripts/production-db-identity.sh"
source "$ROOT_DIR/scripts/production-deploy-attestation.sh"
source "$ROOT_DIR/scripts/production-route-primitives.sh"
bodycast_acquire_production_release_lock
readonly DEPLOY_SHA="${DEPLOY_SHA:?DEPLOY_SHA is required}"
readonly BODYCAST_NON_SERVING_DEPLOY="${BODYCAST_NON_SERVING_DEPLOY:-0}"
readonly BODYCAST_RECOVERED_V4_SERVE="${BODYCAST_RECOVERED_V4_SERVE:-0}"
readonly BODYCAST_MIGRATION_FREE_CANDIDATE="${BODYCAST_MIGRATION_FREE_CANDIDATE:-0}"
readonly BODYCAST_ONLINE_INBODY_EXPANSION="${BODYCAST_ONLINE_INBODY_EXPANSION:-0}"
readonly BODYCAST_SCHEMA_CHANGE_BLUE_GREEN="${BODYCAST_SCHEMA_CHANGE_BLUE_GREEN:-0}"
export BODYCAST_SCHEMA_CHANGE_BLUE_GREEN
readonly BODYCAST_RELEASE_WORKFLOW_RUN_ID="${BODYCAST_RELEASE_WORKFLOW_RUN_ID:-}"
readonly BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT="${BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT:-}"

if [[ ! "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "DEPLOY_SHA must be a full 40-character commit SHA (got: ${DEPLOY_SHA})." >&2
  exit 1
fi
if [[ "$BODYCAST_NON_SERVING_DEPLOY" != "0" && "$BODYCAST_NON_SERVING_DEPLOY" != "1" ]]; then
  echo "BODYCAST_NON_SERVING_DEPLOY must be 0 or 1." >&2
  exit 1
fi
if [[ "$BODYCAST_RECOVERED_V4_SERVE" != "0" && "$BODYCAST_RECOVERED_V4_SERVE" != "1" ]]; then
  echo "BODYCAST_RECOVERED_V4_SERVE must be 0 or 1." >&2
  exit 1
fi
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" != "0" && "$BODYCAST_MIGRATION_FREE_CANDIDATE" != "1" ]]; then
  echo "BODYCAST_MIGRATION_FREE_CANDIDATE must be 0 or 1." >&2
  exit 1
fi
if [[ "$BODYCAST_ONLINE_INBODY_EXPANSION" != "0" && "$BODYCAST_ONLINE_INBODY_EXPANSION" != "1" ]]; then
  echo "BODYCAST_ONLINE_INBODY_EXPANSION must be 0 or 1." >&2
  exit 1
fi
if [[ "$BODYCAST_ONLINE_INBODY_EXPANSION" == "1" \
  && ( "$BODYCAST_MIGRATION_FREE_CANDIDATE" != "1" || "$BODYCAST_NON_SERVING_DEPLOY" != "1" \
    || "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" || "$BODYCAST_RECOVERED_V4_SERVE" == "1" ) ]]; then
  echo "Online InBody expansion serving requires the exact migration-free blue-green runner without maintenance mode." >&2
  exit 1
fi
if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" != "0" && "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" != "1" ]]; then
  echo "BODYCAST_SCHEMA_CHANGE_BLUE_GREEN must be 0 or 1." >&2
  exit 1
fi
if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" \
  && ( "$BODYCAST_MIGRATION_FREE_CANDIDATE" != "1" || "$BODYCAST_NON_SERVING_DEPLOY" != "1" ) ]]; then
  echo "Schema-change blue-green requires the exact migration-free candidate runner and non-serving candidate preparation." >&2
  exit 1
fi
ci_migrator_image_verified=false
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" ]]; then
  [[ "$BODYCAST_RELEASE_WORKFLOW_RUN_ID" =~ ^[1-9][0-9]*$ \
    && "$BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || {
      echo "Migration-free deployment requires the exact authorized workflow run identity." >&2
      exit 1
    }
  export BODYCAST_RELEASE_WORKFLOW_RUN_ID BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT
  [[ -n "${BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE:-}" ]] || {
    echo "Migration-free deployment requires a signed GitHub Actions OIDC attestation." >&2
    exit 1
  }
fi
if [[ "$BODYCAST_RECOVERED_V4_SERVE" == "1" && "$BODYCAST_NON_SERVING_DEPLOY" != "1" ]]; then
  echo "Recovered-V4 deployment must first start the candidate behind confirmed maintenance." >&2
  exit 1
fi
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" \
  && ( "$BODYCAST_NON_SERVING_DEPLOY" != "1" || "$BODYCAST_RECOVERED_V4_SERVE" == "1" ) ]]; then
  echo "Migration-free candidates must be staged as ordinary non-serving apps without a recovery override." >&2
  exit 1
fi
blue_green_serving=false
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" || "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then
  blue_green_serving=true
fi
previous_upstream="bodycast-app-prod"
candidate_upstream="bodycast-app-prod"
candidate_service="$APP_SERVICE"
candidate_container="$APP_CONTAINER"
candidate_image="$CURRENT_IMAGE"
if [[ "$blue_green_serving" == "true" ]]; then
  if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then
    bodycast_verify_exact_maintenance_route
    maintenance_marker="$(bodycast_maintenance_marker_from_route)"
    bodycast_probe_public_maintenance "$maintenance_marker"
    previous_upstream="$(bodycast_captured_prior_slot)" || {
      echo "Schema-change slot selection failed before any candidate or route change; traffic remains in maintenance." >&2
      exit 1
    }
    marker_status=1
    if read_release_marker; then marker_status=0; else marker_status=$?; fi
    # The migration marker can identify the SHA that applied DDL. The exact
    # current-main candidate is separately bound to that origin by the
    # content-pinned schema handoff and read-only schema preflight below.
    [[ "$marker_status" -eq 0 \
      && "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \
      && ( ( "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" ) \
        || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
          && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ) ) ]] || {
      echo "Schema-change blue-green requires a valid Training schema-applied or app-ready marker under maintenance." >&2
      exit 1
    }
  else
    bodycast_reconcile_unknown_route
    previous_upstream="$(bodycast_current_serving_upstream)"
  fi
  case "$previous_upstream" in
    bodycast-app-prod)
      APP_SERVICE="app"
      APP_CONTAINER="bodycast-app-prod"
      CURRENT_IMAGE="bodycast-app:latest"
      candidate_service="app-candidate"
      candidate_container="bodycast-app-candidate"
      candidate_image="bodycast-app-candidate:latest"
      candidate_upstream="bodycast-app-candidate"
      ;;
    bodycast-app-candidate)
      APP_SERVICE="app-candidate"
      APP_CONTAINER="bodycast-app-candidate"
      CURRENT_IMAGE="bodycast-app-candidate:latest"
      candidate_service="app"
      candidate_container="bodycast-app-prod"
      candidate_image="bodycast-app:latest"
      candidate_upstream="bodycast-app-prod"
      ;;
    *)
      echo "The active Caddy route did not resolve to a BodyCast app slot." >&2
      exit 1
      ;;
  esac
  BODYCAST_PREVIOUS_APP_UPSTREAM="$previous_upstream"
  BODYCAST_CANDIDATE_APP_UPSTREAM="$candidate_upstream"
  export BODYCAST_PREVIOUS_APP_UPSTREAM BODYCAST_CANDIDATE_APP_UPSTREAM
fi
[[ "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "APP_HOST is invalid." >&2; exit 1; }

assert_current_main_sha() {
  bodycast_assert_current_main_sha "$DEPLOY_SHA"
}
assert_current_main_sha

readonly BODYCAST_CI_IMAGE_TAR="${BODYCAST_CI_IMAGE_TAR:?Exact-SHA CI image archive is required.}"
[[ -f "$BODYCAST_CI_IMAGE_TAR" && ! -L "$BODYCAST_CI_IMAGE_TAR" && -s "$BODYCAST_CI_IMAGE_TAR" ]] || {
  echo "Exact-SHA CI image archive is unavailable or invalid." >&2
  exit 1
}
if [[ "${BODYCAST_CI_IMAGE_PRELOADED:-0}" != "1" ]]; then
  docker load --input "$BODYCAST_CI_IMAGE_TAR"
fi
readonly CI_IMAGE="bodycast-app:$DEPLOY_SHA"
readonly CI_IMAGE_RELEASE_SHA="$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "$CI_IMAGE")"
[[ "$CI_IMAGE_RELEASE_SHA" == "$DEPLOY_SHA" ]] || {
  echo "Loaded CI image is not labelled for the exact deployment SHA." >&2
  exit 1
}
readonly CI_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$CI_IMAGE")"
[[ "$CI_IMAGE_ID" =~ ^sha256:[a-f0-9]{64}$ ]] || {
  echo "Loaded CI image does not have an immutable image ID." >&2
  exit 1
}
readonly CI_MIGRATOR_IMAGE="bodycast-migrator:$DEPLOY_SHA"
readonly CI_MIGRATOR_RELEASE_SHA="$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "$CI_MIGRATOR_IMAGE")"
[[ "$CI_MIGRATOR_RELEASE_SHA" == "$DEPLOY_SHA" ]] || {
  echo "Loaded CI migrator image is not labelled for the exact deployment SHA." >&2
  exit 1
}
readonly CI_MIGRATOR_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$CI_MIGRATOR_IMAGE")"
[[ "$CI_MIGRATOR_IMAGE_ID" =~ ^sha256:[a-f0-9]{64}$ ]] || {
  echo "Loaded CI migrator image does not have an immutable image ID." >&2
  exit 1
}
ci_migrator_image_verified=true
export BODYCAST_MIGRATOR_IMAGE="$CI_MIGRATOR_IMAGE"
ci_image_alias_removed=false
cleanup_ci_image_sha_alias() {
  if [[ "$ci_migrator_image_verified" == "true" ]] && ! docker image rm "$CI_MIGRATOR_IMAGE" >/dev/null 2>&1; then
    echo "Could not remove the temporary exact-SHA migrator tag; Compose tools remain authoritative." >&2
  fi
  if [[ "$ci_image_alias_removed" != "true" ]] && ! docker image rm "$CI_IMAGE" >/dev/null 2>&1; then
    echo "Could not remove the temporary exact-SHA Docker image tag; slot and rollback tags remain authoritative." >&2
  fi
}
trap cleanup_ci_image_sha_alias EXIT

export BODYCAST_DEPLOY_SHA="$DEPLOY_SHA"

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
compose_candidate() {
  docker compose -f "$COMPOSE_FILE" -f "$CANDIDATE_COMPOSE_FILE" --profile candidate "$@"
}
compose_app_slot() {
  if [[ "$candidate_service" == "app-candidate" ]]; then compose_candidate "$@"; else compose "$@"; fi
}

run_schema_preflight() {
  if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" ]]; then
    BODYCAST_EXPECTED_PRODUCTION_DB_IDENTITY="$database_identity_before" \
      bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"
  else
    bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"
  fi
}

# After commit the previous serving slot is a rollback target only. Its PostgreSQL
# connection would make the next migration gate block, during a schema change it
# would run old code against the changed schema, and an idle copy holds memory.
# Detach it and stop it once the live route is verified; the container stays, so a
# rollback is `docker network connect bodycast-backend-prod <slot>` and `docker start <slot>`.
# A failure here is reported; it does not roll back the release.
bodycast_retire_standby() {
  local standby="$1" active="$2" networks
  if [[ -z "$standby" || "$standby" == "$active" ]]; then
    echo "POST-COMMIT WARNING: no separate standby slot to detach from PostgreSQL." >&2
    return 0
  fi
  networks="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$standby" 2>/dev/null \
    | sed '/^[[:space:]]*$/d' | sort | paste -sd, -)" || networks=""
  if [[ ",$networks," == *",bodycast-backend-prod,"* ]]; then
    if docker network disconnect bodycast-backend-prod "$standby" >/dev/null 2>&1; then
      echo "Standby slot ${standby} detached from bodycast-backend-prod; reconnect it before any rollback."
    else
      echo "POST-COMMIT WARNING: standby slot ${standby} could not be detached from PostgreSQL; the next migration gate will block on it." >&2
    fi
  fi
  if docker stop --time 60 "$standby" >/dev/null 2>&1; then
    echo "Standby slot ${standby} stopped; start it again before any rollback."
  else
    echo "POST-COMMIT WARNING: standby slot ${standby} could not be stopped and keeps its memory." >&2
  fi
}

# Every release leaves an app image and a migrator image. Keep the newest two of
# each and everything a container uses; remove only this project's older release tags.
bodycast_remove_old_images() {
  local repository used kept tag image_id removed=0
  used="$(docker ps --all --quiet | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null)" || {
    echo "POST-COMMIT WARNING: containers could not be listed; old images were left in place." >&2
    return 0
  }
  for repository in bodycast-app bodycast-migrator; do
    kept=""
    while read -r tag image_id; do
      [[ "$tag" =~ ^(rollback-preflight-[0-9-]+|rollback-[0-9a-f]{8}|[0-9a-f]{40})$ ]] || continue
      grep -qxF "$image_id" <<< "$used" && continue
      if ! grep -qxF "$image_id" <<< "$kept"; then
        if [[ "$(grep -c . <<< "$kept")" -lt 2 ]]; then
          kept+="${image_id}"$'\n'
          continue
        fi
      else
        continue
      fi
      docker image rm "${repository}:${tag}" >/dev/null 2>&1 && removed=$((removed + 1))
    done < <(docker image ls --no-trunc --format '{{.Tag}} {{.ID}}' "$repository" 2>/dev/null)
  done
  echo "Removed ${removed} old BodyCast image tag(s); the newest two releases stay."
  return 0
}

release_state="PREPARE"
maintenance_marker=""
route_stage=""
maintenance_route_stage=""
candidate_image_id=""
candidate_container_id=""
database_identity_before=""
candidate_start_attempted=false
previous_app_present=false
previous_app_sha=""
previous_app_image_id=""
previous_app_container_id=""
previous_app_healthy=false
rollback_image_pinned=false
active_schema_cutover=false
active_recovered_v4_release=false
migration_free_marker_mode=none
post_commit_probe_failed=false
migration_free_marker_backup=""
migration_free_marker_original_digest=""
migration_free_marker_original_sha=""
migration_free_marker_original_state=""
schema_capture_target_sha=""

stop_exact_app_container() {
  local expected_sha="$1" expected_image_id="$2" expected_container_id="${3:-}" target_container="${4:-$APP_CONTAINER}" target_service="${5:-$APP_SERVICE}"
  local existing_app app_sha app_image_id app_container_id app_state restart_policy remaining_app
  if ! existing_app="$(docker ps --all --filter "name=^/${target_container}$" --format '{{.Names}}')"; then
    echo "Docker app listing failed; app presence is UNKNOWN, not absent." >&2
    return 1
  fi
  [[ "$existing_app" == "$target_container" ]] || {
    echo "Expected exact app container is absent or its identity is ambiguous." >&2
    return 1
  }
  app_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$target_container")"
  app_image_id="$(docker inspect --format '{{.Image}}' "$target_container")"
  app_container_id="$(docker inspect --format '{{.Id}}' "$target_container")"
  [[ "$app_sha" == "$expected_sha" && "$app_image_id" == "$expected_image_id" \
    && ( -z "$expected_container_id" || "$app_container_id" == "$expected_container_id" ) ]] || {
    echo "App SHA/image/container identity changed; refusing to stop an unverified container." >&2
    return 1
  }
  docker update --restart=no "$target_container" >/dev/null
  if ! compose_app_slot stop "$target_service" >/dev/null 2>&1; then
    docker stop --time 0 "$target_container" >/dev/null
  fi
  app_state="$(docker inspect --format '{{.State.Status}}' "$target_container")"
  restart_policy="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$target_container")"
  [[ "$app_state" == "exited" && "$restart_policy" == "no" ]] || {
    echo "Exact app container did not stop with automatic restart disabled." >&2
    return 1
  }
  compose_app_slot rm --force "$target_service" >/dev/null
  if ! remaining_app="$(docker ps --all --filter "name=^/${target_container}$" --format '{{.Names}}')"; then
    echo "Final Docker app listing failed; app presence is UNKNOWN, not absent." >&2
    return 1
  fi
  [[ -z "$remaining_app" ]] || { echo "App container remains after removal." >&2; return 1; }
}

stop_candidate_fail_closed() {
  local existing_app app_sha app_image_id
  if ! existing_app="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')"; then
    echo "Candidate cleanup blocked: Docker app presence is UNKNOWN." >&2
    return 1
  fi
  [[ -n "$existing_app" ]] || return 0
  [[ "$existing_app" == "$APP_CONTAINER" ]] || { echo "Candidate cleanup blocked: app identity is ambiguous." >&2; return 1; }
  [[ "$candidate_container_id" =~ ^[a-f0-9]{64}$ ]] || { echo "Candidate cleanup blocked: same-attempt container identity is unavailable." >&2; return 1; }
  if ! app_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")" \
      || ! app_image_id="$(docker inspect --format '{{.Image}}' "$APP_CONTAINER")"; then
    echo "Candidate cleanup blocked: app identity is UNKNOWN." >&2
    return 1
  fi
  if [[ "$app_sha" != "$DEPLOY_SHA" || "$app_image_id" != "$candidate_image_id" ]]; then
    echo "Candidate cleanup blocked: the present app is not the exact candidate; maintenance remains active." >&2
    return 1
  fi
  stop_exact_app_container "$DEPLOY_SHA" "$candidate_image_id" "$candidate_container_id" "$candidate_container" "$candidate_service"
}

assert_previous_app_still_serving() {
  local existing_app app_identity app_id app_image app_sha app_state app_health
  [[ "$previous_app_present" == "true" ]] || {
    echo "Migration-free blue-green release requires an existing serving app rollback target." >&2
    return 1
  }
  existing_app="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')"
  [[ "$existing_app" == "$APP_CONTAINER" ]] || {
    echo "The prior app is absent or ambiguous during migration-free candidate preparation." >&2
    return 1
  }
  app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}' "$APP_CONTAINER")"
  IFS='|' read -r app_id app_image app_sha app_state app_health <<< "$app_identity"
  [[ "$app_id" == "$previous_app_container_id" && "$app_image" == "$previous_app_image_id" \
    && "$app_sha" == "$previous_app_sha" && "$app_state" == "running" && "$app_health" == "healthy" ]] || {
    echo "The previous app identity or health changed during migration-free candidate preparation." >&2
    return 1
  }
}

stop_blue_green_candidate_fail_closed() {
  local existing_candidate candidate_identity candidate_id candidate_observed_image_id candidate_sha candidate_state candidate_restart remaining_candidate
  if ! existing_candidate="$(docker ps --all --filter "name=^/${candidate_container}$" --format '{{.Names}}')"; then
    echo "Candidate cleanup blocked: candidate app presence is UNKNOWN." >&2
    return 1
  fi
  [[ -n "$existing_candidate" ]] || return 0
  [[ "$existing_candidate" == "$candidate_container" ]] || {
    echo "Candidate cleanup blocked: candidate identity is ambiguous." >&2
    return 1
  }
  [[ "$candidate_container_id" =~ ^[a-f0-9]{64}$ \
    && "$candidate_image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || {
    echo "Candidate cleanup blocked: same-attempt image/container identity is unavailable." >&2
    return 1
  }
  if ! candidate_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}' "$candidate_container")"; then
    echo "Candidate cleanup blocked: candidate identity is UNKNOWN." >&2
    return 1
  fi
  IFS='|' read -r candidate_id candidate_observed_image_id candidate_sha candidate_state <<< "$candidate_identity"
  [[ "$candidate_id" == "$candidate_container_id" && "$candidate_observed_image_id" == "$candidate_image_id" \
    && "$candidate_sha" == "$DEPLOY_SHA" ]] || {
    echo "Candidate cleanup blocked: the present candidate is not the exact attempt; the prior route stays active." >&2
    return 1
  }
  docker update --restart=no "$candidate_container" >/dev/null || return 1
  if ! compose_app_slot stop "$candidate_service" >/dev/null 2>&1; then
    docker stop --time 0 "$candidate_container" >/dev/null || return 1
  fi
  candidate_state="$(docker inspect --format '{{.State.Status}}' "$candidate_container")"
  candidate_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$candidate_container")"
  [[ "$candidate_state" == "exited" && "$candidate_restart" == "no" ]] || {
    echo "Exact candidate did not stop with automatic restart disabled." >&2
    return 1
  }
  compose_app_slot rm --force "$candidate_service" >/dev/null || return 1
  remaining_candidate="$(docker ps --all --filter "name=^/${candidate_container}$" --format '{{.Names}}')"
  [[ -z "$remaining_candidate" ]] || { echo "Candidate container remains after removal." >&2; return 1; }
}

remove_stale_schema_change_candidate() {
  [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]] || return 0
  local maintenance_marker existing_candidate identity candidate_id candidate_image_id candidate_sha candidate_state candidate_health candidate_restart
  local candidate_env candidate_ports remaining_candidate
  bodycast_verify_exact_maintenance_route || return 1
  maintenance_marker="$(bodycast_maintenance_marker_from_route)" || return 1
  bodycast_probe_public_maintenance "$maintenance_marker" || return 1
  if ! existing_candidate="$(docker ps --all --filter "name=^/${candidate_container}$" --format '{{.Names}}')"; then
    echo "Stale schema candidate cleanup blocked: candidate inventory is UNKNOWN." >&2
    return 1
  fi
  [[ -n "$existing_candidate" ]] || return 0
  [[ "$existing_candidate" == "$candidate_container" ]] || {
    echo "Stale schema candidate cleanup blocked: candidate identity is ambiguous." >&2
    return 1
  }
  if ! identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' "$candidate_container")"; then
    echo "Stale schema candidate cleanup blocked: candidate identity is UNKNOWN." >&2
    return 1
  fi
  IFS='|' read -r candidate_id candidate_image_id candidate_sha candidate_state candidate_health candidate_restart <<< "$identity"
  [[ "$candidate_id" =~ ^[a-f0-9]{64}$ && "$candidate_image_id" =~ ^sha256:[a-f0-9]{64}$ \
    && "$candidate_sha" =~ ^[a-f0-9]{40}$ && "$candidate_sha" != "$DEPLOY_SHA" \
    && "$candidate_state" =~ ^(running|exited)$ && "$candidate_health" =~ ^(healthy|unhealthy|starting)$ \
    && "$candidate_restart" == "unless-stopped" ]] || {
    echo "Stale schema candidate cleanup blocked: candidate is not a superseded immutable app." >&2
    return 1
  }
  git cat-file -e "$candidate_sha^{commit}" 2>/dev/null \
    && git merge-base --is-ancestor "$candidate_sha" "$DEPLOY_SHA" || {
      echo "Stale schema candidate cleanup blocked: its release is not a verified ancestor of this exact candidate." >&2
      return 1
    }
  candidate_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$candidate_container")" || return 1
  grep -Fxq 'BODYCAST_DISABLE_BACKGROUND_WORKERS=1' <<< "$candidate_env" || {
    echo "Stale schema candidate cleanup blocked: background workers were not disabled." >&2
    return 1
  }
  if ! candidate_ports="$(docker port "$candidate_id")"; then
    echo "Stale schema candidate cleanup blocked: published-port state is UNKNOWN." >&2
    return 1
  fi
  [[ -z "$candidate_ports" ]] || {
    echo "Stale schema candidate cleanup blocked: the superseded candidate has published ports." >&2
    return 1
  }
  docker update --restart=no "$candidate_id" >/dev/null || return 1
  docker stop --time 10 "$candidate_id" >/dev/null || return 1
  candidate_state="$(docker inspect --format '{{.State.Status}}' "$candidate_id")" || return 1
  candidate_restart="$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$candidate_id")" || return 1
  [[ "$candidate_state" == "exited" && "$candidate_restart" == "no" ]] || {
    echo "Superseded schema candidate did not stop with automatic restart disabled." >&2
    return 1
  }
  docker rm "$candidate_id" >/dev/null || return 1
  remaining_candidate="$(docker ps --all --filter "name=^/${candidate_container}$" --format '{{.Names}}')" || return 1
  [[ -z "$remaining_candidate" ]] || { echo "Superseded schema candidate remains after removal." >&2; return 1; }
  echo "Removed only the superseded, worker-disabled exact ancestor candidate under confirmed maintenance."
}

capture_migration_free_marker_for_rollback() {
  [[ "$blue_green_serving" == "true" \
    && ( "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" ) ]] || return 0
  [[ -n "$BODYCAST_MARKER_FILE_PATH" && -f "$BODYCAST_MARKER_FILE_PATH" && ! -L "$BODYCAST_MARKER_FILE_PATH" ]] || {
    echo "Migration-free handoff marker is unavailable for exact rollback capture." >&2
    return 1
  }
  migration_free_marker_original_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
  [[ "$migration_free_marker_original_digest" =~ ^[a-f0-9]{64}$ ]] || return 1
  migration_free_marker_original_sha="$BODYCAST_MARKER_RELEASE_SHA"
  migration_free_marker_original_state="$BODYCAST_MARKER_STATE"
  if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" && "$migration_free_marker_mode" == "training" ]]; then
    local git_dir capture capture_record_sha backup backup_count=0
    git_dir="$(git rev-parse --absolute-git-dir)" || return 1
    capture="$git_dir/bodycast-production-pre-ddl-release"
    [[ -f "$capture" && ! -L "$capture" ]] || { echo "The exact pre-DDL capture is unavailable for marker binding." >&2; return 1; }
    capture_record_sha="$(node "$ROOT_DIR/scripts/production-previous-app-provenance.mjs" --verify-record < "$capture" \
      | node --input-type=module -e 'let s="";for await(const c of process.stdin)s+=c;const r=JSON.parse(s);process.stdout.write(r.targetSha)')" || return 1
    [[ "$capture_record_sha" =~ ^[a-f0-9]{40}$ ]] || { echo "The pre-DDL capture target SHA is malformed." >&2; return 1; }
    if [[ "$capture_record_sha" == "$migration_free_marker_original_sha" ]]; then
      schema_capture_target_sha="$capture_record_sha"
    else
      local chain_matches
      for backup in "$BODYCAST_MARKER_FILE_PATH".blue-green-backup.*; do
        [[ -f "$backup" && ! -L "$backup" ]] || continue
        chain_matches="$(BODYCAST_SCHEMA_CAPTURE_BACKUP_PATH="$backup" \
          BODYCAST_SCHEMA_MARKER_DIRECTORY="$(dirname "$BODYCAST_MARKER_FILE_PATH")" \
          BODYCAST_SCHEMA_CURRENT_MARKER_PATH="$BODYCAST_MARKER_FILE_PATH" \
          BODYCAST_SCHEMA_CAPTURE_TARGET_SHA="$capture_record_sha" node --input-type=module -e '
          import { lstatSync, readFileSync, readdirSync } from "node:fs";
          import { join, basename } from "node:path";
          import { matchesPreDdlCaptureMarkerWitnessChain } from "./scripts/production-schema-deploy-handoff.mjs";
          const currentPath = process.env.BODYCAST_SCHEMA_CURRENT_MARKER_PATH;
          const directory = process.env.BODYCAST_SCHEMA_MARKER_DIRECTORY;
          const capturePath = process.env.BODYCAST_SCHEMA_CAPTURE_BACKUP_PATH;
          const names = readdirSync(directory).filter((name) => name.startsWith(`${basename(currentPath)}.blue-green-backup.`));
          if (names.length > 256) process.exit(2);
          const backups = names.map((name) => {
            const path = join(directory, name);
            const stat = lstatSync(path);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 || stat.size > 4096) throw new Error("Unsafe marker backup");
            return readFileSync(path, "utf8");
          });
          const matches = matchesPreDdlCaptureMarkerWitnessChain(
            readFileSync(capturePath, "utf8"), backups,
            readFileSync(currentPath, "utf8"), process.env.BODYCAST_SCHEMA_CAPTURE_TARGET_SHA,
          );
          process.stdout.write(matches ? "yes" : "no");
        ' 2>/dev/null)" || continue
        [[ "$chain_matches" == "yes" ]] || continue
        backup_count=$((backup_count + 1))
      done
      [[ "$backup_count" -eq 1 ]] || {
        echo "The exact pre-DDL capture SHA is not bound to exactly one verified prior release marker chain." >&2
        return 1
      }
      schema_capture_target_sha="$capture_record_sha"
    fi
  fi
  migration_free_marker_backup="$(mktemp "${BODYCAST_MARKER_FILE_PATH}.blue-green-backup.XXXXXX")" || return 1
  chmod 0600 "$migration_free_marker_backup"
  if ! cp -- "$BODYCAST_MARKER_FILE_PATH" "$migration_free_marker_backup" \
    || ! sync -f "$migration_free_marker_backup" \
    || [[ "$(sha256sum "$migration_free_marker_backup" | awk '{print $1}')" != "$migration_free_marker_original_digest" ]]; then
    rm -f -- "$migration_free_marker_backup"
    migration_free_marker_backup=""
    echo "Exact prior migration-free handoff marker backup could not be verified." >&2
    return 1
  fi
}

restore_migration_free_marker_after_failed_release() {
  local current_digest current_sha current_state restore_stage marker_directory
  [[ -n "$migration_free_marker_backup" ]] || return 0
  [[ -f "$migration_free_marker_backup" && ! -L "$migration_free_marker_backup" ]] || {
    echo "Prior migration-free handoff marker backup is unavailable." >&2
    return 1
  }
  if [[ ! -e "$BODYCAST_MARKER_FILE_PATH" ]]; then
    echo "Migration-free handoff marker disappeared; refusing to restore over unknown state." >&2
    return 1
  fi
  current_digest="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')" || return 1
  if [[ "$current_digest" == "$migration_free_marker_original_digest" ]]; then
    rm -f -- "$migration_free_marker_backup"
    migration_free_marker_backup=""
    return 0
  fi
  if ! read_bodycast_release_marker; then
    echo "Changed migration-free handoff marker cannot be parsed for exact rollback." >&2
    return 1
  fi
  current_sha="$BODYCAST_MARKER_RELEASE_SHA"
  current_state="$BODYCAST_MARKER_STATE"
  [[ "$current_sha" == "$DEPLOY_SHA" \
    && ( "$current_state" == "schema-applied" || "$current_state" == "app-ready" ) ]] || {
    echo "Migration-free marker changed to an unexpected SHA/state; exact rollback is refused." >&2
    return 1
  }
  marker_directory="$(dirname "$BODYCAST_MARKER_FILE_PATH")"
  restore_stage="$(mktemp "${BODYCAST_MARKER_FILE_PATH}.restore.XXXXXX")" || return 1
  if ! cp -- "$migration_free_marker_backup" "$restore_stage" \
    || ! chmod 0600 "$restore_stage" \
    || ! sync -f "$restore_stage" \
    || [[ "$(sha256sum "$restore_stage" | awk '{print $1}')" != "$migration_free_marker_original_digest" ]]; then
    rm -f -- "$restore_stage"
    echo "Prior migration-free marker bytes could not be staged for exact restoration." >&2
    return 1
  fi
  if [[ ! -f "$BODYCAST_MARKER_FILE_PATH" || -L "$BODYCAST_MARKER_FILE_PATH" \
    || "$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')" != "$current_digest" ]]; then
    rm -f -- "$restore_stage"
    echo "Migration-free marker changed during rollback compare; refusing to overwrite it." >&2
    return 1
  fi
  if ! mv -f -- "$restore_stage" "$BODYCAST_MARKER_FILE_PATH" \
    || ! sync -f "$marker_directory"; then
    echo "Prior migration-free marker restoration did not confirm." >&2
    return 1
  fi
  [[ "$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')" == "$migration_free_marker_original_digest" ]] || {
    echo "Restored migration-free marker digest does not match the captured prior state." >&2
    return 1
  }
  read_bodycast_release_marker || return 1
  [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$migration_free_marker_original_sha" \
    && "$BODYCAST_MARKER_STATE" == "$migration_free_marker_original_state" ]] || {
    echo "Restored migration-free marker SHA/state differs from the captured prior state." >&2
    return 1
  }
  rm -f -- "$migration_free_marker_backup"
  migration_free_marker_backup=""
  echo "Prior migration-free handoff marker SHA/state/digest was restored exactly." >&2
}

release_failure() {
  local exit_code=$?
  local maintenance_confirmed=false
  if [[ $# -gt 0 ]]; then exit_code="$1"; fi
  trap - ERR
  set +e
  if [[ "$release_state" == "COMMITTED" ]]; then
    echo "A post-commit command failed; the committed release was left untouched." >&2
    exit 0
  fi
  if [[ -n "$route_stage" && -f "$route_stage" ]]; then rm -f -- "$route_stage"; fi
  if [[ -n "$maintenance_route_stage" && -f "$maintenance_route_stage" ]]; then rm -f -- "$maintenance_route_stage"; fi
  if [[ "$release_state" == "PREPARE" ]]; then
    echo "Deploy failed before maintenance was confirmed; the previous app was not stopped or replaced." >&2
  elif [[ "$blue_green_serving" == "true" ]]; then
    echo "Migration-free candidate deploy failed; verifying the effective serving route before recovery." >&2
    if bodycast_verify_exact_serving_route "$candidate_upstream"; then
      if bodycast_probe_public_candidate_observational; then
        echo "Candidate route is committed and publicly healthy; preserving its handoff marker, both app slots, and recovery evidence after the post-cutover failure." >&2
      else
        echo "Candidate route remains loaded but a public probe failed; preserving its handoff marker, both app slots, and recovery evidence for recovery." >&2
      fi
      exit "$exit_code"
    fi
    if [[ "$candidate_start_attempted" == "true" ]]; then
      if [[ "$exit_code" -eq 75 ]]; then
        echo "Caddy route rollback is not confirmed; leaving the marker unchanged, both app slots running, and exact recovery evidence retained for operator inspection." >&2
      elif assert_previous_app_still_serving \
        && bodycast_verify_exact_serving_route "$previous_upstream" \
        && bodycast_probe_public_current_app \
        && restore_migration_free_marker_after_failed_release; then
        if ! stop_blue_green_candidate_fail_closed; then
          echo "Candidate could not be safely removed; the prior route/app remain serving for operator inspection." >&2
        fi
      else
        echo "Prior marker/app/route state is not fully verified; candidate cleanup is paused and exact recovery evidence is retained." >&2
      fi
    fi
  elif [[ "$release_state" == "MAINTENANCE_PUBLISHED_UNCONFIRMED" ]]; then
    echo "Deploy failed after the maintenance route file was published, but external maintenance is unconfirmed; the previous app has not been stopped. Keep the release paused and inspect traffic read-only." >&2
  else
    echo "Deploy failed before serving commit; traffic remains in maintenance." >&2
    if [[ "$candidate_start_attempted" == "true" ]]; then
      if [[ -n "$maintenance_marker" ]] \
        && bodycast_verify_exact_maintenance_route \
        && bodycast_probe_public_maintenance "$maintenance_marker"; then
        maintenance_confirmed=true
      fi
      if [[ "$maintenance_confirmed" == "true" ]]; then
        if ! stop_candidate_fail_closed; then
          echo "Candidate could not be safely removed; operator intervention is required." >&2
        fi
      else
        echo "Maintenance is not externally confirmed; the candidate remains running and route recovery artifacts are retained." >&2
      fi
    fi
    if [[ "$rollback_image_pinned" == "true" ]]; then
      echo "Captured prior release ${previous_app_sha} / ${previous_app_image_id} remains pinned as ${DEPLOY_ROLLBACK_IMAGE} for operator recovery." >&2
    fi
    if [[ "$previous_app_healthy" == "true" ]]; then
      echo "Automatic prior-app restoration is disabled because this attempt has no proof of the exact prior runtime configuration." >&2
    fi
  fi
  exit "$exit_code"
}
trap release_failure ERR

assert_existing_db_healthy() {
  local db_status
  if ! db_status="$(docker inspect --format '{{with index .State "Health"}}{{.Status}}{{else}}{{.State.Status}}{{end}}' "$DB_CONTAINER")"; then
    echo "Existing production database is unavailable; deploy will not start it." >&2
    return 1
  fi
  [[ "$db_status" == "healthy" ]] || {
    echo "Existing production database is not healthy (state: ${db_status}); deploy will not start it." >&2
    return 1
  }
}

is_current_release_already_serving() {
  local app_names app_identity app_container_id app_image_id app_sha app_state app_health pinned_image_id
  if ! app_names="$(docker ps --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')" \
      || [[ "$app_names" != "$APP_CONTAINER" ]]; then
    return 1
  fi
  if ! app_identity="$(docker inspect --format '{{.Id}}|{{.Image}}|{{index .Config.Labels "org.bodycast.release-sha"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}none{{end}}' "$APP_CONTAINER")"; then
    return 1
  fi
  IFS='|' read -r app_container_id app_image_id app_sha app_state app_health <<< "$app_identity"
  [[ "$app_container_id" =~ ^[a-f0-9]{64}$ && "$app_image_id" =~ ^sha256:[a-f0-9]{64}$ \
    && "$app_sha" == "$DEPLOY_SHA" && "$app_state" == "running" && "$app_health" == "healthy" ]] || return 1
  if ! pinned_image_id="$(docker image inspect --format '{{.Id}}' "$app_image_id")" \
      || [[ "$pinned_image_id" != "$app_image_id" ]]; then
    return 1
  fi
  if [[ "$blue_green_serving" == "true" ]]; then
    bodycast_verify_exact_serving_route "$previous_upstream" || return 1
  else
    bodycast_verify_exact_serving_route || return 1
  fi
  bodycast_probe_public_candidate_observational || return 1
  assert_current_main_sha || return 1
  echo "Exact SHA ${DEPLOY_SHA} is already healthy and serving; schema checks passed, so app, database, and route changes are skipped."
}

publish_and_confirm_maintenance() {
  local stage reload_failed=false
  maintenance_marker="$(bodycast_new_maintenance_marker)"
  bodycast_stage_maintenance_route_config "$maintenance_marker"
  stage="$BODYCAST_ROUTE_STAGE_PATH"
  maintenance_route_stage="$stage"
  if ! bodycast_assert_safe_routes_location; then rm -f -- "$stage"; maintenance_route_stage=""; return 1; fi
  if ! assert_current_main_sha; then
    rm -f -- "$stage"
    maintenance_route_stage=""
    echo "Canonical main changed before maintenance route publication; the old app and live route remain untouched." >&2
    return 1
  fi
  if ! bodycast_assert_safe_routes_location; then rm -f -- "$stage"; maintenance_route_stage=""; return 1; fi
  [[ -f "$stage" && ! -L "$stage" ]] || { echo "Staged maintenance route is missing or unsafe." >&2; return 1; }
  assert_current_main_sha
  if ! mv -f -- "$stage" "${CADDY_ROUTES_PATH%/}/bodycast.caddy"; then
    rm -f -- "$stage"
    maintenance_route_stage=""
    echo "Maintenance route replacement failed; the old app remains untouched." >&2
    return 1
  fi
  release_state="MAINTENANCE_PUBLISHED_UNCONFIRMED"
  if ! docker exec gymbeam-caddy caddy reload \
    --address unix//run/caddy-admin/admin.sock \
    --config /etc/caddy/Caddyfile; then
    reload_failed=true
  fi
  if ! bodycast_probe_public_maintenance "$maintenance_marker"; then
    if [[ "$reload_failed" == "true" ]]; then
      echo "Maintenance route file is published, but external maintenance is unconfirmed and Caddy reload failed; the previous app remains running." >&2
    else
      echo "Maintenance route file is published, but external maintenance is unconfirmed; the previous app remains running." >&2
    fi
    return 1
  fi
  if [[ "$reload_failed" == "true" ]]; then
    echo "Caddy reload failed, but the exact per-attempt public maintenance response confirms traffic is closed." >&2
  fi
  maintenance_route_stage=""
  release_state="MAINTENANCE_CONFIRMED"
}

capture_previous_release() {
  local existing_app app_status pinned_image_id
  if ! existing_app="$(docker ps --all --filter "name=^/${APP_CONTAINER}$" --format '{{.Names}}')"; then
    echo "Docker app listing failed; previous app presence is UNKNOWN, not absent." >&2
    return 1
  fi
  if [[ -z "$existing_app" ]]; then
    previous_app_present=false
    release_state="PREVIOUS_RELEASE_CAPTURED"
    echo "No previous app exists; this first release has no automatic rollback target."
    return 0
  fi
  [[ "$existing_app" == "$APP_CONTAINER" ]] || { echo "Previous app identity is ambiguous." >&2; return 1; }
  previous_app_container_id="$(docker inspect --format '{{.Id}}' "$APP_CONTAINER")"
  previous_app_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$APP_CONTAINER")"
  previous_app_image_id="$(docker inspect --format '{{.Image}}' "$APP_CONTAINER")"
  app_status="$(docker inspect --format '{{with index .State "Health"}}{{.Status}}{{else}}{{.State.Status}}{{end}}' "$APP_CONTAINER")"
  [[ "$previous_app_container_id" =~ ^[a-f0-9]{64}$ \
    && "$previous_app_sha" =~ ^[a-f0-9]{40}$ \
    && "$previous_app_image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || {
    echo "Previous app SHA, container, or immutable image identity is unavailable." >&2
    return 1
  }
  previous_app_present=true
  [[ "$app_status" != "healthy" ]] || previous_app_healthy=true
  if ! docker image inspect --format '{{.Id}}' "$previous_app_image_id" >/dev/null 2>&1; then
    echo "The exact previous app image is unavailable; refusing replacement before stopping the prior app." >&2
    return 1
  fi
  if ! docker image tag "$previous_app_image_id" "$DEPLOY_ROLLBACK_IMAGE"; then
    echo "Could not pin the exact previous app image; refusing replacement before stopping the prior app." >&2
    return 1
  fi
  pinned_image_id="$(docker image inspect --format '{{.Id}}' "$DEPLOY_ROLLBACK_IMAGE")"
  [[ "$pinned_image_id" == "$previous_app_image_id" ]] || {
    echo "The deploy rollback pin does not match the captured immutable image ID." >&2
    return 1
  }
  rollback_image_pinned=true
  release_state="PREVIOUS_RELEASE_CAPTURED"
  echo "Captured previous app SHA=${previous_app_sha}, container=${previous_app_container_id}, image=${previous_app_image_id}, health=${app_status}."
}

echo "Preparing exact release ${DEPLOY_SHA}; ordinary deploy does not mutate the database."
assert_current_main_sha

marker_status=1
if read_release_marker; then marker_status=0; else marker_status=$?; fi
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" && "$marker_status" -ne 1 ]]; then
  if [[ "$marker_status" -ne 0 ]]; then
    echo "Migration-free serving requires an absent marker or a compatible Auth/Training handoff." >&2
    release_failure 1
  fi
  case "$BODYCAST_MARKER_MANIFEST_ID" in
    auth-multiuser-v1)
      [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
        && ( "$BODYCAST_MARKER_STATE" == "app-ready" || "$BODYCAST_MARKER_STATE" == "schema-applied" ) ]] || {
        echo "Migration-free Auth serving requires a valid V3 handoff marker." >&2
        release_failure 1
      }
      migration_free_marker_mode=auth
      ;;
    training-session-context-v1)
      if [[ "$BODYCAST_ONLINE_INBODY_EXPANSION" == "1" ]]; then
        [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" \
          && "$BODYCAST_MARKER_STATE" == "schema-applied" ]] || {
          echo "Online InBody serving requires the reviewed V2 schema-applied Training marker." >&2
          release_failure 1
        }
      elif [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then
        [[ ( "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" ) \
          || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
            && ( "$BODYCAST_MARKER_STATE" == "app-ready" || "$BODYCAST_MARKER_STATE" == "schema-applied" ) ) ]] || {
          echo "Schema-ready Training serving requires a valid V2 migration origin or V3 handoff marker." >&2
          release_failure 1
        }
      elif [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" ]]; then
        # Migrated V2 origin serving a different exact candidate. The handoff
        # validator must admit this candidate before any app work starts; the
        # --apply after candidate health advances the marker to V3 before cutover.
        [[ "$BODYCAST_MARKER_RELEASE_SHA" != "$DEPLOY_SHA" ]] || {
          echo "Migration-free Training serving cannot use its own migration origin as the candidate." >&2
          release_failure 1
        }
        node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
          "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR" || {
          echo "Migration-free Training handoff check did not admit the exact candidate." >&2
          release_failure 1
        }
      elif [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "app-ready" \
        && "$BODYCAST_MARKER_RELEASE_SHA" != "$DEPLOY_SHA" ]]; then
        # A healthy candidate over the reviewed schema-applied lineage of another SHA. The same
        # exact handoff check admits this candidate; same-SHA app-ready stays rejected by the else.
        node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
          "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR" || {
          echo "Migration-free Training handoff check did not admit the exact candidate." >&2
          release_failure 1
        }
      else
        [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
          && ( "$BODYCAST_MARKER_STATE" == "app-ready" || "$BODYCAST_MARKER_STATE" == "schema-applied" ) ]] || {
          echo "Migration-free Training serving requires a V3 app-ready or schema-applied handoff marker." >&2
          release_failure 1
        }
      fi
      migration_free_marker_mode=training
      ;;
    glossary-import-v1)
      # Data-only import: the applied migration set is unchanged, so the candidate may serve it
      # when it descends from the marker SHA and adds no migration files.
      [[ "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" && "$BODYCAST_MARKER_STATE" == "schema-applied" \
        && "$BODYCAST_MARKER_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || {
        echo "Migration-free glossary serving requires the V2 schema-applied glossary marker." >&2
        release_failure 1
      }
      git merge-base --is-ancestor "$BODYCAST_MARKER_RELEASE_SHA" "$DEPLOY_SHA" \
        && git diff --quiet "$BODYCAST_MARKER_RELEASE_SHA" "$DEPLOY_SHA" -- prisma/migrations || {
        echo "Migration-free glossary serving requires a candidate that descends from the applied glossary migration and adds no migrations." >&2
        release_failure 1
      }
      migration_free_marker_mode=glossary
      ;;
    *)
      echo "Migration-free serving is blocked by an unsupported or unrelated schema/release marker." >&2
      release_failure 1
      ;;
  esac
  if [[ "$migration_free_marker_mode" != "glossary" ]]; then
    node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
      "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR"
  fi
fi
if [[ "$BODYCAST_RECOVERED_V4_SERVE" == "1" ]]; then
  [[ "$BODYCAST_NON_SERVING_DEPLOY" == "1" && "$marker_status" -eq 1 ]] || {
    echo "Recovered-V4 app staging requires no conflicting schema release marker and must remain non-serving." >&2
    release_failure 1
  }
  active_recovered_v4_release=true
fi
if [[ "$active_recovered_v4_release" != "true" && "$BODYCAST_NON_SERVING_DEPLOY" == "1" && "$marker_status" -eq 0 \
  && ! ( "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" \
    && ( "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" || "$migration_free_marker_mode" == "glossary" ) ) \
  && ( \
    ( "$BODYCAST_MARKER_RELEASE_SHA" != "$DEPLOY_SHA" && ( \
      ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 && "$BODYCAST_MARKER_STATE" == "schema-applied" ) \
      || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 \
        && "$BODYCAST_MARKER_MANIFEST_ID" == "unified-v4-republication-v1" \
        && "$BODYCAST_MARKER_STATE" == "app-ready" ) \
      || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 \
        && "$BODYCAST_MARKER_MANIFEST_ID" == "programless-workouts-health-sync-v1" \
        && "$BODYCAST_MARKER_STATE" == "app-ready" ) \
      || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 \
        && "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" \
        && "$BODYCAST_MARKER_STATE" == "app-ready" ) \
      || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 3 \
        && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ) \
    ) ) \
    || ( "$BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA" \
      && "$BODYCAST_MARKER_MANIFEST_ID" == "training-mutation-ledger-refresh-queue-v1" \
      && ( ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 && "$BODYCAST_MARKER_STATE" == "schema-applied" ) \
        || ( "$BODYCAST_MARKER_SCHEMA_VERSION" == 3 \
          && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ) ) ) \
    || ( "$BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA" \
      && "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" \
      && "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 \
      && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ) \
  ) ]]; then
  node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --check \
    "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR"
  bash "$ROOT_DIR/scripts/deploy-preflight-schema.sh"
  node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --apply \
    "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR"
  if read_release_marker; then marker_status=0; else marker_status=$?; fi
fi
if [[ "$marker_status" -eq 0 ]]; then
  if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" \
    && ( "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" || "$migration_free_marker_mode" == "glossary" ) ]]; then
    # The existing app-ready marker is compatibility-checked above. Its SHA
    # advances only after maintenance is confirmed below.
    active_schema_cutover=false
  else
    [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA" \
      && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ]] || {
      echo "Deployment SHA/state does not match the pending production schema-cutover marker; refusing app start." >&2
      release_failure 1
    }
    [[ "$BODYCAST_NON_SERVING_DEPLOY" == "1" ]] || {
      echo "A schema-cutover marker requires an exact-SHA non-serving deployment first." >&2
      release_failure 1
    }
    active_schema_cutover=true
  fi
elif [[ "$marker_status" -ne 1 ]]; then
  echo "Invalid production release marker; refusing deployment." >&2
  release_failure 1
fi
if [[ "$BODYCAST_NON_SERVING_DEPLOY" == "1" && "$marker_status" -ne 0 \
  && "$BODYCAST_MIGRATION_FREE_CANDIDATE" != "1" \
  && "$active_recovered_v4_release" != "true" ]]; then
  echo "A non-serving app deploy requires the exact-SHA schema-applied marker; the candidate will not start on the old schema." >&2
  release_failure 1
fi

compose config --quiet
if [[ "$blue_green_serving" == "true" ]]; then
  case "$previous_upstream" in
    bodycast-app-prod) previous_container="bodycast-app-prod" ;;
    bodycast-app-candidate) previous_container="bodycast-app-candidate" ;;
    *) echo "The active app slot is invalid for DNS verification." >&2; exit 1 ;;
  esac
  bodycast_assert_slot_alias "$previous_upstream" "$previous_container" || {
    echo "The loaded serving slot has a conflicting Docker DNS alias; no release container was changed." >&2
    exit 1
  }
  bodycast_assert_slot_alias "$candidate_upstream" "$candidate_container" || {
    echo "The inactive app slot has a conflicting Docker DNS alias; no release container was changed." >&2
    exit 1
  }
fi
assert_existing_db_healthy
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" ]]; then
  database_identity_before="$(bodycast_capture_production_db_identity "$DB_CONTAINER")"
  expected_prisma_database_identity="$(bodycast_production_db_endpoint_from_identity "$database_identity_before")"
fi
run_schema_preflight
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" ]]; then
  bodycast_prepare_migration_free_attestation "$DEPLOY_SHA" \
    "$BODYCAST_RELEASE_WORKFLOW_RUN_ID" "$BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT"
fi

if [[ "$BODYCAST_NON_SERVING_DEPLOY" == "0" && "$marker_status" -eq 1 ]] \
    && is_current_release_already_serving; then
  exit 0
fi

if [[ "$BODYCAST_NON_SERVING_DEPLOY" == "0" ]]; then
  if [[ "$blue_green_serving" == "true" ]]; then
    bodycast_stage_serving_route_config "$candidate_upstream"
  else
    bodycast_stage_serving_route_config
  fi
  route_stage="$BODYCAST_ROUTE_STAGE_PATH"
fi

if [[ "$blue_green_serving" == "true" ]]; then
  if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" == "1" ]]; then
    # After DDL, keep the exact captured old container alive but detached from
    # PostgreSQL while the compatible candidate is prepared behind maintenance.
    remove_stale_schema_change_candidate
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert-preserved-app-isolated
  else
    bodycast_verify_exact_serving_route "$previous_upstream"
    bodycast_probe_public_current_app
  fi
else
  # Maintenance is externally proven before prior-release capture or any app stop.
  publish_and_confirm_maintenance
  if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" \
    && ( "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" ) ]]; then
    # Advance only the audited app-ready handoff after compatibility, schema,
    # and maintenance checks pass; this app-only path never runs migrations.
    node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --apply \
      "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR"
    read_release_marker || release_failure 1
    [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA" \
      && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ]] || {
      echo "Schema handoff did not advance to the exact candidate SHA after maintenance." >&2
      release_failure 1
    }
    marker_status=0
  fi
fi
if [[ "$active_recovered_v4_release" == "true" ]]; then
  bodycast_assert_completed_v4_recovery_for_release "$DEPLOY_SHA"
fi
capture_previous_release
if [[ "$blue_green_serving" == "true" ]]; then
  if [[ "$BODYCAST_SCHEMA_CHANGE_BLUE_GREEN" != "1" ]]; then
    assert_previous_app_still_serving
  fi
fi

# Pin the exact running image before applying the already-built candidate tag.
# The exact app and migrator images were built and retained by exact-SHA CI.
assert_current_main_sha
if [[ "$active_recovered_v4_release" == "true" ]]; then
  bodycast_assert_completed_v4_recovery_for_release "$DEPLOY_SHA"
fi
docker image tag "$CI_IMAGE" "$candidate_image"
candidate_image_id="$(docker image inspect --format '{{.Id}}' "$candidate_image")"
[[ "$candidate_image_id" == "$CI_IMAGE_ID" ]] || {
  echo "Candidate image tag does not match the exact-SHA CI image." >&2
  release_failure 1
}
if docker image rm "$CI_IMAGE" >/dev/null 2>&1; then
  ci_image_alias_removed=true
else
  echo "Could not remove the temporary exact-SHA Docker image tag; slot and rollback tags remain authoritative." >&2
fi

if [[ "$previous_app_present" == "true" && "$blue_green_serving" != "true" ]]; then
  # Building can outlive a main update. Keep the prior app intact unless this
  # exact candidate is still the canonical main tip immediately before stop.
  assert_current_main_sha
  stop_exact_app_container "$previous_app_sha" "$previous_app_image_id" "$previous_app_container_id"
fi

# DB is deliberately excluded from this exact-SHA app-only replacement.
candidate_start_attempted=true
assert_current_main_sha
if [[ "$blue_green_serving" == "true" ]]; then
  BODYCAST_DISABLE_BACKGROUND_WORKERS=1 \
    BODYCAST_DEPLOY_SHA="$DEPLOY_SHA" compose_app_slot up --no-build -d --no-deps --force-recreate "$candidate_service"
else
  BODYCAST_DEPLOY_SHA="$DEPLOY_SHA" compose_app_slot up --no-build -d --no-deps --force-recreate "$candidate_service"
fi
candidate_container_id="$(docker inspect --format '{{.Id}}' "$candidate_container")"
[[ "$candidate_container_id" =~ ^[a-f0-9]{64}$ ]] || { echo "Candidate container identity is unavailable." >&2; release_failure 1; }

candidate_healthy=false
for attempt in $(seq 1 30); do
  app_status="$(docker inspect --format '{{with index .State "Health"}}{{.Status}}{{else}}{{.State.Status}}{{end}}' "$candidate_container")"
  if [[ "$app_status" == "healthy" ]]; then candidate_healthy=true; break; fi
  if [[ "$app_status" == "unhealthy" || "$app_status" == "exited" ]]; then
    compose_app_slot logs --tail=100 "$candidate_service"
    release_failure 1
  fi
  [[ "$attempt" == "30" ]] && { echo "Application healthcheck timed out." >&2; release_failure 1; }
  sleep 5
done
[[ "$candidate_healthy" == "true" ]] || { echo "Candidate app did not become healthy." >&2; release_failure 1; }

docker exec "$candidate_container" wget --quiet --tries=1 --output-document=- \
  http://127.0.0.1:3000/api/health | grep -q '"status":"ok"'
if [[ "$blue_green_serving" == "true" ]]; then
  docker exec "$candidate_container" wget --quiet --tries=1 --output-document=- \
    http://127.0.0.1:3000/api/readiness | grep -q '"status":"ok"'
fi

deployed_container_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$candidate_container")"
[[ "$deployed_container_sha" == "$DEPLOY_SHA" ]] || {
  echo "Running app container release label does not match the authorized exact SHA." >&2
  release_failure 1
}
deployed_container_image_id="$(docker inspect --format '{{.Image}}' "$candidate_container")"
[[ "$deployed_container_image_id" == "$candidate_image_id" ]] || {
  echo "Running app container image ID does not match the immutable built candidate image." >&2
  release_failure 1
}

if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" \
  && ( "$migration_free_marker_mode" == "auth" || "$migration_free_marker_mode" == "training" ) ]]; then
  if [[ "$blue_green_serving" == "true" ]]; then
    capture_migration_free_marker_for_rollback
  fi
  # App-ready is written only after the exact candidate is healthy above. In
  # blue-green mode the old route/app keep serving until the fenced cutover.
  node "$ROOT_DIR/scripts/production-schema-deploy-handoff.mjs" --apply \
    "$BODYCAST_MARKER_FILE_PATH" "$DEPLOY_SHA" "$ROOT_DIR"
  read_release_marker || release_failure 1
  [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA" \
    && ( "$BODYCAST_MARKER_STATE" == "schema-applied" || "$BODYCAST_MARKER_STATE" == "app-ready" ) ]] || {
    echo "Schema handoff did not advance to the exact healthy candidate SHA." >&2
    release_failure 1
  }
  write_bodycast_release_marker "$DEPLOY_SHA" app-ready
  read_release_marker || release_failure 1
  [[ "$BODYCAST_MARKER_RELEASE_SHA" == "$DEPLOY_SHA" \
    && "$BODYCAST_MARKER_STATE" == "app-ready" ]] || {
    echo "Healthy candidate could not advance its exact release marker to app-ready." >&2
    release_failure 1
  }
fi

if [[ "$active_schema_cutover" == "true" ]]; then
  release_state="CANDIDATE_VERIFIED"
  assert_current_main_sha
  write_bodycast_release_marker "$DEPLOY_SHA" app-ready
  echo "Exact SHA is deployed in confirmed maintenance; explicit V4 activation/replay and traffic check remain separate."
  exit 0
fi
if [[ "$active_recovered_v4_release" == "true" ]]; then
  bodycast_assert_completed_v4_recovery_for_release "$DEPLOY_SHA"
  release_state="CANDIDATE_VERIFIED"
  echo "Exact SHA is healthy behind confirmed maintenance; the Training atomic V4 serve fence remains the only route to traffic."
  exit 0
fi
if [[ "$BODYCAST_MIGRATION_FREE_CANDIDATE" == "1" ]]; then
  release_state="CANDIDATE_VERIFIED"
  assert_current_main_sha
  assert_existing_db_healthy
  BODYCAST_PRODUCTION_RELEASE_LOCK_HELD=1 BODYCAST_MIGRATION_FREE_SERVE=1 \
    BODYCAST_BLUE_GREEN_SERVING=1 \
    BODYCAST_EXPECTED_DB_IDENTITY="$database_identity_before" \
    BODYCAST_EXPECTED_PRISMA_DB_IDENTITY="$expected_prisma_database_identity" \
    BODYCAST_EXPECTED_PREVIOUS_APP_SHA="$previous_app_sha" \
    BODYCAST_EXPECTED_PREVIOUS_APP_IMAGE_ID="$previous_app_image_id" \
    BODYCAST_EXPECTED_PREVIOUS_APP_CONTAINER_ID="$previous_app_container_id" \
    BODYCAST_MIGRATION_FREE_MARKER_MODE="$migration_free_marker_mode" \
    BODYCAST_SCHEMA_CAPTURE_TARGET_SHA="$schema_capture_target_sha" \
    BODYCAST_DEPLOY_SHA="$DEPLOY_SHA" \
    bash "$ROOT_DIR/scripts/production-traffic-cutover.sh" migration-free-serving
  if [[ -n "$migration_free_marker_backup" ]]; then
    if ! rm -f -- "$migration_free_marker_backup"; then
      echo "POST-COMMIT CLEANUP WARNING: the exact prior marker backup remains at $migration_free_marker_backup." >&2
    else
      migration_free_marker_backup=""
    fi
  fi
  release_state="COMMITTED"
  trap - ERR
  set +e
  bodycast_retire_standby "$APP_CONTAINER" "$candidate_container"
  bodycast_remove_old_images
  echo "Exact SHA ${DEPLOY_SHA} passed database identity, Prisma schema compatibility, healthy candidate readiness, and blue-green serving-route checks."
  exit 0
fi
if [[ "$BODYCAST_NON_SERVING_DEPLOY" == "1" ]]; then
  release_state="CANDIDATE_VERIFIED"
  echo "Exact SHA is deployed in confirmed maintenance; serving commit was explicitly skipped."
  exit 0
fi

# All fatal correctness checks precede the only potentially serving mutation.
assert_existing_db_healthy
run_schema_preflight
marker_status=1
if read_release_marker; then marker_status=0; else marker_status=$?; fi
[[ "$marker_status" -eq 1 ]] || { echo "A release/recovery marker blocks ordinary serving." >&2; release_failure 1; }
bodycast_assert_safe_routes_location
[[ -f "$route_stage" && ! -L "$route_stage" ]] || { echo "Validated candidate route stage is missing or unsafe." >&2; release_failure 1; }
docker exec -i gymbeam-caddy caddy validate --adapter caddyfile --config - < "$route_stage"
assert_current_main_sha
bodycast_assert_safe_routes_location
[[ -f "$route_stage" && ! -L "$route_stage" ]] || { echo "Validated candidate route stage is missing or unsafe." >&2; release_failure 1; }

release_state="CANDIDATE_VERIFIED"
release_state="SERVING_COMMIT"
if ! mv -f -- "$route_stage" "${CADDY_ROUTES_PATH%/}/bodycast.caddy"; then
  echo "Serving route replacement failed before commit; traffic remains in maintenance." >&2
  release_failure 1
fi
release_state="COMMITTED"
route_stage=""
trap - ERR
set +e
echo "SERVING_COMMIT: exact candidate route replacement completed; release state is COMMITTED."

# Everything below is observational or cleanup. No failure can roll back the
# route or candidate after the live route replacement.
if ! docker exec gymbeam-caddy caddy reload \
  --address unix//run/caddy-admin/admin.sock \
  --config /etc/caddy/Caddyfile; then
  echo "POST-COMMIT VERIFICATION WARNING: explicit Caddy reload failed; committed route was not rolled back." >&2
fi
if ! bodycast_probe_public_candidate_observational; then
  echo "POST-COMMIT VERIFICATION WARNING: public APP_HOST health probe did not confirm HTTP 200; committed release was left untouched." >&2
  post_commit_probe_failed=true
fi
if [[ "$blue_green_serving" == "true" ]]; then
  bodycast_retire_standby "$APP_CONTAINER" "$candidate_container"
  bodycast_remove_old_images
fi
if [[ "$rollback_image_pinned" == "true" ]]; then
  echo "Prior image remains pinned as ${DEPLOY_ROLLBACK_IMAGE}; no automatic runtime rollback is attempted." >&2
fi
echo "DEPLOYED_SHA=${DEPLOY_SHA}"
if [[ "${post_commit_probe_failed}" == "true" ]]; then
  echo "Post-commit public verification failed; release remains committed and requires read-only investigation." >&2
  exit 1
fi
echo "BodyCast deployment completed for ${DEPLOY_SHA}; serving commit is ${release_state}."
exit 0
