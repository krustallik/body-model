run_readiness_rollback_scenario() {
# Fault-inject only the disposable candidate container. The old app and route
# remain live while the real deploy script exercises its readiness rollback.
stop_candidate_once() {
  for attempt in $(seq 1 300); do
    local name state sha
    name="$(docker ps --all --filter 'name=^/bodycast-app-candidate$' --format '{{.Names}}')"
    if [[ "$name" == bodycast-app-candidate ]]; then
      state="$(docker inspect --format '{{.State.Status}}' bodycast-app-candidate)"
      sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-candidate)"
      if [[ "$state" == running && "$sha" == "$DEPLOY_SHA" ]]; then
        docker stop --time 0 bodycast-app-candidate >/dev/null
        echo "stopped exact disposable candidate at readiness"
        return 0
      fi
    fi
    sleep 0.1
  done
  echo "candidate readiness fault injection timed out" >&2
  return 1
}
start_ms="$(date +%s%3N)"
stop_candidate_once > "$REHEARSAL_ROOT/readiness-injection.log" 2>&1 & stopper_pid=$!
set +e
run_attempt readiness-rollback 0
readiness_status=$?
set -e
end_ms="$(date +%s%3N)"
if ! wait "$stopper_pid"; then
  echo "Candidate readiness injection output:" >&2
  tail -n 40 "$REHEARSAL_ROOT/readiness-injection.log" >&2 || true
  echo "Readiness deployment output:" >&2
  tail -n 60 "$REHEARSAL_ROOT/readiness-rollback.log" >&2 || true
  fail "candidate readiness failure was not injected"
fi
stopper_pid=""
[[ "$readiness_status" -ne 0 ]] || fail "fault-injected candidate unexpectedly passed readiness"
source scripts/production-route-primitives.sh
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-prod ]] || fail "readiness failure changed the prior serving route"
[[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)" == healthy ]] \
  || fail "prior app lost readiness during candidate failure"
[[ -z "$(docker ps --all --filter 'name=^/bodycast-app-candidate$' --format '{{.Names}}')" ]] \
  || fail "failed candidate was not removed after readiness rollback"
printf 'readiness-rollback\tpassed\tinjected_candidate_failure=true\tprior_slot=bodycast-app-prod\n' \
  > "$readiness_failure_log"
echo "REHEARSAL_PHASE=readiness-rollback injected_candidate_failure=true prior_slot=bodycast-app-prod start_ms=$start_ms end_ms=$end_ms"
}

run_candidate_start_failure_scenario() {
# Fail the actual isolated candidate `compose up` command before a container
# exists. The real deploy failure handler must preserve the parent app/route.
# The preceding failed deployment runs the normal EXIT cleanup, which removes
# the candidate's temporary Docker image alias. Reload the exact candidate
# artifact before exercising this separate failure mode.
local docker_real
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "reloaded candidate image label does not match exact main SHA"
docker_real="$(command -v docker)"
start_failure_shim_dir="$REHEARSAL_ROOT/run/start-failure-docker-shim"
start_failure_injected="$REHEARSAL_ROOT/run/start-failure-injected"
start_failure_command_log="$REHEARSAL_ROOT/run/start-failure-compose-commands.log"
mkdir -m 700 "$start_failure_shim_dir"
cat > "$start_failure_shim_dir/docker" <<'SH'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "$1" == compose && "$*" == *"up --no-build"* ]]; then
  printf '%s\n' "$*" >> "$BODYCAST_REHEARSAL_START_FAILURE_COMMANDS"
fi
if [[ "$BODYCAST_REHEARSAL_INJECT_START_FAILURE" == 1 \
  && "$1" == compose \
  && "$*" == *"up --no-build -d --no-deps --force-recreate app-candidate"* \
  && ! -e "$BODYCAST_REHEARSAL_START_FAILURE_INJECTED" ]]; then
  touch "$BODYCAST_REHEARSAL_START_FAILURE_INJECTED"
  echo "Injected isolated candidate container start failure." >&2
  exit 42
fi
exec "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@"
SH
chmod 700 "$start_failure_shim_dir/docker"
set +e
BODYCAST_REHEARSAL_REAL_DOCKER="$docker_real" \
BODYCAST_REHEARSAL_INJECT_START_FAILURE=1 \
BODYCAST_REHEARSAL_START_FAILURE_INJECTED="$start_failure_injected" \
BODYCAST_REHEARSAL_START_FAILURE_COMMANDS="$start_failure_command_log" \
PATH="$start_failure_shim_dir:$PATH" run_attempt candidate-start-failure 1
start_failure_status=$?
set -e
if [[ "$start_failure_status" -ne 42 || ! -f "$start_failure_injected" ]]; then
  echo "Candidate start injection did not produce the expected status and marker; the deploy output follows:" >&2
  tail -n 40 "$REHEARSAL_ROOT/candidate-start-failure.log" >&2 || true
  echo "Matching Compose start arguments:" >&2
  tail -n 10 "$start_failure_command_log" >&2 || true
  fail "candidate container start failure was not injected"
