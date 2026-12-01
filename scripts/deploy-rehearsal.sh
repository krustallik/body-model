#!/usr/bin/env bash
# Run the real app deploy/cutover scripts against a dedicated rootless Docker daemon.
set -Eeuo pipefail

fail() { echo "Isolated deployment rehearsal blocked: $1" >&2; exit 1; }
[[ "$#" -eq 6 ]] || fail "expected candidate SHA, workflow run, attempt, base SHA, and two image archives"
DEPLOY_SHA="$1" RUN_ID="$2" RUN_ATTEMPT="$3" BASE_SHA="$4" CANDIDATE_TAR="$5" BASE_TAR="$6"
[[ "$DEPLOY_SHA" =~ ^[a-f0-9]{40}$ && "$BASE_SHA" =~ ^[a-f0-9]{40}$ \
  && "$RUN_ID" =~ ^[1-9][0-9]*$ && "$RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || fail "release identity is malformed"
[[ -f "$CANDIDATE_TAR" && ! -L "$CANDIDATE_TAR" && -s "$CANDIDATE_TAR" \
  && -f "$BASE_TAR" && ! -L "$BASE_TAR" && -s "$BASE_TAR" ]] || fail "exact-SHA CI images are unavailable"
[[ ! -e .env && ! -L .env ]] || fail "checkout already has a runtime .env"
[[ "$(git remote get-url origin)" == "https://github.com/krustallik/body-model.git" \
  || "$(git remote get-url origin)" == "git@github.com:krustallik/body-model.git" ]] || fail "checkout origin is not canonical BodyCast"
[[ -d .git && ! -L .git \
  && "$(git rev-parse --path-format=absolute --absolute-git-dir)" == "$PWD/.git" \
  && "$(git rev-parse --path-format=absolute --git-common-dir)" == "$PWD/.git" ]] || fail "checkout Git metadata is shared or outside the isolated clone"
[[ "$(git rev-parse HEAD)" == "$DEPLOY_SHA" \
  && "$(git rev-parse "$DEPLOY_SHA^")" == "$BASE_SHA" \
  && "$(git rev-parse refs/remotes/origin/main)" == "$DEPLOY_SHA" ]] || fail "checkout is not the exact current-main SHA with the supplied immediate parent"
[[ -z "$(git status --porcelain=v1 --untracked-files=all)" ]] || fail "checkout contains uncommitted or untracked files"
[[ -z "$(git status --porcelain=v1 --untracked-files=all)" ]] || fail "candidate checkout is not clean"

HOME_REAL="$(realpath -e "$HOME")"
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
memory_available_kib="$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)"
disk_available_kib="$(df -Pk "$HOME_REAL" | awk 'NR == 2 { print $4 }')"
cpu_count="$(nproc)"
[[ "$memory_available_kib" =~ ^[0-9]+$ && "$disk_available_kib" =~ ^[0-9]+$ \
  && "$cpu_count" =~ ^[0-9]+$ ]] || fail "host resource availability could not be measured"
(( memory_available_kib >= 4194304 && disk_available_kib >= 10485760 && cpu_count >= 2 )) \
  || fail "isolated rehearsal requires at least 4 GiB available memory, 10 GiB home disk, and 2 CPUs"
printf 'REHEARSAL_HOST_RESOURCES=memory_mib:%s disk_mib:%s cpu:%s\n' \
  "$((memory_available_kib / 1024))" "$((disk_available_kib / 1024))" "$cpu_count"
REHEARSAL_ROOT="$HOME_REAL/.cache/bodycast-rehearsal/${RUN_ID}-${RUN_ATTEMPT}-${DEPLOY_SHA:0:12}"
[[ ! -e "$REHEARSAL_ROOT" && ! -L "$REHEARSAL_ROOT" ]] || fail "this workflow attempt already has rehearsal state"
EVIDENCE_ARCHIVE="$HOME_REAL/.cache/bodycast-rehearsal/evidence-${RUN_ID}-${RUN_ATTEMPT}-${DEPLOY_SHA}.tar.gz"
[[ ! -e "$EVIDENCE_ARCHIVE" && ! -L "$EVIDENCE_ARCHIVE" ]] || fail "this workflow attempt already has an evidence archive"
unset auth_cookie_jar auth_response
cleanup_previous_rehearsal() {
  local name container_output network_output volume_output
  local -a containers=() networks=() stale_networks=() volumes=()
  container_output="$(docker ps --all --format '{{.Names}}')" || fail "could not inspect rehearsal containers"
  network_output="$(docker network ls --format '{{.Name}}')" || fail "could not inspect rehearsal networks"
  volume_output="$(docker volume ls --format '{{.Name}}')" || fail "could not inspect rehearsal volumes"
  [[ -z "$container_output" ]] || mapfile -t containers <<< "$container_output"
  [[ -z "$network_output" ]] || mapfile -t networks <<< "$network_output"
  [[ -z "$volume_output" ]] || mapfile -t volumes <<< "$volume_output"
  for name in "${containers[@]}"; do
    case "$name" in
      bodycast-app-prod|bodycast-db-prod|bodycast-app-worker-prod|bodycast-app-candidate|gymbeam-caddy) ;;
      *) fail "unexpected container in the dedicated rehearsal daemon: $name" ;;
    esac
  done
  for name in "${networks[@]}"; do
    case "$name" in
      bridge|host|none) ;;
      bodycast-backend-prod|gymbeam-internal|bodycast-rehearsal-publish) stale_networks+=("$name") ;;
      *) fail "unexpected network in the dedicated rehearsal daemon: $name" ;;
    esac
  done
  for name in "${volumes[@]}"; do
    [[ "$name" == bodycast-postgres-prod ]] || fail "unexpected volume in the dedicated rehearsal daemon: $name"
  done
  for name in "${containers[@]}"; do docker rm --force "$name" >/dev/null || fail "could not remove stale rehearsal container: $name"; done
  for name in "${stale_networks[@]}"; do docker network rm "$name" >/dev/null || fail "could not remove stale rehearsal network: $name"; done
  for name in "${volumes[@]}"; do docker volume rm "$name" >/dev/null || fail "could not remove stale rehearsal volume: $name"; done
  if (( ${#containers[@]} + ${#stale_networks[@]} + ${#volumes[@]} > 0 )); then
    printf 'REHEARSAL_STALE_RESOURCES_CLEANED=containers:%s networks:%s volumes:%s\n' \
      "${#containers[@]}" "${#stale_networks[@]}" "${#volumes[@]}"
  fi
}
cleanup_previous_rehearsal
[[ -z "$(docker ps --all --quiet)" \
  && -z "$(docker network ls --filter name=^bodycast-backend-prod$ --quiet)" \
  && -z "$(docker network ls --filter name=^gymbeam-internal$ --quiet)" \
  && -z "$(docker network ls --filter name=^bodycast-rehearsal-publish$ --quiet)" \
  && -z "$(docker volume ls --quiet)" ]] || fail "the rehearsal Docker daemon is not empty"

token_files=()
rehearsal_token_file=""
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
install -d -m 700 "$REHEARSAL_ROOT" "$REHEARSAL_ROOT/run" "$REHEARSAL_ROOT/state" \
  "$REHEARSAL_ROOT/routes/live" "$REHEARSAL_ROOT/caddy-admin" "$REHEARSAL_ROOT/caddy-data" "$REHEARSAL_ROOT/caddy-config"
cleanup_preflight() {
  local status=$?
  rm -f -- .env "${token_files[@]}" "${auth_cookie_jar:-}" "${auth_response:-}" \
    "$REHEARSAL_ROOT/run/profile-api-key.txt" "$REHEARSAL_ROOT/run/profile-api-key-response.json" \
    "$REHEARSAL_ROOT/run/profile-api-key-curl.conf"
  if [[ "$status" -ne 0 ]]; then
    echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2
  else
    rm -rf -- "$REHEARSAL_ROOT"
  fi
  exit "$status"
}
trap cleanup_preflight EXIT
BODYCAST_REHEARSAL_RUNTIME_DIRECTORY="$REHEARSAL_ROOT/run"
BODYCAST_REHEARSAL_STATE_DIRECTORY="$REHEARSAL_ROOT/state"
CADDY_ROUTES_PATH="$REHEARSAL_ROOT/routes/live"
readonly BODYCAST_REHEARSAL_RUNTIME_DIRECTORY BODYCAST_REHEARSAL_STATE_DIRECTORY CADDY_ROUTES_PATH
export BODYCAST_ISOLATED_REHEARSAL=1 BODYCAST_REHEARSAL_RUNTIME_DIRECTORY BODYCAST_REHEARSAL_STATE_DIRECTORY
export APP_HOST=localhost CADDY_ROUTES_PATH
[[ "$CANDIDATE_TAR" == "$HOME_REAL/.cache/bodycast-rehearsal/candidate-${DEPLOY_SHA}-${RUN_ID}-${RUN_ATTEMPT}.tar" \
  && "$BASE_TAR" == "$HOME_REAL/.cache/bodycast-rehearsal/base-${BASE_SHA}-${RUN_ID}-${RUN_ATTEMPT}.tar" \
  && ! -L "$CANDIDATE_TAR" && ! -L "$BASE_TAR" ]] || fail "CI image archives are outside the fixed rehearsal cache paths"
https_port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')" \
  || fail "could not reserve an isolated loopback port"
(( https_port >= 1024 )) || fail "loopback port is not an unprivileged port"
export BODYCAST_REHEARSAL_HTTPS_PORT="$https_port"

password="$(openssl rand -hex 32)"
auth_secret="$(openssl rand -hex 32)"
ios_key="$(openssl rand -hex 32)"
cat > .env <<EOF
NODE_ENV=production
POSTGRES_DB=bodycast
POSTGRES_USER=bodycast
POSTGRES_PASSWORD=$password
DATABASE_URL=postgresql://bodycast:$password@db:5432/bodycast?schema=public
IOS_SHORTCUT_API_KEY=$ios_key
BETTER_AUTH_SECRET=$auth_secret
BETTER_AUTH_URL=https://localhost:$https_port
AUTH_TRUSTED_ORIGINS=https://localhost:$https_port
AUTH_TRUSTED_PROXIES=127.0.0.1/32
AUTH_PUBLIC_REGISTRATION_ENABLED=false
AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=false
LEGACY_IOS_SHORTCUT_ENABLED=false
BREVO_API_KEY=rehearsal-disabled
BREVO_SENDER_EMAIL=rehearsal@example.invalid
BREVO_SENDER_NAME=BodyCast rehearsal
AUTH_EMAIL_DAILY_LIMIT=1
AUTH_EMAIL_RECIPIENT_DAILY_LIMIT=1
EOF
chmod 600 .env
unset password auth_secret ios_key token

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

cleanup_rehearsal() {
  local status=$? cleanup_status=0
  for pid in "${probe_pid:-}" "${writer_pid:-}" "${telemetry_pid:-}" "${stopper_pid:-}"; do
    [[ -n "$pid" ]] && kill "$pid" >/dev/null 2>&1 || true
  done
  for pid in "${probe_pid:-}" "${writer_pid:-}" "${telemetry_pid:-}" "${stopper_pid:-}"; do
    [[ -n "$pid" ]] && wait "$pid" >/dev/null 2>&1 || true
  done
  if [[ "$status" -eq 0 ]]; then
    docker compose -f docker-compose.prod.yml --profile worker down --volumes --remove-orphans >/dev/null || cleanup_status=1
    docker rm --force gymbeam-caddy >/dev/null || cleanup_status=1
    docker network rm gymbeam-internal >/dev/null || cleanup_status=1
    docker network rm bodycast-rehearsal-publish >/dev/null || cleanup_status=1
  fi
  rm -f -- .env "${token_files[@]}" "${route_header:-}" "${auth_cookie_jar:-}" "${auth_response:-}" \
    "$REHEARSAL_ROOT/run/profile-api-key.txt" "$REHEARSAL_ROOT/run/profile-api-key-response.json" \
    "$REHEARSAL_ROOT/run/profile-api-key-curl.conf" || cleanup_status=1
  if [[ "$status" -eq 0 && "$cleanup_status" -eq 0 ]]; then
    if tar --sort=name --mtime='UTC 1970-01-01' --owner=0 --group=0 --numeric-owner \
      -czf "$EVIDENCE_ARCHIVE" -C "$REHEARSAL_ROOT" \
      continuous-probes.jsonl concurrent-writes.jsonl deployment-windows.tsv \
      healthcheck-ledger.tsv runtime-telemetry.jsonl auth-session-results.tsv rollback-write-results.tsv candidate-start-failure.tsv \
      database-readiness-failure.tsv interrupted-cutover.tsv worker-handoff.tsv summary.json \
      && chmod 600 -- "$EVIDENCE_ARCHIVE"; then
      rm -rf -- "$REHEARSAL_ROOT" || cleanup_status=1
    else
      cleanup_status=1
    fi
  fi
  if [[ "$status" -eq 0 && "$cleanup_status" -eq 0 ]]; then
    echo "REHEARSAL_CLEANUP=complete"
    echo "REHEARSAL_EVIDENCE_ARCHIVE_READY=true"
    exit 0
  fi
  echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2
  [[ "$cleanup_status" -eq 0 ]] || echo "REHEARSAL_CLEANUP=INCOMPLETE" >&2
  [[ "$status" -ne 0 ]] && exit "$status"
  exit 1
}
trap cleanup_rehearsal EXIT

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

auth_log="$REHEARSAL_ROOT/auth-session-results.tsv"
auth_cookie_jar="$REHEARSAL_ROOT/auth-cookie-jar.txt"
auth_response="$REHEARSAL_ROOT/auth-response.json"
rollback_write_log="$REHEARSAL_ROOT/rollback-write-results.tsv"
candidate_start_failure_log="$REHEARSAL_ROOT/candidate-start-failure.tsv"
database_readiness_failure_log="$REHEARSAL_ROOT/database-readiness-failure.tsv"
interrupted_cutover_log="$REHEARSAL_ROOT/interrupted-cutover.tsv"
worker_handoff_log="$REHEARSAL_ROOT/worker-handoff.tsv"
auth_user_id="$(python3 -c 'import uuid; print(uuid.uuid4())')"
auth_email="phase1-rehearsal-${RUN_ID}-${RUN_ATTEMPT}@example.invalid"
auth_otp="$(python3 -c 'import secrets; print(f"{secrets.randbelow(1_000_000):06d}")')"
printf -v auth_fixture '{"id":"%s","email":"%s","otp":"%s"}' \
  "$auth_user_id" "$auth_email" "$auth_otp"
printf '%s' "$auth_fixture" | docker exec -i bodycast-app-prod node --input-type=module -e '
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
try {
  const { id: userId, email, otp } = JSON.parse(readFileSync(0, "utf8"));
  if (!userId || !email || !otp) throw new Error("Synthetic Auth fixture inputs are unavailable.");
  await prisma.user.create({
    data: {
      id: userId,
      name: "Deployment rehearsal",
      email,
      emailVerified: false,
    },
  });
  const otpHash = createHash("sha256").update(otp).digest("base64url");
  await prisma.verification.create({
    data: {
      id: randomUUID(),
      identifier: `email-verification-otp-${email}`,
      value: `${otpHash}:0`,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
  });
} finally {
  await prisma.$disconnect();
}
 '
unset auth_fixture
printf -v auth_callback_body '{"email":"%s","otp":"%s"}' "$auth_email" "$auth_otp"
auth_callback_status="$(printf '%s' "$auth_callback_body" | curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie-jar "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data-binary @- "https://localhost:$https_port/api/auth/email-otp/verify-email")"
unset auth_callback_body auth_otp
chmod 600 "$auth_cookie_jar"
[[ "$auth_callback_status" == 200 ]] || fail "synthetic Auth verification callback failed with HTTP $auth_callback_status"
BODYCAST_EXPECTED_CALLBACK_USER_ID="$auth_user_id" node --input-type=module - "$auth_response" <<'NODE'
import { readFileSync } from "node:fs";
const result = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (result?.status !== true || result?.user?.id !== process.env.BODYCAST_EXPECTED_CALLBACK_USER_ID || !result?.token) {
  throw new Error("Auth verification callback did not provision and sign in the synthetic user.");
}
NODE
printf 'callback\t200\tsession-created\n' >> "$auth_log"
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

run_attempt() {
  local phase="$1" token_index="$2" log_path="$REHEARSAL_ROOT/$1.log"
  local status=0 cleanup_status=0
  local receipt_file="$BODYCAST_REHEARSAL_RUNTIME_DIRECTORY/bodycast-migration-free-receipt.${RUN_ID}.${RUN_ATTEMPT}"
  request_phase_token "$phase" "$token_index"
  if [[ -n "${BODYCAST_REHEARSAL_CUTOVER_DIAGNOSTIC:-}" ]]; then
    local docker_shim_matches=0
    [[ "$(command -v docker || true)" == "${BODYCAST_REHEARSAL_DOCKER_SHIM:-}" ]] && docker_shim_matches=1
    printf 'deploy-launch\tphase=%s\tdocker_shim_matches=%s\tinjection_enabled=%s\n' \
      "$phase" "$docker_shim_matches" "${BODYCAST_REHEARSAL_INJECT_CUTOVER_FAILURE:-0}" \
      >> "$BODYCAST_REHEARSAL_CUTOVER_DIAGNOSTIC"
  fi
  if BODYCAST_CI_IMAGE_TAR="$CANDIDATE_TAR" BODYCAST_CI_IMAGE_PRELOADED=1 \
    BODYCAST_MIGRATION_FREE_CANDIDATE=1 BODYCAST_NON_SERVING_DEPLOY=1 \
    BODYCAST_RELEASE_WORKFLOW_RUN_ID="$RUN_ID" BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT="$RUN_ATTEMPT" \
    BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE="$rehearsal_token_file" \
    DEPLOY_SHA="$DEPLOY_SHA" bash scripts/deploy.sh > "$log_path" 2>&1; then
    status=0
  else
    status=$?
  fi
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
  printf '{"days":[{"date":"%s","weightKg":80,"bodyFatPercent":20,"caloriesKcal":2450,"proteinG":150,"fatG":75,"carbsG":240,"steps":8000}],"timezone":"UTC"}' \
    "$health_date" > "$sync_body_file"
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
  printf '{"catalogId":%s,"plannedSets":1,"resistanceType":"EXTERNAL_WEIGHT"}' "$catalog_id" > "$exercise_body_file"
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
echo "REHEARSAL_PHASE=readiness-rollback injected_candidate_failure=true prior_slot=bodycast-app-prod start_ms=$start_ms end_ms=$end_ms"

# Fail the actual isolated candidate `compose up` command before a container
# exists. The real deploy failure handler must preserve the parent app/route.
# The preceding failed deployment runs the normal EXIT cleanup, which removes
# the candidate's temporary Docker image alias. Reload the exact candidate
# artifact before exercising this separate failure mode.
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

# Interrupt only the exact cutover shell after Caddy has loaded the candidate
# route. The existing INT/TERM handler leaves a recovery stage for the wrapper
# to reconcile back to the known healthy parent.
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

# Simulate an ambiguous Caddy reload result after the candidate route has
# actually loaded and accepted a Training write through public HTTPS.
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
[[ -f "$route_recovery_marker" && ! -L "$route_recovery_marker" ]] \
  || fail "ambiguous Caddy rollback did not retain its unresolved-route marker"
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

docker image tag "bodycast-app-candidate:latest" "bodycast-app:$DEPLOY_SHA"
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
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-candidate ]] \
  || fail "worker queue fixtures were requested before candidate route publication"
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
worker_container_fields="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}|{{.Image}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}|{{range .Config.Env}}{{println .}}{{end}}' bodycast-app-worker-prod)"
IFS='|' read -r worker_sha worker_image worker_health <<< "${worker_container_fields%%$'\n'*}"
worker_app_image="$(docker inspect --format '{{.Image}}' bodycast-app-candidate)"
[[ "$worker_sha" == "$DEPLOY_SHA" && "$worker_image" == "$worker_app_image" && "$worker_health" == healthy \
  && "$worker_container_fields" == *$'BODYCAST_DISABLE_BACKGROUND_WORKERS=0'* ]] \
  || fail "candidate worker sidecar identity, readiness, or active role is incorrect"
worker_queue_complete=false
for attempt in $(seq 1 300); do
  worker_queue_state="$(docker exec -i bodycast-db-prod sh -lc \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -AtF "|" -c "$1"' \
    sh "SELECT h.\"requestedGeneration\", h.\"completedGeneration\", h.\"leaseToken\" IS NULL, h.\"leaseUntil\" IS NULL, t.\"requestedGeneration\", t.\"completedGeneration\", t.\"leaseToken\" IS NULL, t.\"leaseUntil\" IS NULL FROM \"HealthSyncRefreshJob\" h JOIN \"TrainingRefreshJob\" t USING (\"profileId\") WHERE h.\"profileId\" = $worker_profile_id")"
  IFS='|' read -r health_requested health_completed health_token_null health_until_null \
    training_requested training_completed training_token_null training_until_null \
    <<< "$worker_queue_state"
  if [[ "$health_requested" =~ ^[1-9][0-9]*$ && "$health_completed" == "$health_requested" \
    && "$health_token_null" == t && "$health_until_null" == t \
    && "$training_requested" =~ ^[1-9][0-9]*$ && "$training_completed" == "$training_requested" \
    && "$training_token_null" == t && "$training_until_null" == t ]]; then
    worker_queue_complete=true
    break
  fi
  sleep 2
