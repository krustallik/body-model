run_worker_handoff_scenarios() {
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "candidate worker image label does not match exact main SHA"
docker image tag "bodycast-app:$DEPLOY_SHA" "bodycast-app-candidate:latest"
start_ms="$(date +%s%3N)"
worker_handoff_shim_dir="$REHEARSAL_ROOT/run/worker-handoff-docker-shim"
worker_handoff_waiting="$REHEARSAL_ROOT/run/worker-handoff-waiting"
worker_handoff_ready="$REHEARSAL_ROOT/run/worker-handoff-ready"
worker_handoff_injected="$REHEARSAL_ROOT/run/worker-handoff-injected"
mkdir -m 700 "$worker_handoff_shim_dir"
cat > "$worker_handoff_shim_dir/docker" <<'SH'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ "$BODYCAST_REHEARSAL_INJECT_WORKER_HANDOFF" == 1 \
  && "$1" == compose \
  && "$*" == *"--profile worker up -d --no-deps --no-build --force-recreate app-worker"* \
  && ! -e "$BODYCAST_REHEARSAL_WORKER_HANDOFF_INJECTED" ]]; then
  touch "$BODYCAST_REHEARSAL_WORKER_HANDOFF_INJECTED"
  touch "$BODYCAST_REHEARSAL_WORKER_HANDOFF_WAITING"
  for attempt in $(seq 1 300); do
    [[ ! -e "$BODYCAST_REHEARSAL_WORKER_HANDOFF_READY" ]] || exec "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@"
    sleep 1
  done
  echo "Timed out waiting for isolated worker-handoff queue fixtures." >&2
  exit 1
fi
exec "$BODYCAST_REHEARSAL_REAL_DOCKER" "$@"
SH
chmod 700 "$worker_handoff_shim_dir/docker"
BODYCAST_REHEARSAL_REAL_DOCKER="$(command -v docker)" \
BODYCAST_REHEARSAL_INJECT_WORKER_HANDOFF=1 \
BODYCAST_REHEARSAL_WORKER_HANDOFF_INJECTED="$worker_handoff_injected" \
BODYCAST_REHEARSAL_WORKER_HANDOFF_WAITING="$worker_handoff_waiting" \
BODYCAST_REHEARSAL_WORKER_HANDOFF_READY="$worker_handoff_ready" \
PATH="$worker_handoff_shim_dir:$PATH" run_attempt forward 5 <&0 & worker_handoff_pid=$!
stopper_pid="$worker_handoff_pid"
worker_handoff_injection_seen=false
for attempt in $(seq 1 300); do
  if [[ -f "$worker_handoff_waiting" ]]; then
    worker_handoff_injection_seen=true
    break
  fi
  if ! kill -0 "$worker_handoff_pid" 2>/dev/null; then break; fi
  sleep 1
done
[[ "$worker_handoff_injection_seen" == true ]] || {
  echo "Forward deployment output before worker handoff:" >&2
  tail -n 60 "$REHEARSAL_ROOT/forward.log" >&2 || true
  fail "the exact candidate worker-start boundary was not reached"
}
source scripts/production-route-primitives.sh
[[ "$(bodycast_serving_upstream_from_route_file)" == bodycast-app-candidate ]] \
  && bodycast_verify_exact_serving_route bodycast-app-candidate \
  || fail "worker queue fixtures were requested before the exact candidate route was published"
[[ "$(docker ps --all --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}')" == "" ]] \
  || fail "an unexpected worker sidecar exists before candidate ownership transfer"
for app_container in bodycast-app-prod bodycast-app-candidate; do
  app_worker_flag="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$app_container" \
    | sed -n 's/^BODYCAST_DISABLE_BACKGROUND_WORKERS=//p')"
  [[ "$app_worker_flag" == 1 ]] || fail "both web apps were not worker-disabled during handoff fixture setup"
done
prepare_worker_handoff_work
touch "$worker_handoff_ready"
if wait "$worker_handoff_pid"; then
  forward_status=0
else
  forward_status=$?
fi
stopper_pid=""
[[ "$forward_status" -eq 0 ]] || fail "forward blue-to-green deployment failed; see forward.log"
end_ms="$(date +%s%3N)"
assert_serving_slot bodycast-app-candidate bodycast-app-candidate
assert_auth_session blue-to-green present
echo "REHEARSAL_PHASE=blue-to-green slot=bodycast-app-candidate sha=$DEPLOY_SHA start_ms=$start_ms end_ms=$end_ms"
printf 'blue-to-green\t%s\t%s\n' "$start_ms" "$end_ms" >> "$phase_log"

