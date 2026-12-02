readonly REHEARSAL_DISK_BUDGET_KIB=5242880
readonly REHEARSAL_DISK_RESERVE_KIB=10485760
readonly REHEARSAL_DISK_MIN_START_KIB=$((REHEARSAL_DISK_BUDGET_KIB + REHEARSAL_DISK_RESERVE_KIB))
readonly REHEARSAL_IMAGE_CACHE_PEAK_KIB=921600

rehearsal_disk_budget_allows() {
  local start_kib="$1" current_kib="$2"
  [[ "$start_kib" =~ ^[0-9]+$ && "$current_kib" =~ ^[0-9]+$ ]] || return 1
  (( current_kib <= start_kib + REHEARSAL_DISK_BUDGET_KIB ))
}

stop_rehearsal_deploy_group() {
  local deploy_pgid attempt
  local deploy_pgid_file="$REHEARSAL_ROOT/run/deploy-pgid"
  if [[ -f "$deploy_pgid_file" ]]; then
    for attempt in {1..50}; do
      IFS= read -r deploy_pgid < "$deploy_pgid_file" || return 1
      [[ "$deploy_pgid" != starting ]] && break
      sleep 0.1
    done
    if [[ ! "$deploy_pgid" =~ ^[0-9]+$ ]]; then
      [[ "$deploy_pgid" == starting && ! -e "$REHEARSAL_ROOT/run/deploy-start" ]] || return 1
      rm -f -- "$deploy_pgid_file"
      return 0
    fi
    kill -TERM -- "-$deploy_pgid" >/dev/null 2>&1 || true
    for attempt in {1..50}; do
      if ! kill -0 -- "-$deploy_pgid" >/dev/null 2>&1; then
        rm -f -- "$deploy_pgid_file"
        return 0
      fi
      sleep 0.1
    done
    kill -KILL -- "-$deploy_pgid" >/dev/null 2>&1 || true
    for attempt in {1..50}; do
      kill -0 -- "-$deploy_pgid" >/dev/null 2>&1 || break
      sleep 0.1
    done
    kill -0 -- "-$deploy_pgid" >/dev/null 2>&1 && return 1
    rm -f -- "$deploy_pgid_file"
  fi
  return 0
}

rehearsal_child_pids() {
  local parent="$1" protected_pid="${2:-}" scanner_pid="${3:-}" children child pgrep_status
  if children="$(pgrep -P "$parent" 2>/dev/null)"; then
    [[ -n "$children" ]] || return 1
    while IFS= read -r child; do
      [[ "$child" =~ ^[0-9]+$ ]] || return 1
      [[ "$child" == "$protected_pid" || "$child" == "$scanner_pid" ]] || printf '%s\n' "$child"
    done <<< "$children"
  else
    pgrep_status=$?
    [[ "$pgrep_status" -eq 1 ]] && return 0
    return 1
  fi
}

rehearsal_process_is_active() {
  local process_info process_status parent process_state
  if process_info="$(ps -o ppid=,stat= -p "$1" 2>/dev/null)"; then
    [[ -n "$process_info" ]] || { [[ -e "/proc/$1" ]] && return 2 || return 1; }
    read -r parent process_state <<< "$process_info"
    [[ -z "${2:-}" || "$parent" == "$2" ]] || return 2
    [[ "$process_state" != Z* ]]
  else
    process_status=$?
    [[ -e "/proc/$1" ]] && return 2
    return 1
  fi
}