done
[[ "$worker_queue_complete" == true ]] || fail "candidate sidecar did not complete both durable refresh generations within 10 minutes"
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

signout_status="$(curl --insecure --silent --show-error --max-time 15 --output "$auth_response" \
  --write-out '%{http_code}' --cookie "$auth_cookie_jar" --cookie-jar "$auth_cookie_jar" \
  --header 'content-type: application/json' --header "Origin: https://localhost:$https_port" \
  --data '{}' "https://localhost:$https_port/api/auth/sign-out")"
[[ "$signout_status" == 200 ]] || fail "synthetic Auth sign-out failed with HTTP $signout_status"
printf 'sign-out\t200\taccepted\n' >> "$auth_log"
assert_auth_session after-sign-out absent

touch "$probe_stop" "$writer_stop" "$telemetry_stop"
wait "$probe_pid" || fail "continuous HTTP probe stopped unexpectedly"
probe_pid=""
wait "$writer_pid" || fail "concurrent-write capture stopped unexpectedly"
writer_pid=""
wait "$telemetry_pid" || fail "runtime resource/DB telemetry stopped unexpectedly: $(<"$telemetry_failed")"
telemetry_pid=""
[[ ! -e "$writer_failed" ]] || fail "synthetic concurrent writer failed"
[[ ! -e "$telemetry_failed" ]] || fail "runtime resource/DB telemetry failed: $(<"$telemetry_failed")"
write_summary="$(docker compose -f docker-compose.prod.yml exec -T db sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc \
    "SELECT count(*) FROM \"HealthCheck\""')"