IFS=$'\t' read -r _ worker_profile_id worker_health_date worker_session_id worker_set_id \
  worker_queue_state worker_candidate_sha < "$worker_handoff_log"
IFS='|' read -r health_requested health_completed health_token_null health_until_null \
  training_requested training_completed training_token_null training_until_null \
  <<< "$worker_queue_state"
[[ "$worker_profile_id" =~ ^[1-9][0-9]*$ && "$worker_session_id" =~ ^[1-9][0-9]*$ \
  && "$worker_set_id" =~ ^[1-9][0-9]*$ && "$worker_candidate_sha" == "$DEPLOY_SHA" ]] \
  || fail "worker-handoff fixture identifiers are incomplete"
worker_container_fields="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}|{{.Image}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-worker-prod)"
IFS='|' read -r worker_sha worker_image worker_health <<< "${worker_container_fields%%$'\n'*}"
worker_app_image="$(docker inspect --format '{{.Image}}' bodycast-app-candidate)"
worker_disabled="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' bodycast-app-worker-prod \
  | sed -n 's/^BODYCAST_DISABLE_BACKGROUND_WORKERS=//p')"
[[ "$worker_sha" == "$DEPLOY_SHA" && "$worker_image" == "$worker_app_image" && "$worker_health" == healthy \
  && "$worker_disabled" == 0 ]] \
  || fail "candidate worker sidecar identity, readiness, or active role is incorrect"
worker_queue_complete=false
for attempt in $(seq 1 300); do
  worker_queue_state="$(docker exec -i bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF "|" -c "$1"' \
    sh "SELECT h.\"requestedGeneration\", h.\"completedGeneration\", h.\"leaseToken\" IS NULL, h.\"leaseUntil\" IS NULL, t.\"requestedGeneration\", t.\"completedGeneration\", t.\"leaseToken\" IS NULL, t.\"leaseUntil\" IS NULL FROM \"HealthSyncRefreshJob\" h JOIN \"TrainingRefreshJob\" t USING (\"profileId\") WHERE h.\"profileId\" = $worker_profile_id")"
  IFS='|' read -r health_requested health_completed health_token_null health_until_null \
    training_requested training_completed training_token_null training_until_null \
    <<< "$worker_queue_state"
  if (( attempt == 1 || attempt % 15 == 0 )); then
    printf 'REHEARSAL_WORKER_QUEUE_PROGRESS health=%s/%s training=%s/%s\n' \
      "$health_completed" "$health_requested" "$training_completed" "$training_requested"
  fi
  if [[ "$health_requested" =~ ^[1-9][0-9]*$ && "$health_completed" == "$health_requested" \
    && "$health_token_null" == t && "$health_until_null" == t \
    && "$training_requested" =~ ^[1-9][0-9]*$ && "$training_completed" == "$training_requested" \
    && "$training_token_null" == t && "$training_until_null" == t ]]; then
    worker_queue_complete=true
    break
  fi
  sleep 2
done
if [[ "$worker_queue_complete" != true ]]; then
  training_diagnostic="$(docker exec -i bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF "|" -c "$1"' \
    sh "SELECT \"requestedGeneration\", \"completedGeneration\", \"attemptCount\", COALESCE(\"lastProgressStage\", ''), COALESCE(\"lastErrorType\", '') FROM \"TrainingRefreshJob\" WHERE \"profileId\" = $worker_profile_id")" \
    || training_diagnostic="unavailable"
  printf 'REHEARSAL_TRAINING_REFRESH_DIAGNOSTIC=%s\n' "$training_diagnostic" >&2
  docker logs --tail 200 bodycast-app-worker-prod 2>&1 | node --input-type=module -e '
import { readFileSync } from "node:fs";
const allowedEvents = new Set([
  "training_refresh_worker_ready", "training_refresh_worker_started",
  "training_refresh_worker_completed", "training_refresh_worker_failed",
  "training_refresh_worker_poll_failed", "training_refresh_worker_liveness_audit_failed",
  "training_refresh_production_generation_not_current",
]);
const allowedFields = ["generation", "attempt", "failedStage", "errorType", "errorCode", "errorFrame",
  "transactionFailureKind", "transactionTimeoutMs", "transactionElapsedMs", "sourceChangeCount",
  "productionCurrent", "latestModeledDate", "invalidationGeneration",
  "productionPublishedGeneration", "productionStaleFromDate"];
for (const line of readFileSync(0, "utf8").split(/\r?\n/)) {
  try {
    const row = JSON.parse(line);
    if (!allowedEvents.has(row.event)) continue;
    const event = { event: row.event };
    for (const field of allowedFields) if (row[field] !== undefined) event[field] = row[field];
    console.error(JSON.stringify(event));
  } catch { /* Ignore non-JSON container log lines. */ }
}
' || true
  fail "candidate sidecar did not complete both durable refresh generations within 10 minutes"
