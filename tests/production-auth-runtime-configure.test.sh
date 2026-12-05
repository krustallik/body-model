#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/scripts/production-auth-runtime-configure.sh"
WORKFLOW="$ROOT/.github/workflows/production-auth-runtime-configure.yml"
TEMP="$(mktemp -d)"
trap 'rm -rf -- "$TEMP"' EXIT

cat > "$TEMP/maintenance.headers" <<'HEADERS'
HTTP/2 503
Cache-Control: no-store
X-BodyCast-Deploy-Maintenance: fixture-release-1
HEADERS
printf '%s\n' 'BodyCast is temporarily unavailable while the model is updated.' > "$TEMP/maintenance.body"
maintenance_state="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --public-route-state-test 503 "$TEMP/maintenance.headers" "$TEMP/maintenance.body")"
[[ "$maintenance_state" == "maintenance:fixture-release-1" ]]
cat > "$TEMP/serving.headers" <<'HEADERS'
HTTP/2 200
Content-Type: text/html
HEADERS
printf '%s\n' '<!doctype html><title>BodyCast</title>' > "$TEMP/serving.body"
serving_state="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --public-route-state-test 200 "$TEMP/serving.headers" "$TEMP/serving.body")"
[[ "$serving_state" == "serving" ]]
grep -Fv 'Cache-Control: no-store' "$TEMP/maintenance.headers" > "$TEMP/maintenance.no-store.headers"
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --public-route-state-test 503 "$TEMP/maintenance.no-store.headers" "$TEMP/maintenance.body" > "$TEMP/no-store.stdout" 2> "$TEMP/no-store.stderr"; then
  echo "Uncached maintenance responses must fail closed." >&2
  exit 1
fi
cat >> "$TEMP/maintenance.headers" <<'HEADERS'
X-BodyCast-Deploy-Maintenance: duplicate-marker
HEADERS
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --public-route-state-test 503 "$TEMP/maintenance.headers" "$TEMP/maintenance.body" > "$TEMP/invalid-state.stdout" 2> "$TEMP/invalid-state.stderr"; then
  echo "Duplicate maintenance markers must fail closed." >&2
  exit 1
fi

app_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --current-app-ready-marker-test app-ready "$app_sha" "$app_sha"
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --current-app-ready-marker-test schema-applied "$app_sha" "$app_sha"; then
  echo "Auth configuration must not accept a schema-applied marker." >&2
  exit 1
fi
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --current-app-ready-marker-test app-ready "$app_sha" bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; then
  echo "Auth configuration must not accept a marker for a different live app." >&2
  exit 1
fi

cat > "$TEMP/.env" <<'ENV'
NODE_ENV=production
POSTGRES_DB=bodycast
POSTGRES_USER=bodycast
POSTGRES_PASSWORD=fixture-db-password
DATABASE_URL=postgresql://bodycast:fixture-db-password@db:5432/bodycast
IOS_SHORTCUT_API_KEY=fixture-shortcut-key-with-more-than-sixteen
AUTH_EMAIL_DAILY_LIMIT=30
BETTER_AUTH_SECRET=replace_with_at_least_32_random_characters
BETTER_AUTH_URL=https://old.example.test
AUTH_TRUSTED_ORIGINS=https://old.example.test
AUTH_TRUSTED_PROXIES=127.0.0.1/32
AUTH_PROFILE_ONE_OWNER_EMAIL=old@example.test
AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=false
AUTH_PUBLIC_REGISTRATION_ENABLED=true
BREVO_API_KEY=old-key
BREVO_SENDER_EMAIL=old@example.test
BREVO_SENDER_NAME=Old
LEGACY_IOS_SHORTCUT_ENABLED=false
OTHER_RUNTIME_VALUE=preserve-this-line
ENV