rehearsal_stop_process() {
  local process_pid="$1" parent_pid="$2" protected_pid="$3" scanner_pid="$4"
  local children child attempt process_status
  if rehearsal_process_is_active "$process_pid" "$parent_pid"; then
    :
  else
    process_status=$?
    [[ "$process_status" -eq 1 ]] && return 0
    return 1
  fi
  for attempt in {1..50}; do
    children="$(rehearsal_child_pids "$process_pid" "$protected_pid" "$scanner_pid")" || return 1
    [[ -n "$children" ]] || break
    while IFS= read -r child; do
      [[ "$child" =~ ^[0-9]+$ ]] || return 1
      [[ "$child" == "$protected_pid" || "$child" == "$scanner_pid" ]] && return 1
      rehearsal_stop_process "$child" "$process_pid" "$protected_pid" "$scanner_pid" || return 1
    done <<< "$children"
  done
  children="$(rehearsal_child_pids "$process_pid" "$protected_pid" "$scanner_pid")" || return 1
  [[ -z "$children" ]] || return 1
  if rehearsal_process_is_active "$process_pid" "$parent_pid"; then
    kill -TERM "$process_pid" >/dev/null 2>&1 || true
  else
    process_status=$?
    [[ "$process_status" -eq 1 ]] && return 0
    return 1
  fi
  for attempt in {1..50}; do
    children="$(rehearsal_child_pids "$process_pid" "$protected_pid" "$scanner_pid")" || return 1
    if [[ -n "$children" ]]; then
      while IFS= read -r child; do
        [[ "$child" =~ ^[0-9]+$ ]] || return 1
        [[ "$child" == "$protected_pid" || "$child" == "$scanner_pid" ]] && return 1
        rehearsal_stop_process "$child" "$process_pid" "$protected_pid" "$scanner_pid" || return 1
      done <<< "$children"
    fi
    if rehearsal_process_is_active "$process_pid" "$parent_pid"; then
      sleep 0.1
    else
      process_status=$?
      [[ "$process_status" -eq 1 ]] && return 0
      return 1
    fi
  done
  children="$(rehearsal_child_pids "$process_pid" "$protected_pid" "$scanner_pid")" || return 1
  [[ -z "$children" ]] || return 1
  kill -KILL "$process_pid" >/dev/null 2>&1 || true
  for attempt in {1..50}; do
    children="$(rehearsal_child_pids "$process_pid" "$protected_pid" "$scanner_pid")" || return 1
    [[ -z "$children" ]] || return 1
    if rehearsal_process_is_active "$process_pid" "$parent_pid"; then
      sleep 0.1
    else
      process_status=$?
      [[ "$process_status" -eq 1 ]] && return 0
      return 1
    fi
  done
  return 1
}

stop_rehearsal_descendants() (
  local root_pid="$1" protected_pid="${2:-}" scanner_pid="$BASHPID"
  local children child attempt
  for attempt in {1..50}; do
    children="$(rehearsal_child_pids "$root_pid" "$protected_pid" "$scanner_pid")" || return 1
    [[ -n "$children" ]] || return 0
    while IFS= read -r child; do
      [[ "$child" =~ ^[0-9]+$ ]] || return 1
      [[ "$child" == "$protected_pid" || "$child" == "$scanner_pid" ]] && continue
      rehearsal_stop_process "$child" "$root_pid" "$protected_pid" "$scanner_pid" || return 1
    done <<< "$children"
  done
  children="$(rehearsal_child_pids "$root_pid" "$protected_pid" "$scanner_pid")" || return 1
  [[ -z "$children" ]]
)

stop_rehearsal_writers() {
  local running_containers container_id writers_stopped=true monitor_pid="$BASHPID" entrypoint_stop_sent=false entrypoint_stopped=false process_state
  if kill -STOP "$REHEARSAL_ENTRYPOINT_PID" >/dev/null 2>&1; then
    entrypoint_stop_sent=true
    for _ in {1..50}; do
      process_state="$(ps -o stat= -p "$REHEARSAL_ENTRYPOINT_PID" 2>/dev/null | tr -d '[:space:]')"
      if [[ "$process_state" == *T* ]]; then
        entrypoint_stopped=true
        break
      fi
      sleep 0.1
    done
  fi
  if [[ "$entrypoint_stopped" == true ]]; then
    stop_rehearsal_deploy_group || writers_stopped=false
    stop_rehearsal_descendants "$REHEARSAL_ENTRYPOINT_PID" "$monitor_pid" || writers_stopped=false
  else
    writers_stopped=false
  fi
  [[ "$writers_stopped" == true ]] || : > "$REHEARSAL_ROOT/run/writer-stop-incomplete"
  if [[ "$entrypoint_stop_sent" == true ]]; then
    kill -TERM "$REHEARSAL_ENTRYPOINT_PID" >/dev/null 2>&1 || true
    kill -CONT "$REHEARSAL_ENTRYPOINT_PID" >/dev/null 2>&1 || true
  else
    kill -TERM "$REHEARSAL_ENTRYPOINT_PID" >/dev/null 2>&1 || true
  fi
  [[ "$writers_stopped" == true ]] || return 1
  running_containers="$(docker ps --quiet 2>/dev/null || true)"
  if [[ -n "$running_containers" ]]; then
    while IFS= read -r container_id; do
      [[ "$container_id" =~ ^[a-f0-9]+$ ]] && docker kill "$container_id" >/dev/null 2>&1 || true
    done <<< "$running_containers"
  fi
}

