request_phase_token() {
  local phase="$1" index="$2" token=""
  printf 'REHEARSAL_REQUEST_OIDC_TOKEN=%s\n' "$phase"
  IFS= read -r -t 60 token || fail "the protected rehearsal OIDC token for $phase was not received"
  [[ "$token" =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]] \
    || fail "the rehearsal OIDC token for $phase is malformed"
  rehearsal_token_file="$BODYCAST_REHEARSAL_RUNTIME_DIRECTORY/bodycast-migration-free-oidc.${RUN_ID}.${RUN_ATTEMPT}.${index}"
  [[ ! -e "$rehearsal_token_file" && ! -L "$rehearsal_token_file" ]] || fail "a rehearsal OIDC token file already exists"
  umask 077
  printf '%s' "$token" > "$rehearsal_token_file"
  chmod 600 "$rehearsal_token_file"
  token_files+=("$rehearsal_token_file")
  unset token
}

assert_auth_session() {
  local phase="$1" expected="$2" jar="${3:-$auth_cookie_jar}" status
  status="$(curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
    --write-out '%{http_code}' --cookie "$jar" --cookie-jar "$jar" \
    --header "Origin: https://localhost:$https_port" "https://localhost:$https_port/api/auth/get-session")"
  [[ "$status" == 200 ]] || fail "Auth session probe for $phase failed with HTTP $status"
  BODYCAST_EXPECTED_SESSION_USER_ID="$auth_user_id" BODYCAST_EXPECTED_SESSION_STATE="$expected" \
    node --input-type=module - "$auth_response" <<'NODE'
import { readFileSync } from "node:fs";
const result = JSON.parse(readFileSync(process.argv[2], "utf8"));
const expected = process.env.BODYCAST_EXPECTED_SESSION_STATE;
const userId = process.env.BODYCAST_EXPECTED_SESSION_USER_ID;
if (expected === "present" && result?.user?.id !== userId) {
  throw new Error("The same synthetic authenticated user session was not retained.");
}
if (expected === "absent" && result !== null) throw new Error("The signed-out session remained active.");
NODE
  if [[ "$expected" == "present" ]]; then
    printf '%s\t200\tuser-match\n' "$phase" >> "$auth_log"
  else
    printf '%s\t200\tnull-session\n' "$phase" >> "$auth_log"
  fi
}

setup_rehearsal_auth() {
assert_auth_session baseline present
auth_password="Phase1-${RUN_ID}-${RUN_ATTEMPT}-$(openssl rand -hex 16)"
printf -v auth_password_setup_body '{"password":"%s"}' "$auth_password"
auth_password_setup_status="$(printf '%s' "$auth_password_setup_body" | curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" --cookie-jar "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data-binary @- "https://localhost:$https_port/api/registration/password-setup")"
unset auth_password_setup_body
[[ "$auth_password_setup_status" == 200 ]] || fail "synthetic Auth password setup failed with HTTP $auth_password_setup_status"
node --input-type=module - "$auth_response" <<'NODE'
import { readFileSync } from "node:fs";
if (JSON.parse(readFileSync(process.argv[2], "utf8"))?.completed !== true) {
  throw new Error("The synthetic Auth password-setup flow was not completed.");
}
NODE
printf 'password-setup\t200\tcompleted\n' >> "$auth_log"
printf -v auth_login_body '{"email":"%s","password":"%s"}' "$auth_email" "$auth_password"
auth_login_status="$(printf '%s' "$auth_login_body" | curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" --cookie-jar "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data-binary @- "https://localhost:$https_port/api/account/login")"
unset auth_login_body auth_password
[[ "$auth_login_status" == 200 ]] || fail "synthetic Auth login failed with HTTP $auth_login_status"
assert_auth_session login present
}

