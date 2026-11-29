#!/usr/bin/env bash
# Run the real app-only deploy/cutover scripts against a dedicated rootless Docker daemon.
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
[[ -z "$(git diff --name-only "$BASE_SHA" "$DEPLOY_SHA" -- prisma/schema.prisma prisma/migrations)" ]] \
  || fail "schema or migration changes require a separately authorized migration rehearsal"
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
[[ -z "$(docker ps --all --quiet)" && -z "$(docker network ls --filter name=^gymbeam-internal$ --quiet)" \
  && -z "$(docker volume ls --quiet)" ]] || fail "the rehearsal Docker daemon is not empty"

token=""
IFS= read -r -t 15 token || fail "the protected rehearsal OIDC token was not received"
[[ "$token" =~ ^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$ ]] || fail "the rehearsal OIDC token is malformed"

REHEARSAL_ROOT="$HOME_REAL/.cache/bodycast-rehearsal/${RUN_ID}-${RUN_ATTEMPT}-${DEPLOY_SHA:0:12}"
[[ ! -e "$REHEARSAL_ROOT" && ! -L "$REHEARSAL_ROOT" ]] || fail "this workflow attempt already has rehearsal state"
install -d -m 700 "$REHEARSAL_ROOT" "$REHEARSAL_ROOT/run" "$REHEARSAL_ROOT/state" \
  "$REHEARSAL_ROOT/routes/live" "$REHEARSAL_ROOT/caddy-admin" "$REHEARSAL_ROOT/caddy-data" "$REHEARSAL_ROOT/caddy-config"
cleanup_preflight() {
  local status=$?
  rm -f -- .env "${token_file:-}"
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
token_file="$BODYCAST_REHEARSAL_RUNTIME_DIRECTORY/bodycast-migration-free-oidc.${RUN_ID}.${RUN_ATTEMPT}"
[[ ! -e "$token_file" && ! -L "$token_file" ]] || fail "a rehearsal OIDC token file already exists"
umask 077
printf '%s' "$token" > "$token_file"
chmod 600 "$token_file"
unset token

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
  local status=$?
  if [[ "$status" -eq 0 ]]; then
    docker compose -f docker-compose.prod.yml down --volumes --remove-orphans >/dev/null
    docker rm --force gymbeam-caddy >/dev/null
    docker network rm gymbeam-internal >/dev/null
    rm -f -- .env "$token_file" "$route_header"
    rm -rf -- "$REHEARSAL_ROOT"
    echo "REHEARSAL_CLEANUP=complete"
  else
    rm -f -- .env "$token_file"
    echo "REHEARSAL_EVIDENCE=$REHEARSAL_ROOT" >&2
  fi
  exit "$status"
}
trap cleanup_rehearsal EXIT

docker network create --internal gymbeam-internal >/dev/null
docker pull caddy@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f >/dev/null
docker load --input "$BASE_TAR" >/dev/null
docker load --input "$CANDIDATE_TAR" >/dev/null
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$BASE_SHA")" == "$BASE_SHA" ]] \
  || fail "base image label does not match the immediate parent SHA"
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "bodycast-app:$DEPLOY_SHA")" == "$DEPLOY_SHA" ]] \
  || fail "candidate image label does not match exact main SHA"
docker image tag "bodycast-app:$BASE_SHA" bodycast-app:latest

docker run --detach --name gymbeam-caddy --restart=no --user 0:0 --network gymbeam-internal \
  --publish "127.0.0.1:${https_port}:443" \
  --volume "$CADDY_ROUTES_PATH:/etc/caddy/bodycast:ro" \
  --volume "$REHEARSAL_ROOT/caddy-admin:/run/caddy-admin" \
  --volume "$REHEARSAL_ROOT/caddy-data:/data" \
  --volume "$REHEARSAL_ROOT/caddy-config:/config" \
  --volume "$REHEARSAL_ROOT/Caddyfile:/etc/caddy/Caddyfile:ro" \
  caddy@sha256:d8542f48d34a9cf4e4c11a478865229840e87e4c96ea3f439101f31a5d35f75f >/dev/null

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

echo "REHEARSAL_PHASE=blue-to-green candidate=$DEPLOY_SHA base=$BASE_SHA"
BODYCAST_CI_IMAGE_TAR="$CANDIDATE_TAR" BODYCAST_CI_IMAGE_PRELOADED=1 \
  BODYCAST_MIGRATION_FREE_CANDIDATE=1 BODYCAST_NON_SERVING_DEPLOY=1 \
  BODYCAST_RELEASE_WORKFLOW_RUN_ID="$RUN_ID" BODYCAST_RELEASE_WORKFLOW_RUN_ATTEMPT="$RUN_ATTEMPT" \
  BODYCAST_MIGRATION_FREE_OIDC_TOKEN_FILE="$token_file" \
  DEPLOY_SHA="$DEPLOY_SHA" bash scripts/deploy.sh

source scripts/production-route-primitives.sh
[[ "$(bodycast_current_serving_upstream)" == bodycast-app-candidate ]] || fail "candidate slot did not receive traffic"
[[ "$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-candidate)" == "$DEPLOY_SHA" ]] \
  || fail "serving candidate SHA differs from the exact main SHA"
curl --fail --silent --show-error --max-time 15 "https://localhost:$https_port/login" >/dev/null
echo "REHEARSAL_RESULT=PASS sha=$DEPLOY_SHA base=$BASE_SHA https_port=$https_port"