capture_rehearsal_disk_budget() {
  local disk_available_kib docker_usage_kib
  disk_available_kib="$(df -Pk "$HOME_REAL" | awk 'NR == 2 { print $4 }')"
  [[ "$disk_available_kib" =~ ^[0-9]+$ ]] \
    && (( disk_available_kib >= REHEARSAL_DISK_MIN_START_KIB )) \
    || fail "isolated rehearsal needs a 5 GiB disk budget plus 10 GiB reserve after stale-resource cleanup"
  docker_usage_kib="$(du -sk "$REHEARSAL_DOCKER_ROOT" | awk 'NR == 1 { print $1 }')"
  [[ "$docker_usage_kib" =~ ^[0-9]+$ ]] || fail "isolated Docker disk usage could not be measured"
  REHEARSAL_DOCKER_USAGE_START_KIB="$docker_usage_kib"
}

start_rehearsal_disk_budget_monitor() {
  disk_budget_stop="$REHEARSAL_ROOT/run/stop-disk-budget"
  telemetry_failed="$REHEARSAL_ROOT/run/telemetry-failed"
  disk_budget_loop() {
    while [[ ! -e "$disk_budget_stop" ]]; do
      local disk_usage_kib disk_available_kib
      disk_usage_kib="$(du -sk "$REHEARSAL_DOCKER_ROOT" | awk 'NR == 1 { print $1 }')" || disk_usage_kib=""
      disk_available_kib="$(df -Pk "$HOME_REAL" | awk 'NR == 2 { print $4 }')" || disk_available_kib=""
      if [[ ! "$disk_available_kib" =~ ^[0-9]+$ ]] \
        || ! rehearsal_disk_budget_allows "$REHEARSAL_DOCKER_USAGE_START_KIB" "$disk_usage_kib" \
        || (( disk_available_kib < REHEARSAL_DISK_RESERVE_KIB )); then
        printf 'DISK_BUDGET_FAILED baseline_docker_kib=%s current_docker_kib=%s current_free_kib=%s budget_kib=%s reserve_kib=%s\n' \
          "$REHEARSAL_DOCKER_USAGE_START_KIB" "$disk_usage_kib" "$disk_available_kib" \
          "$REHEARSAL_DISK_BUDGET_KIB" "$REHEARSAL_DISK_RESERVE_KIB" > "$telemetry_failed"
        stop_rehearsal_writers
        return 1
      fi
      sleep 2
    done
  }
  disk_budget_loop & disk_budget_pid=$!
}