fixture_secret="$(openssl rand -hex 32)"
export BETTER_AUTH_SECRET="$fixture_secret"
export BETTER_AUTH_URL="https://bodycast.ihorhub.eu"
export AUTH_TRUSTED_ORIGINS="https://bodycast.ihorhub.eu"
export AUTH_TRUSTED_PROXIES="172.19.0.4/32"
export AUTH_PROFILE_ONE_OWNER_EMAIL="owner@example.test"
export AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=false
export AUTH_PUBLIC_REGISTRATION_ENABLED=true
selected_public_otp_limit="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env")"
[[ "$selected_public_otp_limit" == 29 ]]
export AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT="$selected_public_otp_limit"
export BREVO_API_KEY="fixture-brevo-api-key-not-a-secret"
export BREVO_SENDER_EMAIL="no-reply@ihorhub.eu"
export BREVO_SENDER_NAME="BodyCast"
export LEGACY_IOS_SHORTCUT_ENABLED=true

BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --rewrite-test "$TEMP/.env" "$TEMP/.env.next" > "$TEMP/stdout" 2> "$TEMP/stderr"
grep -Fxq 'DATABASE_URL=postgresql://bodycast:fixture-db-password@db:5432/bodycast' "$TEMP/.env.next"
grep -Fxq 'IOS_SHORTCUT_API_KEY=fixture-shortcut-key-with-more-than-sixteen' "$TEMP/.env.next"
grep -Fxq 'OTHER_RUNTIME_VALUE=preserve-this-line' "$TEMP/.env.next"
grep -Fxq 'AUTH_PROFILE_ONE_OWNER_EMAIL=old@example.test' "$TEMP/.env.next"
grep -Fxq 'AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=false' "$TEMP/.env.next"
grep -Fxq 'AUTH_PUBLIC_REGISTRATION_ENABLED=true' "$TEMP/.env.next"
grep -Fxq 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=29' "$TEMP/.env.next"
grep -Fxq 'BREVO_API_KEY=fixture-brevo-api-key-not-a-secret' "$TEMP/.env.next"
[[ "$(grep -c '^DATABASE_URL=' "$TEMP/.env.next")" == 1 ]]
[[ "$(grep -c '^IOS_SHORTCUT_API_KEY=' "$TEMP/.env.next")" == 1 ]]
printf '%s\n' 'AUTH_EMAIL_DAILY_LIMIT=30' 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=7' > "$TEMP/.env.with-public-quota"
[[ "$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env.with-public-quota")" == 7 ]]
printf '%s\n' 'AUTH_EMAIL_DAILY_LIMIT=30' 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=30' > "$TEMP/.env.invalid-public-quota"
[[ "$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env.invalid-public-quota")" == 29 ]]
printf '%s\n' 'AUTH_EMAIL_DAILY_LIMIT=3e1' 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=2.5e1' > "$TEMP/.env.numeric-spellings"
[[ "$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env.numeric-spellings")" == 25 ]]
printf '%s\n' 'AUTH_EMAIL_DAILY_LIMIT=0x1e' 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=0x19' > "$TEMP/.env.numeric-prefixes"
[[ "$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env.numeric-prefixes")" == 25 ]]
printf '%s\n' 'AUTH_EMAIL_DAILY_LIMIT=30 # existing shared cap' 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT="25" # owner cap' > "$TEMP/.env.inline-comments"
[[ "$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env.inline-comments")" == 25 ]]
printf '%s\n' 'export AUTH_EMAIL_DAILY_LIMIT = 30' 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT: 25 # existing cap' > "$TEMP/.env.compose-assignment-forms"
[[ "$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-public-otp-daily-limit-test "$TEMP/.env.compose-assignment-forms")" == 25 ]]
export AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=25
BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --rewrite-test "$TEMP/.env.compose-assignment-forms" "$TEMP/.env.compose-assignment-forms.next"
[[ "$(grep -c '^AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=' "$TEMP/.env.compose-assignment-forms.next")" == 1 ]]
grep -Fxq 'AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT=25' "$TEMP/.env.compose-assignment-forms.next"
! grep -Fq 'fixture-brevo-api-key-not-a-secret' "$TEMP/stdout" "$TEMP/stderr"
! grep -Fq "$fixture_secret" "$TEMP/stdout" "$TEMP/stderr"

generated_secret="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-secret-test "$TEMP/.env")"
[[ "$generated_secret" =~ ^[a-f0-9]{64}$ ]]
cat > "$TEMP/.env.secret" <<'ENV'
BETTER_AUTH_SECRET=runtime+secret/with/base64==characters0123456789
ENV
selected_secret="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-secret-test "$TEMP/.env.secret")"
[[ "$selected_secret" == "runtime+secret/with/base64==characters0123456789" ]]
printf 'BETTER_AUTH_SECRET="runtime+secret/with/base64==characters0123456789"\n' > "$TEMP/.env.quoted"
selected_secret="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-secret-test "$TEMP/.env.quoted")"
[[ "$selected_secret" == "runtime+secret/with/base64==characters0123456789" ]]
export BETTER_AUTH_SECRET="$generated_secret"
BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --rewrite-test "$TEMP/.env" "$TEMP/.env.generated"
selected_secret="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-secret-test "$TEMP/.env.generated")"
[[ "$selected_secret" == "$generated_secret" ]]
export BETTER_AUTH_SECRET="$fixture_secret"
unset generated_secret selected_secret

for invalid_secret in \
  change_me replace_with_long_random_secret replace_with_strong_database_password \
  replace_with_at_least_32_random_characters bodycast-local-development-only-secret-change-me \
  bodycast-ci-only-auth-secret-not-for-deployment integration-test-secret \
  fixture-better-auth-secret-0123456789 fixture-ios-shortcut-secret \
  isolated-test-shortcut-key-000000 isolated-auth-test-secret-with-32-characters \
  isolated-work-interval-auth-secret-with-32-characters a-long-test-secret a-long-model-test-secret; do
  printf 'BETTER_AUTH_SECRET=%s\n' "$invalid_secret" > "$TEMP/.env.placeholder"
  selected_secret="$(BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --select-secret-test "$TEMP/.env.placeholder")"
  [[ "$selected_secret" =~ ^[a-f0-9]{64}$ && "$selected_secret" != "$invalid_secret" ]]
done

cat >> "$TEMP/.env" <<'ENV'
AUTH_TRUSTED_ORIGINS=https://duplicate.example.test
ENV
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --rewrite-test "$TEMP/.env" "$TEMP/duplicate.next" > "$TEMP/duplicate.stdout" 2> "$TEMP/duplicate.stderr"; then
  echo "Duplicate managed runtime variables must fail closed." >&2
  exit 1
fi
grep -q 'Duplicate managed runtime variable: AUTH_TRUSTED_ORIGINS' "$TEMP/duplicate.stderr"
grep -Fxq 'AUTH_TRUSTED_ORIGINS=https://duplicate.example.test' "$TEMP/.env"

grep -Fq 'environment: production' "$WORKFLOW"
grep -Fq "github.actor_id == '126446430'" "$WORKFLOW"
grep -Fq 'SSH_HOST_FINGERPRINT' "$WORKFLOW"
grep -Fq 'DEPLOY_PATH" == "/srv/bodycast"' "$WORKFLOW"
grep -Fq 'BODYCAST_RELEASE_LOCK_SHA256' "$WORKFLOW"
grep -Fq 'BODYCAST_RELEASE_MARKER_SHA256' "$WORKFLOW"
grep -Fq 'BODYCAST_SCHEMA_HANDOFF_SHA256' "$WORKFLOW"
grep -Fq 'BODYCAST_APP_CAPABILITIES_SHA256' "$WORKFLOW"
grep -Fq 'BODYCAST_RELEASE_MARKER_B64' "$WORKFLOW"
grep -Fq 'BODYCAST_PROD_COMPOSE_B64' "$WORKFLOW"
grep -Fq 'BODYCAST_MIGRATION_MANIFESTS_SHA256' "$WORKFLOW"
grep -Fq 'BODYCAST_PROD_COMPOSE_SHA256' "$WORKFLOW"
grep -Fq 'auth_config_failure_stage' "$WORKFLOW"
grep -Fq 'Protected remote configuration failure stage:' "$WORKFLOW"
grep -Fq 'FAILURE_STAGE=preflight' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=input_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=checkout_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=release_lock_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=release_lock_revalidation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=release_marker_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=schema_handoff_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=app_capabilities_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=production_compose_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=deploy_key_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=remote_main_verification' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=runtime_env_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=live_container_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=public_endpoint_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=proxy_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=runtime_env_content_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=candidate_compose_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=candidate_validation' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=atomic_update' "$SCRIPT"
grep -Fq 'FAILURE_STAGE=post_commit_validation' "$SCRIPT"
grep -Fq 'BREVO_API_KEY' "$WORKFLOW"
! grep -Fq 'BODYCAST_AUTH_CONFIG_TEST_ONLY' "$WORKFLOW"
grep -Fq 'production-release-lock.sh' "$SCRIPT"
grep -Fq 'verify_pinned_release_file' "$SCRIPT"
grep -Fq 'stage_release_helper_package "$RELEASE_HELPER_DIR"' "$SCRIPT"
grep -Fq 'source "$RELEASE_HELPER_DIR/production-release-marker.sh"' "$SCRIPT"
grep -Fq 'current_app_ready_marker_matches "$APP_RELEASE_SHA"' "$SCRIPT"
grep -Fq 'assert_bodycast_release_marker_matches "$RELEASE_MARKER_SHA" "app-ready" "$RELEASE_MARKER_DIGEST"' "$SCRIPT"
grep -Fq 'verify_pinned_release_file "$RELEASE_HELPER_DIR/docker-compose.prod.yml" "$PROD_COMPOSE_SHA256"' "$SCRIPT"
grep -Fq 'verify_pinned_release_file "$RELEASE_HELPER_DIR/production-schema-deploy-handoff.mjs" "$SCHEMA_HANDOFF_SHA256"' "$SCRIPT"
grep -Fq 'verify_pinned_release_file "$RELEASE_HELPER_DIR/production-app-capabilities.mjs" "$APP_CAPABILITIES_SHA256"' "$SCRIPT"
grep -Fq 'cd -- "$DEPLOY_PATH"' "$SCRIPT"
[[ "$(grep -Fc 'verify_pinned_release_file "$DEPLOY_PATH/scripts/production-release-lock.sh"' "$SCRIPT")" == 2 ]]
trusted_validator_sha="$(sha256sum "$ROOT/scripts/production-schema-deploy-handoff.mjs" | awk '{print $1}')"
printf '%s\n' 'process.exitCode = 77;' > "$TEMP/stale-schema-validator.mjs"
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --verify-pinned-file-test "$TEMP/stale-schema-validator.mjs" "$trusted_validator_sha" "schema handoff validator" > "$TEMP/stale.stdout" 2> "$TEMP/stale.stderr"; then
  echo "A stale schema marker validator must be rejected before execution." >&2
  exit 1
fi
grep -Fq 'differs from exact main' "$TEMP/stale.stderr"
mkdir "$TEMP/stale-production-checkout" "$TEMP/current-main-helper-stage"
printf '%s\n' '# stale production marker helper fixture' > "$TEMP/stale-production-checkout/production-release-marker.sh"
stale_production_helper_digest="$(sha256sum "$TEMP/stale-production-checkout/production-release-marker.sh" | awk '{print $1}')"
current_marker_digest="$(sha256sum "$ROOT/scripts/production-release-marker.sh" | awk '{print $1}')"
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --verify-pinned-file-test \
  "$TEMP/stale-production-checkout/production-release-marker.sh" "$current_marker_digest" marker \
  > "$TEMP/stale-production.stdout" 2> "$TEMP/stale-production.stderr"; then
  echo "A stale production checkout marker helper must fail exact-main validation." >&2
  exit 1
fi
grep -Fq 'differs from exact main' "$TEMP/stale-production.stderr"
current_schema_digest="$(sha256sum "$ROOT/scripts/production-schema-deploy-handoff.mjs" | awk '{print $1}')"
current_capabilities_digest="$(sha256sum "$ROOT/scripts/production-app-capabilities.mjs" | awk '{print $1}')"
current_manifests_digest="$(sha256sum "$ROOT/scripts/production-migration-manifests.mjs" | awk '{print $1}')"
current_compose_digest="$(sha256sum "$ROOT/docker-compose.prod.yml" | awk '{print $1}')"
BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --stage-release-helper-test \
  "$TEMP/current-main-helper-stage" "$current_marker_digest" "$current_schema_digest" \
  "$current_capabilities_digest" "$current_manifests_digest" \
  "$ROOT/scripts/production-release-marker.sh" "$ROOT/scripts/production-schema-deploy-handoff.mjs" \
  "$ROOT/scripts/production-app-capabilities.mjs" "$ROOT/scripts/production-migration-manifests.mjs"
[[ "$(sha256sum "$TEMP/stale-production-checkout/production-release-marker.sh" | awk '{print $1}')" == "$stale_production_helper_digest" ]]
cmp -s "$ROOT/scripts/production-release-marker.sh" "$TEMP/current-main-helper-stage/production-release-marker.sh"
cmp -s "$ROOT/scripts/production-schema-deploy-handoff.mjs" "$TEMP/current-main-helper-stage/production-schema-deploy-handoff.mjs"
cmp -s "$ROOT/scripts/production-app-capabilities.mjs" "$TEMP/current-main-helper-stage/production-app-capabilities.mjs"
cmp -s "$ROOT/scripts/production-migration-manifests.mjs" "$TEMP/current-main-helper-stage/production-migration-manifests.mjs"
[[ "$(sha256sum "$TEMP/current-main-helper-stage/production-release-marker.sh" | awk '{print $1}')" == "$current_marker_digest" ]]
[[ "$(sha256sum "$ROOT/scripts/production-release-marker.sh" | awk '{print $1}')" == "$current_marker_digest" ]]
BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --stage-compose-test \
  "$TEMP/current-main-compose-stage" "$current_compose_digest" "$ROOT/docker-compose.prod.yml"
cmp -s "$ROOT/docker-compose.prod.yml" "$TEMP/current-main-compose-stage/docker-compose.prod.yml"
printf '%s\n' 'services: {}' > "$TEMP/stale-production-compose.yml"
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --stage-compose-test \
  "$TEMP/stale-main-compose-stage" "$current_compose_digest" "$TEMP/stale-production-compose.yml" \
  > "$TEMP/stale-compose.stdout" 2> "$TEMP/stale-compose.stderr"; then
  echo "A stale Compose document must fail exact-main validation." >&2
  exit 1
fi
grep -Fq 'staged docker-compose.prod.yml helper differs from exact main' "$TEMP/stale-compose.stderr"
[[ ! -e "$TEMP/stale-main-compose-stage/docker-compose.prod.yml" ]]
# Exercise a staged V2 marker from a deployment cwd whose manifest is stale.
# The staged marker validator must resolve its manifest beside its own verified
# helper bytes, not from the production checkout's scripts/ directory.
mkdir -p "$TEMP/remote-checkout/scripts" "$TEMP/fake-git-dir/bodycast-production-release-marker" \
  "$TEMP/test-bin"
printf '%s\n' 'throw new Error("stale checkout manifest must not be used");' \
  > "$TEMP/remote-checkout/scripts/production-migration-manifests.mjs"
cat > "$TEMP/test-bin/git" <<'GIT'
#!/usr/bin/env bash
[[ "$*" == "rev-parse --absolute-git-dir" ]] || exit 2
printf '%s\n' "$BODYCAST_TEST_GIT_DIR"
GIT
chmod 700 "$TEMP/test-bin/git"
cat > "$TEMP/fake-git-dir/bodycast-production-release-marker/marker" <<'MARKER'
schemaVersion=2
manifestId=auth-multiuser-v1
releaseSha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
state=app-ready
workflowRunId=1
workflowRunAttempt=1
authorizationId=1234567890123456
lineageDigest=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
spawnState=started
MARKER
(
  cd "$TEMP/remote-checkout"
  BODYCAST_TEST_GIT_DIR="$TEMP/fake-git-dir" PATH="$TEMP/test-bin:$PATH" \
    bash -c 'source "$1"; read_bodycast_release_marker' _ \
      "$TEMP/current-main-helper-stage/production-release-marker.sh"
)
mkdir "$TEMP/stale-main-helper-stage"
printf '%s\n' '# stale staged helper must fail exact-main hash validation' > "$TEMP/stale-marker.b64-source"
if BODYCAST_AUTH_CONFIG_TEST_ONLY=1 bash "$SCRIPT" --stage-release-helper-test \
    "$TEMP/stale-main-helper-stage" "$current_marker_digest" "$current_schema_digest" \
    "$current_capabilities_digest" "$current_manifests_digest" "$TEMP/stale-marker.b64-source" \
    "$ROOT/scripts/production-schema-deploy-handoff.mjs" "$ROOT/scripts/production-app-capabilities.mjs" \
    "$ROOT/scripts/production-migration-manifests.mjs" > "$TEMP/stale-stage.stdout" 2> "$TEMP/stale-stage.stderr"; then
  echo "A stale staged release marker helper must fail exact-main hash validation." >&2
  exit 1
fi
grep -Fq 'staged production-release-marker.sh helper differs from exact main' "$TEMP/stale-stage.stderr"
[[ ! -e "$TEMP/stale-main-helper-stage/production-release-marker.sh" ]]
validator_check="$(grep -nF 'verify_pinned_release_file "$RELEASE_HELPER_DIR/production-schema-deploy-handoff.mjs"' "$SCRIPT" | cut -d: -f1)"
marker_read="$(grep -nF 'if read_bodycast_release_marker; then' "$SCRIPT" | cut -d: -f1)"
[[ "$validator_check" -lt "$marker_read" ]]
grep -Fq 'DEPLOY_PATH" == "/srv/bodycast"' "$SCRIPT"
grep -Fq 'sha256sum "$BACKUP_FILE"' "$SCRIPT"
grep -Fq 'CANDIDATE_DIGEST' "$SCRIPT"
grep -Fq 'docker compose' "$SCRIPT"
! grep -Eq 'docker (compose )?(up|down|stop|start|restart|rm|run)([[:space:]]|$)' "$SCRIPT"
! grep -Eq 'prisma|psql|ALTER TABLE|DELETE FROM|UPDATE ' "$SCRIPT"
! grep -Fq 'BREVO_API_KEY=' "$WORKFLOW"

node --input-type=module - "$WORKFLOW" "$TEMP/auth-config-parser.mjs" <<'NODE'
import { readFileSync, writeFileSync } from "node:fs";
const workflow = readFileSync(process.argv[2], "utf8").replace(/\r\n/g, "\n");
const marker = 'node --input-type=module - "$REMOTE_OUTPUT" "$SSH_STATUS" <<\'NODE\'\n';
const start = workflow.indexOf(marker);
if (start < 0) throw new Error("Could not find the protected workflow evidence parser.");
const bodyStart = start + marker.length;
const end = workflow.indexOf("\n          NODE", bodyStart);
if (end < 0) throw new Error("Could not find the protected workflow parser terminator.");
const parser = workflow.slice(bodyStart, end).split(/\r?\n/).map((line) => line.replace(/^          /, "")).join("\n");
writeFileSync(process.argv[3], parser);
NODE
printf '%s\n' 'auth_config_failure_stage=release_marker_validation' > "$TEMP/remote-config-stage.out"
if node --input-type=module - "$TEMP/remote-config-stage.out" 1 < "$TEMP/auth-config-parser.mjs" \
  > "$TEMP/parser.stdout" 2> "$TEMP/parser.stderr"; then
  echo "A failed remote run must stay failed while exposing its allowlisted diagnostic stage." >&2
  exit 1
fi
grep -Fxq 'auth_config_failure_stage=release_marker_validation' "$TEMP/parser.stdout"
grep -Fq 'Protected remote configuration failure stage: release_marker_validation.' "$TEMP/parser.stderr"
printf '%s\n' 'auth_config_failure_stage=unexpected_secret' > "$TEMP/remote-config-invalid-stage.out"
if node --input-type=module - "$TEMP/remote-config-invalid-stage.out" 1 < "$TEMP/auth-config-parser.mjs" \
  > "$TEMP/parser-invalid.stdout" 2> "$TEMP/parser-invalid.stderr"; then
  echo "Unallowlisted remote failure stages must fail closed." >&2
  exit 1
fi
grep -Fq 'Remote Auth configuration report was malformed.' "$TEMP/parser-invalid.stderr"

printf 'production Auth runtime configuration regression: PASS\n'