start_rehearsal_observers() {
probe_log="$REHEARSAL_ROOT/continuous-probes.jsonl"
writer_log="$REHEARSAL_ROOT/concurrent-writes.jsonl"
phase_log="$REHEARSAL_ROOT/deployment-windows.tsv"
writer_failed="$REHEARSAL_ROOT/run/writer-failed"
writer_stop="$REHEARSAL_ROOT/run/stop-writer"
probe_stop="$REHEARSAL_ROOT/run/stop-probes"
probe_loop() {
  while [[ ! -e "$probe_stop" ]]; do
    local observed_at response status duration
    observed_at="$(date -u +%s%3N)"
    response="$(curl --silent --show-error --max-time 3 --output /dev/null \
      --write-out '%{http_code} %{time_total}' "https://localhost:$https_port/login" 2>/dev/null || true)"
    read -r status duration <<< "$response"
    printf '{"observed_at_epoch_ms":%s,"status":"%s","duration_seconds":%s}\n' \
      "$observed_at" "${status:-000}" "${duration:-0}" >> "$probe_log"
    sleep 1
  done
}
write_loop() {
  while [[ ! -e "$writer_stop" ]]; do
    if ! docker compose -f docker-compose.prod.yml exec -T db sh -lc \
      'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
        -c "INSERT INTO \"HealthCheck\" DEFAULT VALUES"' >/dev/null 2>&1; then
      touch "$writer_failed"
      return 1
    fi
    printf '{"committed_at_epoch_ms":%s}\n' "$(date +%s%3N)" >> "$writer_log"
    sleep 0.2
  done
}
telemetry_failed="$REHEARSAL_ROOT/run/telemetry-failed"
telemetry_stop="$REHEARSAL_ROOT/run/stop-telemetry"
telemetry_log="$REHEARSAL_ROOT/runtime-telemetry.jsonl"
telemetry_loop() {
  while [[ ! -e "$telemetry_stop" ]]; do
    local observed_at cpu_count memory_kib disk_kib loadavg disk_io host_oom_kills systemd_services
    local database_stats container_stats container_states current_running
    local all_container_rows remaining_ids container_id container_name oneoff container_running container_status container_state container_stat
    observed_at="$(date -u +%s%3N)"
    cpu_count="$(nproc)" || { printf '%s\n' "host CPU count unavailable" > "$telemetry_failed"; return 1; }
    memory_kib="$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)"
    disk_kib="$(df -Pk "$HOME_REAL" | awk 'NR == 2 { print $4 }')"
    loadavg="$(awk '{ print $1 "|" $2 "|" $3 }' /proc/loadavg)" || { printf '%s\n' "host load average unavailable" > "$telemetry_failed"; return 1; }
    disk_io="$(awk '$3 !~ /^(loop|ram|fd|sr)/ { print $3 ":" $6 ":" $10 }' /proc/diskstats)" || { printf '%s\n' "host disk I/O counters unavailable" > "$telemetry_failed"; return 1; }
    host_oom_kills="$(awk '$1 == "oom_kill" { print $2; found=1 } END { if (!found) exit 1 }' /proc/vmstat)" \
      || { printf '%s\n' "host OOM counter unavailable" > "$telemetry_failed"; return 1; }
    systemd_services="$(systemctl --system list-units --type=service --all --no-legend --plain --no-pager 2>/dev/null \
      | awk 'NF >= 4 { print $1 "|" $3 "|" $4 }')" \
      || { printf '%s\n' "systemd service health unavailable" > "$telemetry_failed"; return 1; }
    database_stats="$(docker compose -f docker-compose.prod.yml exec -T db sh -lc \
      'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
        "SELECT pg_database_size(current_database()) || chr(124) || (SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()) || chr(124) || current_setting(\$\$max_connections\$\$) || chr(124) || (SELECT count(*) FROM \"HealthCheck\")"' \
      2>/dev/null)" || { printf '%s\n' "database telemetry query failed" > "$telemetry_failed"; return 1; }
    all_container_rows="$(docker ps --all --no-trunc --format '{{.ID}}|{{.Names}}|{{.Label "com.docker.compose.oneoff"}}|{{.State}}|{{.Status}}' 2>/dev/null)" \
      || { printf '%s\n' "Docker container listing failed" > "$telemetry_failed"; return 1; }
    container_stats=""
    container_states=""
    while IFS='|' read -r container_id container_name oneoff container_running container_status; do
      [[ -n "$container_id" ]] || continue
      if [[ "${oneoff,,}" == true ]]; then continue; fi
      container_states+="$container_id|$container_name|$container_running|$container_status"$'\n'
      if [[ "$container_running" == running ]]; then
        if ! container_stat="$(docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}|{{.NetIO}}|{{.BlockIO}}' "$container_id" 2>/dev/null)"; then
          remaining_ids="$(docker ps --all --quiet --no-trunc 2>/dev/null)" || { printf '%s\n' "Docker container recheck failed after stats" > "$telemetry_failed"; return 1; }
          if ! grep -Fxq -- "$container_id" <<< "$remaining_ids"; then continue; fi
          current_running="$(docker inspect --format '{{.State.Running}}' "$container_id" 2>/dev/null)" \
            || { printf 'Docker state recheck failed for service container %.12s (%s)\n' "$container_id" "$container_name" > "$telemetry_failed"; return 1; }
          case "$current_running" in
            false) continue ;;
            true)
              printf 'Docker stats failed for service container %.12s (%s) that remains running\n' "$container_id" "$container_name" > "$telemetry_failed"
              return 1
              ;;
            *)
              printf 'Docker state recheck returned an unknown state for service container %.12s (%s)\n' "$container_id" "$container_name" > "$telemetry_failed"
              return 1
              ;;
          esac
        fi
        container_stats+="$container_stat"$'\n'
      fi
    done <<< "$all_container_rows"
    python3 -c 'import json,sys; print(json.dumps({"observed_at_epoch_ms":int(sys.argv[1]),"host_cpu_count":int(sys.argv[2]),"host_mem_available_kib":int(sys.argv[3]),"host_home_disk_available_kib":int(sys.argv[4]),"host_loadavg":sys.argv[5].split("|"),"host_disk_io":sys.argv[6].splitlines(),"host_oom_kills":int(sys.argv[7]),"systemd_services":sys.argv[8].splitlines(),"database_stats":sys.argv[9],"containers":sys.argv[10].splitlines(),"container_states":sys.argv[11].splitlines()}))' \
      "$observed_at" "$cpu_count" "$memory_kib" "$disk_kib" "$loadavg" "$disk_io" "$host_oom_kills" "$systemd_services" "$database_stats" "$container_stats" "$container_states" >> "$telemetry_log" \
      || { printf '%s\n' "runtime telemetry JSON serialization failed" > "$telemetry_failed"; return 1; }
    sleep 2
  done
}
probe_loop & probe_pid=$!
write_loop & writer_pid=$!
telemetry_loop & telemetry_pid=$!
sleep 1
[[ ! -e "$writer_failed" ]] || fail "the synthetic concurrent writer failed to start"
}