docker compose -f docker-compose.prod.yml exec -T db sh -lc \
  'PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT id, \"createdAt\"::text FROM \"HealthCheck\" ORDER BY id"' \
  > "$REHEARSAL_ROOT/healthcheck-ledger.tsv"
write_digest="$(sha256sum "$REHEARSAL_ROOT/healthcheck-ledger.tsv" | awk '{print $1}')"
[[ "$write_summary" =~ ^[0-9]+$ && "$write_summary" -gt 0 \
  && "$write_digest" =~ ^[a-f0-9]{64}$ ]] || fail "concurrent-write ledger is empty or could not be fingerprinted"

probe_digest="$(sha256sum "$probe_log" | awk '{print $1}')"
write_log_digest="$(sha256sum "$writer_log" | awk '{print $1}')"
python3 - "$probe_log" "$writer_log" "$phase_log" "$REHEARSAL_ROOT/healthcheck-ledger.tsv" "$write_summary" "$write_digest" "$probe_digest" "$write_log_digest" "$telemetry_log" "$auth_log" "$rollback_write_log" "$candidate_start_failure_log" "$database_readiness_failure_log" "$interrupted_cutover_log" "$worker_handoff_log" "$REHEARSAL_ROOT/summary.json" "$DEPLOY_SHA" "$BASE_SHA" <<'PY'
import json
import hashlib
import os
import sys