fi
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-prod ]] \
  || fail "candidate start failure changed the parent serving route"
[[ "$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-prod)" == "$BASE_SHA" \
  && "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)" == healthy ]] \
  || fail "the exact parent app was not healthy after candidate start failure"
[[ -z "$(docker ps --all --filter 'name=^/bodycast-app-candidate$' --format '{{.Names}}')" ]] \
  || fail "failed candidate start left a candidate container behind"
printf 'candidate-start-failure\tinjected\t42\tparent-route\tbodycast-app-prod\tparent-healthy\ttrue\tcandidate-absent\ttrue\n' \
  > "$candidate_start_failure_log"
echo "REHEARSAL_PHASE=candidate-start-failure injected=true prior_slot=bodycast-app-prod candidate_absent=true"
}

run_database_readiness_rollback_scenario() {
# Candidate-start rollback also runs the normal EXIT cleanup, so restore the
# exact CI image alias before the DB-backed readiness attempt.
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "reloaded candidate image label does not match exact main SHA"

# Remove only the candidate app's disposable PostgreSQL network attachment.
# This makes its real `/api/readiness` SELECT fail while the prior app and DB
# remain connected and serving.
db_readiness_injected="$REHEARSAL_ROOT/run/database-readiness-injected"
cat > "$REHEARSAL_ROOT/run/disconnect-candidate-db.sh" <<'SH'
#!/usr/bin/env bash
set -Eeuo pipefail
for attempt in $(seq 1 3000); do
  name="$(docker ps --all --filter 'name=^/bodycast-app-candidate$' --format '{{.Names}}')"
  if [[ "$name" == bodycast-app-candidate ]]; then
    state="$(docker inspect --format '{{.State.Status}}' bodycast-app-candidate)"
    sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-candidate)"
    attached="$(docker inspect --format '{{if index .NetworkSettings.Networks "bodycast-backend-prod"}}attached{{end}}' bodycast-app-candidate)"
    members="$(docker network inspect --format '{{range .Containers}}{{println .Name}}{{end}}' bodycast-backend-prod)"
    if [[ "$state" == running && "$sha" == "$DEPLOY_SHA" && "$attached" == attached \
      && "$members" == *bodycast-app-prod* && "$members" == *bodycast-db-prod* \
      && "$members" == *bodycast-app-candidate* ]]; then
      docker network disconnect bodycast-backend-prod bodycast-app-candidate
      touch "$BODYCAST_REHEARSAL_DATABASE_READINESS_INJECTED"
      echo "Disconnected only the exact candidate from the isolated database network."
      exit 0
    fi
  fi
  sleep 0.1
done
echo "Timed out before the exact isolated candidate/database network could be verified." >&2
exit 1
SH
chmod 700 "$REHEARSAL_ROOT/run/disconnect-candidate-db.sh"
set +e
DEPLOY_SHA="$DEPLOY_SHA" BODYCAST_REHEARSAL_DATABASE_READINESS_INJECTED="$db_readiness_injected" \
  bash "$REHEARSAL_ROOT/run/disconnect-candidate-db.sh" \
  > "$REHEARSAL_ROOT/database-readiness-injection.log" 2>&1 & stopper_pid=$!
run_attempt database-readiness-rollback 2
db_readiness_status=$?
set -e
wait "$stopper_pid" || fail "candidate database-readiness failure was not injected"
stopper_pid=""
[[ "$db_readiness_status" -ne 0 && -f "$db_readiness_injected" ]] \
  || fail "database-backed candidate readiness unexpectedly passed"
source scripts/production-route-primitives.sh
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-prod ]] \
  || fail "database-backed readiness failure changed the parent serving route"
[[ "$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-prod)" == "$BASE_SHA" \
  && "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)" == healthy ]] \
  || fail "the exact parent app was not healthy after database-backed readiness failure"
[[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-db-prod)" == healthy ]] \
  || fail "isolated PostgreSQL became unhealthy during candidate readiness failure"
database_probe="$(docker compose -f docker-compose.prod.yml exec -T db sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT 1"')"
[[ "$database_probe" == 1 ]] || fail "isolated PostgreSQL stopped answering after candidate network isolation"
[[ -z "$(docker ps --all --filter 'name=^/bodycast-app-candidate$' --format '{{.Names}}')" ]] \
  || fail "database-readiness rollback left a candidate container behind"
printf 'database-readiness-failure\tinjected\tcandidate-db-network-disconnected\tparent-route\tbodycast-app-prod\tparent-healthy\ttrue\tdb-healthy\ttrue\tdb-select-1\ttrue\tcandidate-absent\ttrue\n' \
  > "$database_readiness_failure_log"
echo "REHEARSAL_PHASE=database-readiness-rollback injected_database_unreachable=true prior_slot=bodycast-app-prod candidate_absent=true"
}