run_attempt() {
  local phase="$1" token_index="$2" log_path="$REHEARSAL_ROOT/$1.log"
  local status=0 cleanup_status=0
  local receipt_file="$BODYCAST_REHEARSAL_RUNTIME_DIRECTORY/bodycast-migration-free-receipt.${RUN_ID}.${RUN_ATTEMPT}"
  local deploy_pgid_file="$REHEARSAL_ROOT/run/deploy-pgid"
  local deploy_start_file="$REHEARSAL_ROOT/run/deploy-start"
  local deploy_pgid="" launch_ready=false attempt
  rm -f -- "$deploy_pgid_file"
  rm -f -- "$deploy_start_file"
  request_phase_token "$phase" "$token_index"
  if [[ -n "${BODYCAST_REHEARSAL_CUTOVER_DIAGNOSTIC:-}" ]]; then
    local docker_shim_matches=0
    [[ "$(command -v docker || true)" == "${BODYCAST_REHEARSAL_DOCKER_SHIM:-}" ]] && docker_shim_matches=1
    printf 'deploy-launch\tphase=%s\tdocker_shim_matches=%s\tinjection_enabled=%s\n' \
      "$phase" "$docker_shim_matches" "${BODYCAST_REHEARSAL_INJECT_CUTOVER_FAILURE:-0}" \
      >> "$BODYCAST_REHEARSAL_CUTOVER_DIAGNOSTIC"
  fi
  printf 'starting\n' > "$deploy_pgid_file"
  BODYCAST_CI_IMAGE_TAR="$CANDIDATE_TAR" BODYCAST_CI_IMAGE_PRELOADED=1 \
    BODYCAST_MIGRATION_FREE_CANDIDATE=1 BODYCAST_NON_SERVING_DEPLOY=1 \
    BODYCAST_RELEASE_WORKFLOW_RUN_ID="$RUN_ID" BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT="$RUN_ATTEMPT" \
    BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE="$rehearsal_token_file" \
    DEPLOY_SHA="$DEPLOY_SHA" REHEARSAL_DEPLOY_PGID_FILE="$deploy_pgid_file" \
    REHEARSAL_DEPLOY_START_FILE="$deploy_start_file" \
    setsid --wait bash -c '
      printf "%s\n" "$$" > "$REHEARSAL_DEPLOY_PGID_FILE"
      for attempt in {1..100}; do
        [[ -e "$REHEARSAL_DEPLOY_START_FILE" ]] && exec bash scripts/deploy.sh
        sleep 0.05
      done
      exit 1
    ' > "$log_path" 2>&1 &
  local deploy_wait_pid=$!
  for attempt in {1..100}; do
    [[ -e "$telemetry_failed" ]] && break
    if IFS= read -r deploy_pgid < "$deploy_pgid_file" 2>/dev/null \
      && [[ "$deploy_pgid" =~ ^[0-9]+$ ]]; then
      launch_ready=true
      break
    fi
    kill -0 "$deploy_wait_pid" >/dev/null 2>&1 || break
    sleep 0.05
  done
  if [[ "$launch_ready" == true && ! -e "$telemetry_failed" ]]; then
    printf 'start\n' > "$deploy_start_file"
  else
    stop_rehearsal_deploy_group || cleanup_status=1
  fi
  if wait "$deploy_wait_pid"; then
    status=0
  else
    status=$?
  fi
  rm -f -- "$deploy_pgid_file" "$deploy_start_file" || cleanup_status=1
  rm -f -- "$receipt_file" || cleanup_status=1
  [[ ! -e "$receipt_file" && ! -L "$receipt_file" ]] || cleanup_status=1
  rm -f -- "$rehearsal_token_file" || cleanup_status=1
  [[ ! -e "$rehearsal_token_file" && ! -L "$rehearsal_token_file" ]] || cleanup_status=1
  rehearsal_token_file=""
  [[ "$cleanup_status" -eq 0 ]] || return 1
  return "$status"
}
assert_serving_slot() {
  local expected_slot="$1" expected_container="$2" observed_sha
  source scripts/production-route-primitives.sh
  [[ "$(bodycast_current_serving_upstream)" == "$expected_slot" ]] || fail "$2 did not receive rehearsal traffic"
  observed_sha="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' "$expected_container")"
  [[ "$observed_sha" == "$DEPLOY_SHA" ]] || fail "$2 does not run the exact candidate SHA"
  curl --fail --silent --show-error --max-time 15 "https://localhost:$https_port/login" >/dev/null \
    || fail "$2 failed the loaded-route HTTP probe"
}