probe_path, write_path, phase_path, database_ledger_path, database_count, write_digest, probe_digest, write_log_digest, telemetry_path, auth_path, rollback_path, start_failure_path, database_readiness_path, interrupted_cutover_path, worker_handoff_path, summary_path, deploy_sha, base_sha = sys.argv[1:]
rows = []
with open(probe_path, encoding="utf-8") as evidence:
    rows = [json.loads(line) for line in evidence if line.strip()]
if len(rows) < 10:
    raise SystemExit("Continuous probe evidence is incomplete.")
if any(row.get("status") != "200" for row in rows):
    raise SystemExit("A continuous HTTPS probe failed during rehearsal.")
probe_timestamps = [row["observed_at_epoch_ms"] for row in rows]
if any(not isinstance(timestamp, int) or isinstance(timestamp, bool) for timestamp in probe_timestamps):
    raise SystemExit("Continuous HTTPS probe timestamps must be integer epoch milliseconds.")
if any(right <= left for left, right in zip(probe_timestamps, probe_timestamps[1:])):
    raise SystemExit("Continuous probe timestamps are not strictly increasing.")
max_gap_ms = max((right - left for left, right in zip(probe_timestamps, probe_timestamps[1:])), default=0)
if max_gap_ms > 10000:
    raise SystemExit("Continuous HTTPS probe cadence exceeded the 10-second tolerance.")
