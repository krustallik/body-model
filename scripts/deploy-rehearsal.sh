#!/usr/bin/env bash
# Run the real app deploy/cutover scripts against a dedicated rootless Docker daemon.
set -Eeuo pipefail

fail() { echo "Isolated deployment rehearsal blocked: $1" >&2; exit 1; }
[[ "$#" -eq 6 || "$#" -eq 7 ]] || fail "expected candidate SHA, workflow run, attempt, base SHA, two image archives, and optional scenario"
DEPLOY_SHA="$1" RUN_ID="$2" RUN_ATTEMPT="$3" BASE_SHA="$4" CANDIDATE_TAR="$5" BASE_TAR="$6"
REHEARSAL_SCENARIO="${7:-full}"
[[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == migration \
  || "$REHEARSAL_SCENARIO" == failures || "$REHEARSAL_SCENARIO" == cutover-rollback \
  || "$REHEARSAL_SCENARIO" == worker-handoff ]] || fail "unsupported isolated rehearsal scenario"
export REHEARSAL_SCENARIO
REHEARSAL_ENTRYPOINT_PID="$BASHPID"
readonly REHEARSAL_ENTRYPOINT_PID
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

source scripts/deploy-rehearsal/environment.sh
source scripts/deploy-rehearsal/runtime.sh
source scripts/deploy-rehearsal/migration.sh
source scripts/deploy-rehearsal/failure-scenarios.sh
source scripts/deploy-rehearsal/cutover-rollback.sh
source scripts/deploy-rehearsal/worker-handoff.sh
source scripts/deploy-rehearsal/evidence.sh
source scripts/deploy-rehearsal/cleanup.sh
verify_rehearsal_host

cleanup_previous_rehearsal
[[ -z "$(docker ps --all --quiet)" \
  && -z "$(docker network ls --filter name=^bodycast-backend-prod$ --quiet)" \
  && -z "$(docker network ls --filter name=^gymbeam-internal$ --quiet)" \
  && -z "$(docker network ls --filter name=^bodycast-rehearsal-publish$ --quiet)" \
  && -z "$(docker volume ls --quiet)" ]] || fail "the rehearsal Docker daemon is not empty"
capture_rehearsal_disk_budget

token_files=()
rehearsal_token_file=""
install -d -m 700 "$REHEARSAL_ROOT" "$REHEARSAL_ROOT/run" "$REHEARSAL_ROOT/state" \
  "$REHEARSAL_ROOT/routes/live" "$REHEARSAL_ROOT/caddy-admin" "$REHEARSAL_ROOT/caddy-data" "$REHEARSAL_ROOT/caddy-config"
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
prepare_caddy_config

trap cleanup_rehearsal EXIT
trap 'exit 143' TERM
telemetry_failed="$REHEARSAL_ROOT/run/telemetry-failed"
start_rehearsal_disk_budget_monitor

prepare_runtime_environment

auth_log="$REHEARSAL_ROOT/auth-session-results.tsv"
auth_cookie_jar="$REHEARSAL_ROOT/auth-cookie-jar.txt"
auth_response="$REHEARSAL_ROOT/auth-response.json"
rollback_write_log="$REHEARSAL_ROOT/rollback-write-results.tsv"
candidate_start_failure_log="$REHEARSAL_ROOT/candidate-start-failure.tsv"
readiness_failure_log="$REHEARSAL_ROOT/readiness-rollback.tsv"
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
setup_rehearsal_auth
start_rehearsal_observers
if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == failures ]]; then
  run_failure_scenarios
fi
if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == cutover-rollback ]]; then
  run_cutover_rollback_scenario
fi
if [[ "$REHEARSAL_SCENARIO" == full || "$REHEARSAL_SCENARIO" == worker-handoff ]]; then
  run_worker_handoff_scenarios
fi
finalize_rehearsal_evidence
validate_rehearsal_evidence "$REHEARSAL_SCENARIO"
