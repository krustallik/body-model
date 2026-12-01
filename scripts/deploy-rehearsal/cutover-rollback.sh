run_cutover_rollback_scenario() {
# Simulate an ambiguous Caddy reload result after the candidate route has
# actually loaded and accepted a Training write through public HTTPS.
local docker_real rollback_session_cancel_status
docker_real="$(command -v docker)"
docker_shim_dir="$REHEARSAL_ROOT/run/docker-shim"
mkdir -m 700 "$docker_shim_dir"
cat > "$docker_shim_dir/docker" <<'SH'
#!/usr/bin/env bash
set -Eeuo pipefail
inject_enabled=0
argv_matches=0
marker_exists=0
[[ "${BODYCAST_REHEARSAL_INJECT_CUTOVER_FAILURE:-}" == 1 ]] && inject_enabled=1
[[ "${1:-}" == exec && "${2:-}" == gymbeam-caddy \
  && "${3:-}" == caddy && "${4:-}" == reload ]] && argv_matches=1
[[ -e "${BODYCAST_REHEARSAL_CUTOVER_INJECTED:-}" ]] && marker_exists=1
diagnostic_file="${BODYCAST_REHEARSAL_CUTOVER_DIAGNOSTIC:-}"
if [[ -n "$diagnostic_file" ]]; then
  printf 'docker-shim-call\tinjection_enabled=%s\targv_matches=%s\tmarker_exists=%s\n' \
    "$inject_enabled" "$argv_matches" "$marker_exists" >> "$diagnostic_file"
fi
if [[ "$inject_enabled" == 1 && "$argv_matches" == 1 \
  && ! -e "$BODYCAST_REHEARSAL_CUTOVER_INJECTED" ]]; then
  touch "$BODYCAST_REHEARSAL_CUTOVER_INJECTED"
  if [[ -n "$diagnostic_file" ]]; then printf 'injection-marker-created\n' >> "$diagnostic_file"; fi
  "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@" >/dev/null || {
    echo "Caddy did not load the candidate route before write injection." >&2
    exit 1
  }
  source scripts/production-route-primitives.sh
  bodycast_verify_exact_serving_route bodycast-app-candidate || {
    echo "The exact candidate route was not loaded before write injection." >&2
    exit 1
  }
  write_status="$(curl --silent --show-error --max-time 10 --output "$BODYCAST_REHEARSAL_AUTH_RESPONSE" \
    --write-out '%{http_code}' --cookie "$BODYCAST_REHEARSAL_AUTH_COOKIE_JAR" \
    --cookie-jar "$BODYCAST_REHEARSAL_AUTH_COOKIE_JAR" \
    --header 'content-type: application/json' --header "Origin: $BODYCAST_REHEARSAL_TRUSTED_ORIGIN" \
    --data-binary '{"timeZone":"UTC"}' \
    "https://localhost:$BODYCAST_REHEARSAL_HTTPS_PORT/api/v1/training/sessions/start-dynamic")" || {
      echo "Candidate Training API write failed after the route loaded." >&2
      exit 1
    }
  [[ "$write_status" == 201 ]] || {
    echo "Candidate Training API write returned an unexpected HTTP status." >&2
    exit 1
  }
  session_id="$(node --input-type=module -e 'import { readFileSync } from "node:fs"; const body = JSON.parse(readFileSync(process.argv[1], "utf8")); if (!Number.isSafeInteger(body?.session?.id) || body.session.id < 1) process.exit(1); process.stdout.write(String(body.session.id));' "$BODYCAST_REHEARSAL_AUTH_RESPONSE")"
  printf '%s\n' "$session_id" > "$BODYCAST_REHEARSAL_ROLLBACK_SESSION_ID"
  date +%s%3N > "$BODYCAST_REHEARSAL_CUTOVER_FAILURE_AT"
  echo "Reported an ambiguous Caddy reload failure after the candidate accepted a public Training write." >&2
  exit 42