with open(write_path, encoding="utf-8") as evidence:
    writes = [json.loads(line)["committed_at_epoch_ms"] for line in evidence if line.strip()]
if len(writes) != int(database_count) or not writes or len(write_digest) != 64:
    raise SystemExit("Committed synthetic writes do not match the persisted database ledger.")
with open(telemetry_path, encoding="utf-8") as evidence:
    telemetry = [json.loads(line) for line in evidence if line.strip()]
def valid_telemetry(row):
    database_stats = [int(value) for value in row["database_stats"].split("|")]
    loadavg = [float(value) for value in row["host_loadavg"]]
    disk_io = [line.split(":") for line in row["host_disk_io"]]
    container_states = [state.split("|") for state in row["container_states"]]
    systemd_services = [service.split("|") for service in row["systemd_services"]]
    return (row["host_cpu_count"] > 0 and row["host_mem_available_kib"] > 0
            and row["host_home_disk_available_kib"] > 0 and len(loadavg) == 3 and all(value >= 0 for value in loadavg)
            and row["host_oom_kills"] >= 0 and disk_io and all(len(device) == 3 and int(device[1]) >= 0 and int(device[2]) >= 0 for device in disk_io)
            and len(database_stats) == 4 and database_stats[0] > 0 and database_stats[1] > 0
            and database_stats[2] > 0 and database_stats[3] >= 0 and row["containers"]
            and container_states and all(len(state) == 4 and state[0] and state[1]
                                         and state[2] in {"created", "restarting", "running", "removing", "paused", "exited", "dead"}
                                         and state[3] for state in container_states)
            and systemd_services and all(len(service) == 3 and service[0] and service[1] and service[2] for service in systemd_services))