run_interrupted_cutover_scenario() {
# Interrupt only the exact cutover shell after Caddy has loaded the candidate
# route. The existing INT/TERM handler leaves a recovery stage for the wrapper
# to reconcile back to the known healthy parent.
local docker_real
docker_real="$(command -v docker)"
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "reloaded candidate image label does not match exact main SHA"
interrupt_shim_dir="$REHEARSAL_ROOT/run/interrupt-docker-shim"
interrupt_injected="$REHEARSAL_ROOT/run/interrupted-cutover-injected"
mkdir -m 700 "$interrupt_shim_dir"
cat > "$interrupt_shim_dir/docker" <<'SH'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "$BODYCAST_REHEARSAL_INTERRUPT_CUTOVER" == 1 \
  && "$1" == exec && "$2" == gymbeam-caddy \
  && "$3" == caddy && "$4" == reload \
  && ! -e "$BODYCAST_REHEARSAL_INTERRUPT_INJECTED" ]]; then
  "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@" >/dev/null || {
    echo "Caddy failed to load the route before the interruption injection." >&2
    exit 1
  }
  source scripts/production-route-primitives.sh
  bodycast_verify_exact_serving_route bodycast-app-candidate || {
    echo "The exact candidate route was not loaded before interruption." >&2
    exit 1
  }
  target_pid="$PPID"
  for depth in 1 2 3 4 5; do
    target_command="$(ps -p "$target_pid" -o args= 2>/dev/null || true)"
    if [[ "$target_command" == *"scripts/production-traffic-cutover.sh migration-free-serving"* ]]; then
      touch "$BODYCAST_REHEARSAL_INTERRUPT_INJECTED"
      kill -TERM "$target_pid"
      exit 0
    fi
    target_pid="$(ps -p "$target_pid" -o ppid= 2>/dev/null | tr -d ' ')"
    [[ "$target_pid" =~ ^[0-9]+$ && "$target_pid" -gt 1 ]] || break
  done
  echo "Could not identify the exact cutover process for interruption." >&2
  exit 1
fi
exec "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@"
SH
chmod 700 "$interrupt_shim_dir/docker"
set +e
BODYCAST_REHEARSAL_REAL_DOCKER="$docker_real" \
BODYCAST_REHEARSAL_INTERRUPT_CUTOVER=1 \
BODYCAST_REHEARSAL_INTERRUPT_INJECTED="$interrupt_injected" \
PATH="$interrupt_shim_dir:$PATH" run_attempt interrupted-cutover 3
interrupted_cutover_status=$?
set -e
if [[ "$interrupted_cutover_status" -ne 143 || ! -f "$interrupt_injected" ]]; then
  echo "The cutover interruption was not injected into the exact transition; the isolated attempt log follows:" >&2
  tail -n 40 "$REHEARSAL_ROOT/interrupted-cutover.log" >&2 || true
  fail "cutover interruption did not produce the expected TERM exit and marker"
fi
source scripts/production-route-primitives.sh
bodycast_reconcile_unknown_route || fail "interrupted cutover could not reconcile the exact prior route"
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-prod ]] \
  || fail "interrupted cutover did not restore the prior serving route"
[[ "$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-prod)" == "$BASE_SHA" \
  && "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)" == healthy ]] \
  || fail "the exact parent app was not healthy after interrupted cutover recovery"
parent_worker_flag="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' bodycast-app-prod \
  | sed -n 's/^BODYCAST_DISABLE_BACKGROUND_WORKERS=//p')"
candidate_worker_flag="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' bodycast-app-candidate \
  | sed -n 's/^BODYCAST_DISABLE_BACKGROUND_WORKERS=//p')"
[[ "$parent_worker_flag" != 1 && "$candidate_worker_flag" == 1 ]] \
  || fail "interrupted cutover changed the prior worker owner or enabled candidate workers"
route_recovery_marker="$(dirname "$CADDY_ROUTES_PATH")/.bodycast-route-unknown"
[[ ! -e "$route_recovery_marker" && ! -L "$route_recovery_marker" ]] \
  || fail "interrupted cutover left the unresolved route marker after reconciliation"
shopt -s nullglob
interrupted_route_stages=("$(dirname "$CADDY_ROUTES_PATH")"/.bodycast-route-stage.*)
[[ "${#interrupted_route_stages[@]}" -eq 0 ]] \
  || fail "interrupted cutover left staged route recovery files after reconciliation"
printf 'interrupted-cutover\tTERM\t143\tprior-route\tbodycast-app-prod\troute-restored\ttrue\tparent-healthy\ttrue\tworker-owner-preserved\ttrue\trecovery-evidence-cleared\ttrue\n' \
  > "$interrupted_cutover_log"
echo "REHEARSAL_PHASE=interrupted-cutover signal=TERM prior_route_restored=true worker_owner_preserved=true"
}

run_failure_scenarios() {
  run_readiness_rollback_scenario
  run_candidate_start_failure_scenario
  run_database_readiness_rollback_scenario
  run_interrupted_cutover_scenario
}