verify_rehearsal_host() {
HOME_REAL="$(realpath -e "$HOME")"
command -v setsid >/dev/null 2>&1 || fail "the isolated rehearsal host requires the standard setsid utility"
command -v pgrep >/dev/null 2>&1 && command -v ps >/dev/null 2>&1 \
  || fail "the isolated rehearsal host requires standard procps process inspection"
[[ "$PWD" == "$HOME_REAL/"* && "$(realpath -e "$PWD")" == "$PWD" ]] || fail "checkout is outside the dedicated rehearsal home or is noncanonical"
[[ "$(id -un)" == "bodycast-rehearsal" && "$(id -u)" != "0" ]] || fail "the isolated rehearsal must run as the unprivileged bodycast-rehearsal account"
[[ ! -L "$HOME_REAL/.cache" && ! -L "$HOME_REAL/.cache/bodycast-rehearsal" ]] || fail "rehearsal cache parent is a symlink"
[[ "${XDG_RUNTIME_DIR:-}" == /run/user/* && -d "$XDG_RUNTIME_DIR" && ! -L "$XDG_RUNTIME_DIR" \
  && "$(stat -c '%u' "$XDG_RUNTIME_DIR")" == "$(id -u)" ]] || fail "rootless Docker runtime directory is unavailable"
id -nG | tr ' ' '\n' | grep -qx docker && fail "rehearsal account must not access the host Docker group"
unset DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"
[[ -S "$XDG_RUNTIME_DIR/docker.sock" && "$(stat -c '%u' "$XDG_RUNTIME_DIR/docker.sock")" == "$(id -u)" ]] \
  || fail "the selected Docker socket is not owned by the rehearsal user"
docker_security_options="$(docker info --format '{{json .SecurityOptions}}')" || fail "rootless Docker is unavailable"
python3 - "$docker_security_options" <<'PY'
import json
import sys

try:
    options = json.loads(sys.argv[1])
except (IndexError, json.JSONDecodeError):
    raise SystemExit("Isolated rehearsal Docker security options are malformed.")
if not isinstance(options, list) or "name=rootless" not in options:
    raise SystemExit("The selected Docker daemon is not rootless.")
PY
docker_root="$(docker info --format '{{.DockerRootDir}}')" || fail "rootless Docker data root is unavailable"
[[ "$docker_root" == "$HOME_REAL/"* && -d "$docker_root" && ! -L "$docker_root" \
  && "$(realpath -e "$docker_root")" == "$docker_root" ]] \
  || fail "Docker data root is outside the dedicated rehearsal home"
[[ "$(stat -c '%d' "$HOME_REAL")" == "$(stat -c '%d' "$docker_root")" ]] \
  || fail "Docker data root is not on the disk budget filesystem"
REHEARSAL_DOCKER_ROOT="$docker_root"
memory_available_kib="$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)"
disk_available_kib="$(df -Pk "$HOME_REAL" | awk 'NR == 2 { print $4 }')"
cpu_count="$(nproc)"
[[ "$memory_available_kib" =~ ^[0-9]+$ && "$disk_available_kib" =~ ^[0-9]+$ \
  && "$cpu_count" =~ ^[0-9]+$ ]] || fail "host resource availability could not be measured"
(( memory_available_kib >= 4194304 && disk_available_kib >= REHEARSAL_DISK_RESERVE_KIB && cpu_count >= 2 )) \
  || fail "isolated rehearsal requires 4 GiB available memory, a 10 GiB disk reserve, and 2 CPUs before stale-resource cleanup"
printf 'REHEARSAL_HOST_RESOURCES=memory_mib:%s disk_mib:%s cpu:%s\n' \
  "$((memory_available_kib / 1024))" "$((disk_available_kib / 1024))" "$cpu_count"
REHEARSAL_ROOT="$HOME_REAL/.cache/bodycast-rehearsal/${RUN_ID}-${RUN_ATTEMPT}-${DEPLOY_SHA:0:12}"
[[ ! -e "$REHEARSAL_ROOT" && ! -L "$REHEARSAL_ROOT" ]] || fail "this workflow attempt already has rehearsal state"
EVIDENCE_ARCHIVE="$HOME_REAL/.cache/bodycast-rehearsal/evidence-${RUN_ID}-${RUN_ATTEMPT}-${DEPLOY_SHA}.tar.gz"
[[ ! -e "$EVIDENCE_ARCHIVE" && ! -L "$EVIDENCE_ARCHIVE" ]] || fail "this workflow attempt already has an evidence archive"
unset auth_cookie_jar auth_response
}

prepare_caddy_config() {
route_header="$REHEARSAL_ROOT/routes/route-header"
source "$PWD/scripts/production-route-primitives.sh"
bodycast_render_route_header "rehearsal-${RUN_ID}-${RUN_ATTEMPT}" > "$route_header" \
  || fail "could not render the isolated Caddy route"
cat "$route_header" > "$CADDY_ROUTES_PATH/bodycast.caddy"
printf '%s\n' '    respond "BodyCast rehearsal is starting." 503' '}' >> "$CADDY_ROUTES_PATH/bodycast.caddy"
cat > "$REHEARSAL_ROOT/Caddyfile" <<'EOF'
{
    admin unix//run/caddy-admin/admin.sock
}
import /etc/caddy/bodycast/bodycast.caddy
EOF
chmod 600 "$REHEARSAL_ROOT/Caddyfile"
}

prepare_runtime_environment() {
docker network create --internal gymbeam-internal >/dev/null
docker network create --opt com.docker.network.bridge.enable_ip_masquerade=false bodycast-rehearsal-publish >/dev/null
docker pull caddy@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f >/dev/null
docker load --input "$BASE_TAR" >/dev/null
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$BASE_SHA")" == "$BASE_SHA" ]] \
  || fail "base image label does not match the immediate parent SHA"
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "candidate image label does not match exact main SHA"
docker image tag "bodycast-app:$BASE_SHA" bodycast-app:latest

docker run --detach --name gymbeam-caddy --restart=no --user 0:0 --network bodycast-rehearsal-publish \
  --publish "127.0.0.1:${https_port}:443" \
  --volume "$CADDY_ROUTES_PATH:/etc/caddy/bodycast:ro" \
  --volume "$REHEARSAL_ROOT/caddy-admin:/run/caddy-admin" \
  --volume "$REHEARSAL_ROOT/caddy-data:/data" \
  --volume "$REHEARSAL_ROOT/caddy-config:/config" \
  --volume "$REHEARSAL_ROOT/Caddyfile:/etc/caddy/Caddyfile:ro" \
  caddy@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f >/dev/null
docker network connect gymbeam-internal gymbeam-caddy

docker compose -f docker-compose.prod.yml --profile tools build migrate
docker compose -f docker-compose.prod.yml up -d --no-deps db
db_ready=false
for attempt in $(seq 1 60); do
  [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-db-prod)" == healthy ]] \
    && { db_ready=true; break; }
  sleep 2
done
[[ "$db_ready" == true ]] || fail "isolated PostgreSQL did not become healthy"

psql_version="$(docker compose -f docker-compose.prod.yml exec -T db psql --version)"
if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == migration ]]; then
  run_populated_migration_rehearsal "$DEPLOY_SHA" "$BASE_SHA" "$RUN_ID" "$RUN_ATTEMPT" "$REHEARSAL_ROOT" "$psql_version"
  # The populated upgrade is a separate disposable scenario. Recreate only this
  # rehearsal Compose project so subsequent cutover scenarios start empty.
  docker compose -f docker-compose.prod.yml --profile worker down --volumes --remove-orphans >/dev/null
  docker compose -f docker-compose.prod.yml up -d --no-deps db
  db_ready=false
  for attempt in $(seq 1 60); do
    [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-db-prod)" == healthy ]] \
      && { db_ready=true; break; }
    sleep 2
  done
  [[ "$db_ready" == true ]] || fail "fresh isolated PostgreSQL did not become healthy after populated migration rehearsal"
fi
docker compose -f docker-compose.prod.yml --profile tools run --rm --no-deps \
  --env "BODYCAST_EMPTY_INSTALL_RUN_ID=$RUN_ID" --env "BODYCAST_EMPTY_INSTALL_RELEASE_SHA=$DEPLOY_SHA" \
  --env "BODYCAST_EMPTY_INSTALL_PSQL_VERSION=$psql_version" \
  --entrypoint node migrate /app/scripts/production-empty-install-bootstrap.mjs --production-empty-install-preflight
docker compose -f docker-compose.prod.yml exec -T db psql --no-psqlrc --set=ON_ERROR_STOP=1 --single-transaction \
  -U bodycast -d bodycast < prisma/empty-install-baseline.sql
docker compose -f docker-compose.prod.yml --profile tools run --rm --no-deps \
  --env "BODYCAST_EMPTY_INSTALL_RUN_ID=$RUN_ID" --env "BODYCAST_EMPTY_INSTALL_RELEASE_SHA=$DEPLOY_SHA" \
  --env "BODYCAST_EMPTY_INSTALL_PSQL_VERSION=$psql_version" \
  --entrypoint node migrate /app/scripts/production-empty-install-bootstrap.mjs --production-empty-install

health_check_rows="$(docker compose -f docker-compose.prod.yml exec -T db sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
    "SELECT count(*) FROM \"HealthCheck\""')"
[[ "$health_check_rows" == 0 ]] || fail "fresh-install HealthCheck table unexpectedly contains rows"

BODYCAST_DEPLOY_SHA="$BASE_SHA" docker compose -f docker-compose.prod.yml up -d --no-deps app
base_ready=false
for attempt in $(seq 1 60); do
  [[ "$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' bodycast-app-prod)" == healthy ]] \
    && { base_ready=true; break; }
  sleep 2
done
[[ "$base_ready" == true ]] || fail "immediate-parent app was not healthy on the isolated schema"

set +e
curl --silent --show-error --insecure --max-time 10 "https://localhost:$https_port/login" >/dev/null
set -e
docker cp gymbeam-caddy:/data/caddy/pki/authorities/local/root.crt "$REHEARSAL_ROOT/root.crt"
chmod 600 "$REHEARSAL_ROOT/root.crt"
export CURL_CA_BUNDLE="$REHEARSAL_ROOT/root.crt"
bodycast_stage_serving_route_config bodycast-app-prod
bodycast_publish_staged_route "$BODYCAST_ROUTE_STAGE_PATH"
docker exec gymbeam-caddy caddy reload --address unix//run/caddy-admin/admin.sock --config /etc/caddy/Caddyfile >/dev/null
curl --fail --silent --show-error --max-time 15 "https://localhost:$https_port/login" >/dev/null
}