if not telemetry or not all(valid_telemetry(row) for row in telemetry):
    raise SystemExit("Runtime resource and database telemetry is incomplete.")
with open(auth_path, encoding="utf-8") as evidence:
    auth_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_auth_rows = [["callback", "200", "session-created"],
                      ["baseline", "200", "user-match"],
                      ["password-setup", "200", "completed"],
                      ["login", "200", "user-match"],
                      ["blue-to-green", "200", "user-match"],
                      ["green-to-blue", "200", "user-match"],
                      ["sign-out", "200", "accepted"],
                      ["after-sign-out", "200", "null-session"]]
if auth_rows != expected_auth_rows:
    raise SystemExit("Synthetic authenticated session continuity evidence is incomplete.")
with open(phase_path, encoding="utf-8") as evidence:
    windows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_phases = ["blue-to-green", "green-to-blue"]
if [window[0] for window in windows] != expected_phases:
    raise SystemExit("Deployment phase evidence is incomplete or out of order.")
for phase, start_ms, end_ms in windows:
    count = sum(int(start_ms) <= written_at <= int(end_ms) for written_at in writes)
    if not count:
        raise SystemExit(f"No durable concurrent write was observed during {phase}.")
    print(f"REHEARSAL_WRITE_WINDOW phase:{phase} count:{count}")