fi
worker_log="$REHEARSAL_ROOT/run/candidate-worker.log"
worker_events_log="$REHEARSAL_ROOT/run/candidate-worker-events.tsv"
docker logs bodycast-app-worker-prod > "$worker_log" 2>&1 || fail "candidate worker logs could not be read"
node --input-type=module - "$worker_log" "$health_requested" "$training_requested" "$worker_events_log" <<'NODE'
import { readFileSync } from "node:fs";
import { writeFileSync } from "node:fs";
const lines = readFileSync(process.argv[2], "utf8").split(/\r?\n/);
const events = lines.flatMap((line) => {
  try { const row = JSON.parse(line); return typeof row?.event === "string" ? [row] : []; }
  catch { return []; }
});
const healthGeneration = Number(process.argv[3]);
const trainingGeneration = Number(process.argv[4]);
const healthStarts = events.filter((row) => row.event === "health_sync_refresh_worker_started"
  && row.queuedGeneration === healthGeneration);
const healthStartAttempts = new Set(healthStarts.map((row) => row.attempt));
const healthDone = events.find((row) => row.event === "health_sync_refresh_worker_completed"
  && healthStartAttempts.has(row.attempt));
const trainingStarts = events.filter((row) => row.event === "training_refresh_worker_started"
  && row.generation === trainingGeneration);
const trainingStartAttempts = new Set(trainingStarts.map((row) => row.attempt));
const trainingDone = events.find((row) => row.event === "training_refresh_worker_completed"
  && row.generation === trainingGeneration && trainingStartAttempts.has(row.attempt));
if (healthStarts.length === 0 || !healthDone || trainingStarts.length === 0 || !trainingDone) {
  throw new Error("Exact candidate sidecar logs do not prove both expected queue generations started and completed.");
}
const healthStart = healthStarts.find((row) => row.attempt === healthDone.attempt);
const trainingStart = trainingStarts.find((row) => row.attempt === trainingDone.attempt);
const records = [
  ["event", "health-started", healthGeneration, healthStart.attempt],
  ["event", "health-completed", healthGeneration, healthDone.attempt],
  ["event", "training-started", trainingGeneration, trainingStart.attempt],
  ["event", "training-completed", trainingGeneration, trainingDone.attempt],
];
writeFileSync(process.argv[5], `${records.map((record) => record.join("\t")).join("\n")}\n`, { mode: 0o600 });
NODE
cat "$worker_events_log" >> "$worker_handoff_log"
persisted_sources="$(docker exec -i bodycast-db-prod sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF "|" -c "$1"' \
  sh "SELECT (SELECT count(*) FROM \"DailyHealthData\" WHERE \"profileId\" = $worker_profile_id AND \"date\" = '$worker_health_date'), (SELECT count(*) FROM \"StrengthDiarySession\" WHERE \"profileId\" = $worker_profile_id AND id = $worker_session_id AND status = 'COMPLETED'), (SELECT count(*) FROM \"StrengthSet\" s JOIN \"StrengthSessionExercise\" e ON e.id = s.\"sessionExerciseId\" WHERE e.\"profileId\" = $worker_profile_id AND s.id = $worker_set_id)")"
[[ "$persisted_sources" == "1|1|1" ]] || fail "the synthetic HealthSync or Training source write was not durably preserved"
printf 'completed\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
  "$worker_profile_id" "$health_requested" "$training_requested" "$worker_sha" "$worker_health" \
  "$health_completed" "$health_token_null" "$health_until_null" \
  "$training_completed" "$training_token_null" "$training_until_null" "$persisted_sources" >> "$worker_handoff_log"
echo "REHEARSAL_PHASE=worker-handoff candidate_sha=$worker_sha health_generation=$health_requested training_generation=$training_requested completed=true"

docker image tag "bodycast-app-candidate:latest" "bodycast-app:$DEPLOY_SHA"
start_ms="$(date +%s%3N)"
run_attempt reverse 6 || fail "reverse green-to-blue deployment failed; see reverse.log"
end_ms="$(date +%s%3N)"
assert_serving_slot bodycast-app-prod bodycast-app-prod
assert_auth_session green-to-blue present
echo "REHEARSAL_PHASE=green-to-blue slot=bodycast-app-prod sha=$DEPLOY_SHA start_ms=$start_ms end_ms=$end_ms"
printf 'green-to-blue\t%s\t%s\n' "$start_ms" "$end_ms" >> "$phase_log"
}