prepare_worker_handoff_work() {
  local profile_body key_status sync_status init_status catalog_status session_status exercise_status set_status finish_status profile_status
  local api_key catalog_id session_id session_exercise_id set_id completed_at profile_id queue_state
  local health_date="$(date -u -d 'yesterday' +%F)"
  local profile_body_file="$REHEARSAL_ROOT/run/profile.json"
  local key_body_file="$REHEARSAL_ROOT/run/profile-api-key.json"
  local key_response_file="$REHEARSAL_ROOT/run/profile-api-key-response.json"
  local key_curl_config="$REHEARSAL_ROOT/run/profile-api-key-curl.conf"
  local sync_body_file="$REHEARSAL_ROOT/run/health-sync.json"
  local init_body_file="$REHEARSAL_ROOT/run/model-init.json"
  local catalog_body_file="$REHEARSAL_ROOT/run/catalog.json"
  local session_body_file="$REHEARSAL_ROOT/run/training-session.json"
  local exercise_body_file="$REHEARSAL_ROOT/run/session-exercise.json"
  local set_body_file="$REHEARSAL_ROOT/run/training-set.json"
  local key_file="$REHEARSAL_ROOT/run/profile-api-key.txt"

  # The old owner is already stopped or demoted to web-only at this point.
  # Create real synthetic queue work through the existing APIs before the
  # candidate sidecar starts, so only the new owner can claim it.
  printf '{"locale":"en","sex":"male","dateOfBirth":"1990-05-10","heightCm":180}' > "$profile_body_file"
  local profile_status
  profile_status="$(curl --silent --show-error --max-time 30 --output "$auth_response" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
    --request PUT --data-binary "@$profile_body_file" "https://localhost:$https_port/api/v1/profile")"
  [[ "$profile_status" == 200 ]] || fail "synthetic profile setup failed with HTTP $profile_status during worker handoff"

  printf '{"name":"Phase 1 worker handoff"}' > "$key_body_file"
  key_status="$(curl --silent --show-error --max-time 30 --output "$key_response_file" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
    --data-binary "@$key_body_file" "https://localhost:$https_port/api/v1/profile/api-keys")"
  [[ "$key_status" == 201 ]] || fail "synthetic Profile API key creation failed with HTTP $key_status"
  chmod 600 "$key_response_file"
  node --input-type=module - "$key_response_file" "$key_file" <<'NODE'
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
const response = JSON.parse(readFileSync(process.argv[2], "utf8"));
const token = response?.key?.token;
if (typeof token !== "string" || !token.startsWith("bc_live_")) throw new Error("Synthetic Profile API key is missing.");
writeFileSync(process.argv[3], token, { mode: 0o600 });
chmodSync(process.argv[3], 0o600);
NODE
  api_key="$(<"$key_file")"
  printf 'header = "x-api-key: %s"\n' "$api_key" > "$key_curl_config"
  chmod 600 "$key_curl_config"
  node --input-type=module - "$health_date" "$sync_body_file" <<'NODE'