with open(rollback_path, encoding="utf-8") as evidence:
    rollback_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
if (len(rollback_rows) != 1 or len(rollback_rows[0]) != 8
        or rollback_rows[0][0:2] != ["cutover-rollback", "201"]
        or not rollback_rows[0][2].isdigit() or int(rollback_rows[0][2]) < 1
        or rollback_rows[0][3:5] != ["read-back", "200"]
        or any(not value.isdigit() for value in rollback_rows[0][5:8])
        or int(rollback_rows[0][6]) < int(rollback_rows[0][5])
        or int(rollback_rows[0][6]) - int(rollback_rows[0][5]) != int(rollback_rows[0][7])
        or int(rollback_rows[0][7]) > 30000):
    raise SystemExit("Candidate Training write was not read back after a timely compatible rollback.")
with open(start_failure_path, encoding="utf-8") as evidence:
    start_failure_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
if start_failure_rows != [["candidate-start-failure", "injected", "42", "parent-route", "bodycast-app-prod", "parent-healthy", "true", "candidate-absent", "true"]]:
    raise SystemExit("Candidate startup failure did not preserve the exact healthy parent route/app.")
with open(database_readiness_path, encoding="utf-8") as evidence:
    database_readiness_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_database_readiness = ["database-readiness-failure", "injected", "candidate-db-network-disconnected",
                               "parent-route", "bodycast-app-prod", "parent-healthy", "true",
                               "db-healthy", "true", "db-select-1", "true", "candidate-absent", "true"]
if database_readiness_rows != [expected_database_readiness]:
    raise SystemExit("Candidate DB-backed readiness failure did not preserve the healthy parent and database.")
with open(interrupted_cutover_path, encoding="utf-8") as evidence:
    interrupted_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
expected_interrupted = ["interrupted-cutover", "TERM", "143", "prior-route", "bodycast-app-prod",
                        "route-restored", "true", "parent-healthy", "true", "worker-owner-preserved",
                        "true", "recovery-evidence-cleared", "true"]