fi
exec "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@"
SH
chmod 700 "$docker_shim_dir/docker"
cutover_injected="$REHEARSAL_ROOT/run/cutover-injected"
cutover_failure_at="$REHEARSAL_ROOT/run/cutover-failure-at-ms"
rollback_session_id="$REHEARSAL_ROOT/run/rollback-session-id"
cutover_docker_shim_diagnostic="$REHEARSAL_ROOT/run/cutover-docker-shim.tsv"
: > "$cutover_docker_shim_diagnostic"
chmod 600 "$cutover_docker_shim_diagnostic"
export BODYCAST_REHEARSAL_HTTPS_PORT="$https_port"
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "reloaded candidate image label does not match exact main SHA"
docker image tag "bodycast-app:$DEPLOY_SHA" "bodycast-app-candidate:latest"
set +e
BODYCAST_REHEARSAL_REAL_DOCKER="$docker_real" \
BODYCAST_REHEARSAL_INJECT_CUTOVER_FAILURE=1 \
BODYCAST_REHEARSAL_CUTOVER_INJECTED="$cutover_injected" \
BODYCAST_REHEARSAL_CUTOVER_FAILURE_AT="$cutover_failure_at" \
BODYCAST_REHEARSAL_ROLLBACK_SESSION_ID="$rollback_session_id" \
BODYCAST_REHEARSAL_CUTOVER_DIAGNOSTIC="$cutover_docker_shim_diagnostic" \
BODYCAST_REHEARSAL_DOCKER_SHIM="$docker_shim_dir/docker" \
BODYCAST_REHEARSAL_AUTH_COOKIE_JAR="$auth_cookie_jar" \
BODYCAST_REHEARSAL_AUTH_RESPONSE="$auth_response" \
BODYCAST_REHEARSAL_TRUSTED_ORIGIN="https://localhost:$https_port" \
PATH="$docker_shim_dir:$PATH" run_attempt cutover-rollback 4
cutover_rollback_status=$?
set -e
if [[ "$cutover_rollback_status" -eq 0 || ! -f "$cutover_injected" || ! -f "$cutover_failure_at" \
  || ! -s "$rollback_session_id" ]]; then
  echo "Candidate write/Caddy failure rollback was not injected; the isolated attempt log follows:" >&2
  tail -n 40 "$REHEARSAL_ROOT/cutover-rollback.log" >&2 || true
  echo "Docker shim boundary diagnostics follow:" >&2
  tail -n 40 "$cutover_docker_shim_diagnostic" >&2 || true
  fail "candidate write/Caddy failure rollback was not injected"
fi
source scripts/production-route-primitives.sh
[[ "$(bodycast_serving_upstream_from_route_file)" == bodycast-app-prod ]] \
  || fail "failed candidate cutover did not restore the prior loaded route"
bodycast_verify_exact_serving_route bodycast-app-prod \
  || fail "failed candidate cutover did not load the exact prior route"
[[ "$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-prod)" == "$BASE_SHA" \
  && "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)" == healthy ]] \
  || fail "the exact immediate-parent app was not healthy after candidate rollback"
route_recovery_marker="$(dirname "$CADDY_ROUTES_PATH")/.bodycast-route-unknown"
session_id="$(<"$rollback_session_id")"
active_status="$(curl --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
  "https://localhost:$https_port/api/v1/training/sessions/active")"
[[ "$active_status" == 200 ]] || fail "prior app could not read Training state after rollback (HTTP $active_status)"
BODYCAST_EXPECTED_ROLLBACK_SESSION_ID="$session_id" node --input-type=module - "$auth_response" <<'NODE'
import { readFileSync } from "node:fs";
const active = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (active?.session?.id !== Number(process.env.BODYCAST_EXPECTED_ROLLBACK_SESSION_ID)) {
  throw new Error("The prior app did not read back the candidate-created Training session.");
}
NODE
rollback_session_cancel_status="$(curl --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data '{}' "https://localhost:$https_port/api/v1/training/sessions/$session_id/cancel")"
[[ "$rollback_session_cancel_status" == 200 ]] \
  || fail "the verified rollback Training session could not be closed before worker handoff (HTTP $rollback_session_cancel_status)"
BODYCAST_EXPECTED_ROLLBACK_SESSION_ID="$session_id" node --input-type=module - "$auth_response" <<'NODE'
import { readFileSync } from "node:fs";
const result = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (result?.session?.id !== Number(process.env.BODYCAST_EXPECTED_ROLLBACK_SESSION_ID)
  || result.session.status !== "CANCELLED") {
  throw new Error("The verified rollback Training session was not retained as cancelled after read-back.");
}
NODE
bodycast_reconcile_unknown_route \
  || fail "compatible rollback could not reconcile the exact healthy parent route"
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-prod ]] \
  || fail "parent route is not active after route reconciliation"
shopt -s nullglob
route_recovery_stages=("$(dirname "$CADDY_ROUTES_PATH")"/.bodycast-route-stage.*)
[[ ! -e "$route_recovery_marker" && ! -L "$route_recovery_marker" \
  && "${#route_recovery_stages[@]}" -eq 0 ]] \
  || fail "route reconciliation left unresolved marker or staged recovery evidence"
rollback_verified_at="$(date +%s%3N)"
rollback_failure_at="$(<"$cutover_failure_at")"
rollback_elapsed_ms="$(( rollback_verified_at - rollback_failure_at ))"
(( rollback_elapsed_ms <= 30000 )) || fail "verified compatible rollback exceeded 30 seconds"
printf 'cutover-rollback\t201\t%s\tread-back\t200\t%s\t%s\t%s\n' \
  "$session_id" "$rollback_failure_at" "$rollback_verified_at" "$rollback_elapsed_ms" > "$rollback_write_log"
echo "REHEARSAL_PHASE=cutover-rollback injected_caddy_reload_failure=true app_write_survived=true elapsed_ms=$rollback_elapsed_ms"
}