import { writeFileSync } from "node:fs";

const endDate = process.argv[2];
const outputPath = process.argv[3];
const days = Array.from({ length: 31 }, (_, index) => {
  const date = new Date(`${endDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - (30 - index));
  const day = date.toISOString().slice(0, 10);
  return {
    date: day,
    weightKg: 80 + [0, 0.05, -0.04, 0.02][index % 4],
    bodyFatPercent: index >= 24 ? 20 + [0, 0.2, -0.1][index % 3] : null,
    caloriesKcal: 2_450 + [0, 50, -50][index % 3],
    proteinG: 150,
    fatG: 75,
    carbsG: 240 + [0, 10, -10][index % 3],
    steps: 8_000,
    averageWalkingSpeedKmh: 5,
    walkingDistanceKm: 5,
    strengthTrainingMinutes: 30,
  };
});
writeFileSync(outputPath, JSON.stringify({ days, timezone: "UTC" }, null, 2), { mode: 0o600 });
NODE
  sync_status="$(curl --silent --show-error --max-time 30 --output "$auth_response" \
    --config "$key_curl_config" --write-out '%{http_code}' \
    --header 'content-type: application/json' --data-binary "@$sync_body_file" \
    "https://localhost:$https_port/api/v1/health/sync")"
  unset api_key
  [[ "$sync_status" == 200 ]] || fail "synthetic HealthSync write failed with HTTP $sync_status during worker handoff"

  printf '{"action":"initialize"}' > "$init_body_file"
  init_status="$(curl --silent --show-error --max-time 120 --output "$auth_response" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
    --data-binary "@$init_body_file" "https://localhost:$https_port/api/forecast/action")"
  [[ "$init_status" == 200 ]] || fail "synthetic model bootstrap failed with HTTP $init_status before worker handoff"

  catalog_status="$(curl --silent --show-error --max-time 30 --output "$catalog_body_file" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    "https://localhost:$https_port/api/v1/training/exercises")"
  [[ "$catalog_status" == 200 ]] || fail "synthetic Training catalog request failed with HTTP $catalog_status"
  catalog_id="$(node --input-type=module - "$catalog_body_file" <<'NODE'
import { readFileSync } from "node:fs";
const body = JSON.parse(readFileSync(process.argv[2], "utf8"));
const exercise = body?.exercises?.find((row) => Number.isSafeInteger(row?.id));
if (!exercise) throw new Error("The fresh-install exercise catalog has no usable synthetic exercise.");
process.stdout.write(String(exercise.id));
NODE
)"
  session_status="$(curl --silent --show-error --max-time 30 --output "$session_body_file" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
    --data '{"timeZone":"UTC"}' "https://localhost:$https_port/api/v1/training/sessions/start-dynamic")"
  [[ "$session_status" == 201 ]] || fail "synthetic Training session start failed with HTTP $session_status"
  session_id="$(node --input-type=module - "$session_body_file" <<'NODE'
import { readFileSync } from "node:fs";
const body = JSON.parse(readFileSync(process.argv[2], "utf8"));
const id = body?.session?.id;
if (!Number.isSafeInteger(id) || id < 1) throw new Error("Synthetic Training session ID is missing.");
process.stdout.write(String(id));
NODE
)"
  printf '{"catalogId":%s,"plannedSets":0,"resistanceType":"EXTERNAL_WEIGHT"}' "$catalog_id" > "$exercise_body_file"
  exercise_status="$(curl --silent --show-error --max-time 30 --output "$session_body_file" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
    --data-binary "@$exercise_body_file" \
    "https://localhost:$https_port/api/v1/training/sessions/$session_id/exercises")"
  [[ "$exercise_status" == 201 ]] || fail "synthetic Training exercise creation failed with HTTP $exercise_status"
  session_exercise_id="$(node --input-type=module - "$session_body_file" <<'NODE'
import { readFileSync } from "node:fs";
const body = JSON.parse(readFileSync(process.argv[2], "utf8"));
const id = body?.session?.exercises?.[0]?.id;
if (!Number.isSafeInteger(id) || id < 1) throw new Error("Synthetic Training session exercise ID is missing.");
process.stdout.write(String(id));
NODE
)"
  completed_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '{"reps":5,"weightKg":10,"setNumber":1,"completedAt":"%s"}' "$completed_at" > "$set_body_file"
  set_status="$(curl --silent --show-error --max-time 30 --output "$session_body_file" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
    --header "Idempotency-Key: $(node -e 'process.stdout.write(require("node:crypto").randomUUID())')" \
    --data-binary "@$set_body_file" \
    "https://localhost:$https_port/api/v1/training/sessions/$session_id/exercises/$session_exercise_id/sets")"
  [[ "$set_status" == 201 ]] || fail "synthetic Training set creation failed with HTTP $set_status"
  set_id="$(node --input-type=module - "$session_body_file" <<'NODE'
import { readFileSync } from "node:fs";
const body = JSON.parse(readFileSync(process.argv[2], "utf8"));
const id = body?.set?.id;
if (!Number.isSafeInteger(id) || id < 1) throw new Error("Synthetic Training set ID is missing.");
process.stdout.write(String(id));
NODE
)"
  finish_status="$(curl --silent --show-error --max-time 60 --output "$session_body_file" \
    --write-out '%{http_code}' --cookie "$auth_cookie_jar" \
    --header "Origin: https://localhost:$https_port" --data '{}' \
    "https://localhost:$https_port/api/v1/training/sessions/$session_id/finish")"
  [[ "$finish_status" == 200 ]] || fail "synthetic Training session finish failed with HTTP $finish_status"

  profile_id="$(docker exec -i bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' \
    sh "SELECT id FROM \"Profile\" WHERE \"userId\" = '$auth_user_id'")"
  [[ "$profile_id" =~ ^[1-9][0-9]*$ ]] || fail "synthetic profile ID could not be resolved before worker handoff"
  docker exec -i bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<SQL
UPDATE "HealthSyncRefreshJob"
SET "nextAttemptAt" = clock_timestamp()
WHERE "profileId" = $profile_id AND "requestedGeneration" > "completedGeneration";
UPDATE "TrainingRefreshJob"
SET "dueAt" = clock_timestamp(), "nextAttemptAt" = clock_timestamp()
WHERE "profileId" = $profile_id AND "requestedGeneration" > "completedGeneration";
SQL
  queue_state="$(docker exec -i bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF "|" -c "$1"' \
    sh "SELECT h.\"requestedGeneration\", h.\"completedGeneration\", h.\"leaseToken\" IS NULL, h.\"leaseUntil\" IS NULL, t.\"requestedGeneration\", t.\"completedGeneration\", t.\"leaseToken\" IS NULL, t.\"leaseUntil\" IS NULL FROM \"HealthSyncRefreshJob\" h JOIN \"TrainingRefreshJob\" t USING (\"profileId\") WHERE h.\"profileId\" = $profile_id")"
  [[ "$queue_state" =~ ^[1-9][0-9]*\|0\|t\|t\|[1-9][0-9]*\|0\|t\|t$ ]] \
    || fail "synthetic HealthSync and Training jobs were not both pending before candidate worker start"
  printf 'prepared\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$profile_id" "$health_date" "$session_id" "$set_id" "$queue_state" "$DEPLOY_SHA" > "$worker_handoff_log"
  echo "Prepared isolated HealthSync and Training queue work while the previous worker was stopped."
}