if interrupted_rows != [expected_interrupted]:
    raise SystemExit("Interrupted cutover did not restore the healthy parent route and worker owner.")
with open(worker_handoff_path, encoding="utf-8") as evidence:
    worker_rows = [line.rstrip("\n").split("\t") for line in evidence if line.strip()]
if (len(worker_rows) != 6 or len(worker_rows[0]) != 7 or len(worker_rows[-1]) != 13
        or worker_rows[0][0] != "prepared" or worker_rows[-1][0] != "completed"
        or worker_rows[0][1] != worker_rows[-1][1]
        or worker_rows[0][5] != f"{worker_rows[-1][2]}|0|t|t|{worker_rows[-1][3]}|0|t|t"
        or worker_rows[0][6] != deploy_sha or worker_rows[-1][4] != deploy_sha
        or worker_rows[-1][5] != "healthy" or worker_rows[-1][6] != worker_rows[-1][2]
        or worker_rows[-1][9] != worker_rows[-1][3]
        or worker_rows[-1][7:9] != ["t", "t"] or worker_rows[-1][10:12] != ["t", "t"]
        or worker_rows[-1][12] != "1|1|1"):
    raise SystemExit("Candidate worker sidecar did not complete both expected refresh generations with durable source writes.")
expected_worker_events = [
    ["event", "health-started", worker_rows[0][5].split("|")[0]],
    ["event", "health-completed", worker_rows[0][5].split("|")[0]],
    ["event", "training-started", worker_rows[0][5].split("|")[3]],
    ["event", "training-completed", worker_rows[0][5].split("|")[3]],
]
if any(len(row) != 4 or row[:3] != expected or not row[3].isdigit() or int(row[3]) < 1
       for row, expected in zip(worker_rows[1:-1], expected_worker_events)):
    raise SystemExit("Candidate worker handoff event evidence is missing an expected queue generation/attempt.")
if worker_rows[1][3] != worker_rows[2][3] or worker_rows[3][3] != worker_rows[4][3]:
    raise SystemExit("Candidate worker start and completion events do not match the same queue attempts.")
print(f"REHEARSAL_COMPATIBLE_ROLLBACK=app_write_survived:true elapsed_ms:{rollback_rows[0][7]}")
print(f"REHEARSAL_HTTP_PROBES=count:{len(rows)} failed:0 max_gap_ms:{max_gap_ms} cadence_seconds:1")
print(f"REHEARSAL_CONCURRENT_WRITES=count:{database_count} db_sha256:{write_digest} log_sha256:{write_log_digest} phase_windows:2/2")
print(f"REHEARSAL_PROBE_EVIDENCE=sha256:{probe_digest}")
files = [probe_path, write_path, phase_path, database_ledger_path, telemetry_path, auth_path, rollback_path, start_failure_path, database_readiness_path, interrupted_cutover_path]
files.append(worker_handoff_path)
summary = {
    "candidateSha": deploy_sha,
    "baseSha": base_sha,
    "probeCount": len(rows),
    "probeMaxGapMs": max_gap_ms,
    "probeStatuses": sorted({row["status"] for row in rows}),
    "syntheticWriteCount": int(database_count),
    "databaseLedgerSha256": write_digest,
    "windows": [window[0] for window in windows],
    "authSessionPhases": [row[0] for row in auth_rows],
    "candidateStartFailure": start_failure_rows[0][0],
    "databaseReadinessFailure": database_readiness_rows[0][0],
    "interruptedCutover": interrupted_rows[0][0],
    "workerHandoff": {"profileId": int(worker_rows[-1][1]), "healthGeneration": int(worker_rows[-1][2]),
                       "trainingGeneration": int(worker_rows[-1][3]), "workerSha": worker_rows[-1][4],
                       "persistedSources": worker_rows[-1][12]},
    "telemetrySamples": len(telemetry),
    "evidenceSha256": {os.path.basename(path): hashlib.sha256(open(path, "rb").read()).hexdigest() for path in files},
}
with open(summary_path, "w", encoding="utf-8") as output:
    json.dump(summary, output, sort_keys=True, indent=2)
    output.write("\n")
PY
echo "REHEARSAL_RESULT=PASS sha=$DEPLOY_SHA base=$BASE_SHA https_port=$https_port rotations=blue-to-green,green-to-blue candidate_start_rollback=passed readiness_rollback=passed write_compatible_rollback=passed worker_handoff=passed concurrent_write_preservation=passed auth_session_continuity=passed"
