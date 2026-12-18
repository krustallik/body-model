#!/usr/bin/env bash
# Protected final migration guard. Only the owner-gated workflow invokes this fixed script.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
cd "$ROOT_DIR"

readonly COMPOSE_FILE="docker-compose.prod.yml"
readonly DB_CONTAINER="bodycast-db-prod"
readonly CANONICAL_URL="https://github.com/krustallik/body-model.git"
readonly MANIFEST_ID="$BODYCAST_MIGRATION_MANIFEST_ID"
readonly REQUESTED_MODE="${BODYCAST_MIGRATION_EXECUTION_MODE:-maintenance}"
case "$REQUESTED_MODE" in
  maintenance)
    readonly SIGNED_EXECUTION_MODE="maintenance"
    export BODYCAST_ONLINE_INBODY_EXPANSION=0
    ;;
  online-inbody-expansion)
    [[ "$MANIFEST_ID" == "training-session-context-v1" ]] \
      || { echo "Production migration blocked: online-inbody-expansion is restricted to training-session-context-v1." >&2; exit 1; }
    readonly SIGNED_EXECUTION_MODE="online-expansion"
    export BODYCAST_ONLINE_INBODY_EXPANSION=1
    ;;
  *) echo "Production migration blocked: unsupported migration execution mode." >&2; exit 1 ;;
esac
PRESERVED_APP_ISOLATION=0
if [[ "$MANIFEST_ID" == "training-session-context-v1" && "$REQUESTED_MODE" == "maintenance" ]]; then PRESERVED_APP_ISOLATION=1; fi
readonly RELEASE_SHA="$RELEASE_SHA"
readonly CONTEXT_DIR="$BODYCAST_MIGRATION_CONTEXT_DIR"
readonly APP_HOST="${APP_HOST:?APP_HOST is required for the maintenance topology gate}"
readonly CADDY_ROUTES_PATH="${CADDY_ROUTES_PATH:?CADDY_ROUTES_PATH is required for the maintenance topology gate}"
export APP_HOST CADDY_ROUTES_PATH
source "$ROOT_DIR/scripts/production-release-marker.sh"
source "$ROOT_DIR/scripts/production-release-lock.sh"

fail() { echo "Production migration blocked: $*" >&2; exit 1; }

[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "RELEASE_SHA must be a full lowercase commit SHA."
[[ "$BODYCAST_AUTHORIZATION_WORKFLOW_ID" =~ ^[1-9][0-9]*$ \
  && "$BODYCAST_AUTHORIZATION_RUN_ID" =~ ^[1-9][0-9]*$ \
  && "$BODYCAST_AUTHORIZATION_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || fail "current authorization workflow identity is required."
[[ "$CONTEXT_DIR" == /* && -d "$CONTEXT_DIR" && ! -L "$CONTEXT_DIR" ]] || fail "a private absolute migration context directory is required."
for name in authorization-envelope.json preflight-result.json preflight-evidence.json restore-result.json artifact-metadata.json; do
  [[ -f "$CONTEXT_DIR/$name" && ! -L "$CONTEXT_DIR/$name" ]] || fail "required signed context file is missing or a symlink: $name"
done

node --input-type=module - "$CONTEXT_DIR/preflight-result.json" "$SIGNED_EXECUTION_MODE" "$ROOT_DIR/scripts/production-migration-authorization.mjs" <<'NODE' \
  || fail "the reviewed online-expansion migration set requires online expansion mode."
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [reportPath, executionMode, authorizationModule] = process.argv.slice(2);
const { INBODY_ONLINE_EXPANSION_MIGRATIONS } = await import(pathToFileURL(authorizationModule).href);
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const exactOnlinePending = report?.manifestId === "training-session-context-v1"
  && JSON.stringify([...(report?.pending ?? [])].sort()) === JSON.stringify(INBODY_ONLINE_EXPANSION_MIGRATIONS);
if (exactOnlinePending && executionMode !== "online-expansion") {
  throw new Error("The reviewed online-expansion migration set cannot execute in maintenance mode.");
}
NODE

bodycast_acquire_production_release_lock

[[ "$(git rev-parse --show-toplevel)" == "$ROOT_DIR" ]] || fail "repository root does not match the deployment checkout."
[[ "$(git rev-parse HEAD)" == "$RELEASE_SHA" ]] || fail "deployment checkout does not equal the authorized release SHA."
[[ -z "$(git status --porcelain=v1 --untracked-files=all)" ]] || fail "deployment checkout is not clean."
marker_status=1
if read_bodycast_release_marker; then
  marker_status=0
else
  marker_status=$?
fi
SOURCE_MARKER_DIGEST=""
if [[ "$marker_status" -eq 0 ]]; then
  if [[ "$MANIFEST_ID" == "training-session-context-v1" \
    && "$BODYCAST_MARKER_SCHEMA_VERSION" == "2" \
    && "$BODYCAST_MARKER_MANIFEST_ID" == "glossary-import-v1" \
    && "$BODYCAST_MARKER_RELEASE_SHA" == "213752fe3e09aed75a5d67b8d9eb23622eeb1302" \
    && "$BODYCAST_MARKER_STATE" == "schema-applied" ]]; then
    node --input-type=module - "$CONTEXT_DIR/preflight-result.json" "$BODYCAST_MARKER_FILE_PATH" <<'NODE' \
      || fail "the live glossary marker is not the exact signed Training preflight source."
import { readFileSync } from "node:fs";
import { validateGlossaryMigrationSourceMarker } from "./scripts/production-release-marker.mjs";
const [preflightPath, markerPath] = process.argv.slice(2);
const preflight = JSON.parse(readFileSync(preflightPath, "utf8"));
const witness = preflight.sourceReleaseMarker;
if (!witness || witness.schemaVersion !== 2 || witness.manifestId !== "glossary-import-v1") {
  throw new Error("Training preflight does not carry the glossary source-marker witness.");
}
const current = validateGlossaryMigrationSourceMarker(readFileSync(markerPath, "utf8"));
for (const key of ["schemaVersion", "manifestId", "releaseSha", "state", "workflowRunId", "workflowRunAttempt",
  "authorizationId", "lineageDigest", "spawnState", "digest"]) {
  if (current[key] !== witness[key]) throw new Error("Live glossary marker differs from the signed preflight witness.");
}
NODE
    SOURCE_MARKER_DIGEST="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sourceReleaseMarker.digest' "$CONTEXT_DIR/preflight-result.json")"
    [[ "$SOURCE_MARKER_DIGEST" == "$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')" ]] \
      || fail "the glossary predecessor marker digest differs from signed preflight evidence."
  elif [[ "$MANIFEST_ID" == "training-session-context-v1" \
    && "$BODYCAST_MARKER_SCHEMA_VERSION" == "3" \
    && ( "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" \
      || "$BODYCAST_MARKER_MANIFEST_ID" == "training-session-context-v1" ) \
    && "$BODYCAST_MARKER_STATE" == "app-ready" ]]; then
    node --input-type=module - "$CONTEXT_DIR/preflight-result.json" "$BODYCAST_MARKER_FILE_PATH" "$ROOT_DIR" <<'NODE' \
      || fail "the app-ready predecessor marker is not the exact signed Training preflight source."
import { readFileSync } from "node:fs";
import { validateTrainingMigrationSourceMarkerForHandoff } from "./scripts/production-schema-deploy-handoff.mjs";
const [preflightPath, markerPath, repositoryPath] = process.argv.slice(2);
const preflight = JSON.parse(readFileSync(preflightPath, "utf8"));
const witness = preflight.sourceReleaseMarker;
if (!witness || preflight.manifestId !== "training-session-context-v1") throw new Error("Training preflight marker witness is missing.");
const current = validateTrainingMigrationSourceMarkerForHandoff(readFileSync(markerPath, "utf8"), {
  liveAppSha: witness.liveAppSha, repositoryPath,
});
if (current === null) process.exit(0);
const currentWitness = { ...current, liveAppSha: witness.liveAppSha };
if (JSON.stringify(currentWitness) !== JSON.stringify(witness)) throw new Error("Current app-ready marker differs from the signed preflight witness.");
NODE
    SOURCE_MARKER_DIGEST="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).sourceReleaseMarker?.digest ?? ""' "$CONTEXT_DIR/preflight-result.json")"
    if [[ -n "$SOURCE_MARKER_DIGEST" ]]; then
      [[ "$SOURCE_MARKER_DIGEST" == "$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')" ]] \
        || fail "the app-ready predecessor marker digest differs from the signed preflight source."
    fi
  else
    fail "an existing production marker is not the verified live app-ready predecessor or supported glossary source for this Training migration."
  fi
elif [[ "$marker_status" -ne 1 ]]; then
  fail "production release marker state is unknown; migration is blocked."
fi

# Fetch canonical main into a dedicated ref without changing the mutable origin remote.
GIT_TERMINAL_PROMPT=0 git -c "remote.bodycast-canonical.url=$CANONICAL_URL" \
  fetch --no-tags --prune bodycast-canonical +refs/heads/main:refs/remotes/bodycast-canonical/main
CANONICAL_MAIN_SHA="$(git rev-parse --verify 'refs/remotes/bodycast-canonical/main^{commit}')"
[[ "$CANONICAL_MAIN_SHA" == "$RELEASE_SHA" ]] || fail "release SHA is no longer the canonical repository main tip."

compose() { docker compose -f "$COMPOSE_FILE" "$@"; }
db_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$DB_CONTAINER")" \
  || fail "existing production PostgreSQL is unavailable; migration will not start it."
[[ "$db_status" == "healthy" ]] || fail "existing production PostgreSQL is not healthy; migration will not start it."
readonly CI_MIGRATOR_IMAGE="bodycast-migrator:$RELEASE_SHA"
CI_MIGRATOR_RELEASE_SHA="$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "$CI_MIGRATOR_IMAGE")" \
  || fail "the exact-SHA CI migrator image is unavailable."
readonly CI_MIGRATOR_RELEASE_SHA
[[ "$CI_MIGRATOR_RELEASE_SHA" == "$RELEASE_SHA" ]] \
  || fail "the loaded CI migrator image is not labelled for the authorized release SHA."
export BODYCAST_MIGRATOR_IMAGE="$CI_MIGRATOR_IMAGE"

# Refresh read-only database and topology evidence immediately before final authorization.
BODYCAST_PRESERVED_APP_ISOLATION="$PRESERVED_APP_ISOLATION" BODYCAST_DB_PREFLIGHT_MANIFEST="$MANIFEST_ID" \
  bash "$ROOT_DIR/scripts/production-db-target.sh" --preflight "$DB_CONTAINER" \
  > "$CONTEXT_DIR/live-report.json"

# Complete slow read-only checks before taking the final freshness-bound writer
# drain; otherwise these fingerprints can age out its 30-second evidence window.
GUARD_RECEIPT="$CONTEXT_DIR/final-guard-receipt.json"
AUTH_SOURCE_DATA_FINGERPRINT=""
AUTH_SOURCE_GUARD_ARGS=()
if [[ "$MANIFEST_ID" == "auth-multiuser-v1" ]]; then
  AUTH_SOURCE_DATA_FINGERPRINT="$(bash "$ROOT_DIR/scripts/production-db-data-fingerprint.sh" \
    --production-container "$DB_CONTAINER" --auth-multiuser-source-inputs)" \
    || fail "Could not capture the pre-DDL Auth source-input fingerprint."
  [[ "$AUTH_SOURCE_DATA_FINGERPRINT" =~ ^[a-f0-9]{64}$ ]] \
    || fail "Pre-DDL Auth source-input fingerprint is malformed."
  AUTH_SOURCE_GUARD_ARGS=(--env "BODYCAST_AUTH_SOURCE_DATA_FINGERPRINT=$AUTH_SOURCE_DATA_FINGERPRINT")
fi
# The online mode keeps the current app serving and relies on the signed,
# freshness-bound final topology report; maintenance retains its writer drain.
if [[ "$REQUESTED_MODE" == "maintenance" ]]; then
  if [[ "$PRESERVED_APP_ISOLATION" == "1" ]]; then
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert-preserved-app-isolated
  else
    bash "$ROOT_DIR/scripts/production-writer-drain.sh" --assert
  fi
fi
BODYCAST_PRESERVED_APP_ISOLATION="$PRESERVED_APP_ISOLATION" BODYCAST_DB_PREFLIGHT_MANIFEST="$MANIFEST_ID" \
  bash "$ROOT_DIR/scripts/production-db-target.sh" --preflight "$DB_CONTAINER" \
  > "$CONTEXT_DIR/live-report-final.json"
[[ ! -e "$GUARD_RECEIPT" && ! -L "$GUARD_RECEIPT" ]] || fail "a final guard receipt already exists in the private context."
compose --profile tools run --rm --no-deps \
  --user "$(id -u):$(id -g)" \
  --volume "$CONTEXT_DIR:/run/bodycast:ro" \
  "${AUTH_SOURCE_GUARD_ARGS[@]}" \
  --env "BODYCAST_MIGRATION_EXECUTION_MODE=$SIGNED_EXECUTION_MODE" \
  --entrypoint node migrate /app/scripts/production-migration-final-guard.mjs \
  --before-ddl \
  --envelope /run/bodycast/authorization-envelope.json \
  --preflight /run/bodycast/preflight-result.json \
  --evidence /run/bodycast/preflight-evidence.json \
  --restore /run/bodycast/restore-result.json \
  --artifact /run/bodycast/artifact-metadata.json \
  --live-report /run/bodycast/live-report-final.json \
  --main-sha "$CANONICAL_MAIN_SHA" \
  --release-sha "$RELEASE_SHA" \
  --manifest "$MANIFEST_ID" \
  --current-workflow-id "$BODYCAST_AUTHORIZATION_WORKFLOW_ID" \
  --current-workflow-run-id "$BODYCAST_AUTHORIZATION_RUN_ID" \
  --current-workflow-run-attempt "$BODYCAST_AUTHORIZATION_RUN_ATTEMPT" \
  --keys /app/scripts/production-migration-verification-keys.json \
  --repository /app \
  > "$GUARD_RECEIPT"
chmod 600 "$GUARD_RECEIPT"

# Reconfirm the exact canonical main tip after all read-only DB, drain, restore,
# and authorization gates, immediately before any durable DDL-marker transition.
GIT_TERMINAL_PROMPT=0 git -c "remote.bodycast-canonical.url=$CANONICAL_URL" \
  fetch --no-tags bodycast-canonical +refs/heads/main:refs/remotes/bodycast-canonical/main
CANONICAL_MAIN_SHA="$(git rev-parse --verify 'refs/remotes/bodycast-canonical/main^{commit}')"
[[ "$CANONICAL_MAIN_SHA" == "$RELEASE_SHA" ]] || fail "canonical main moved after the final DB identity/writer-drain guard."

# The wrapper makes the last PostgreSQL identity/transaction observation, then
# durably publishes ddl-starting before it attempts to create Prisma. The
# validated live app-ready predecessor may be atomically replaced by the wrapper.
bodycast_prepare_release_marker_directory
compose --profile tools run --rm --no-deps \
  --user "$(id -u):$(id -g)" \
  --volume "$CONTEXT_DIR:/run/bodycast:ro" \
  --volume "$BODYCAST_RELEASE_MARKER_DIRECTORY:/run/bodycast-release-marker:rw" \
  --env "BODYCAST_RELEASE_SHA=$RELEASE_SHA" \
  --env "BODYCAST_CANONICAL_MAIN_SHA=$CANONICAL_MAIN_SHA" \
  --env "BODYCAST_AUTHORIZATION_WORKFLOW_ID=$BODYCAST_AUTHORIZATION_WORKFLOW_ID" \
  --env "BODYCAST_AUTHORIZATION_RUN_ID=$BODYCAST_AUTHORIZATION_RUN_ID" \
  --env "BODYCAST_AUTHORIZATION_RUN_ATTEMPT=$BODYCAST_AUTHORIZATION_RUN_ATTEMPT" \
  --env "BODYCAST_MIGRATION_EXECUTION_MODE=$SIGNED_EXECUTION_MODE" \
  --env BODYCAST_RELEASE_MARKER_DIRECTORY=/run/bodycast-release-marker \
  --env BODYCAST_FINAL_GUARD_RECEIPT=/run/bodycast/final-guard-receipt.json \
  --env BODYCAST_AUTHORIZATION_ENVELOPE=/run/bodycast/authorization-envelope.json \
  --env BODYCAST_VERIFICATION_KEYS=/app/scripts/production-migration-verification-keys.json \
  --entrypoint node migrate /app/scripts/run-prisma-migrate-with-lock-timeout.mjs

read_bodycast_release_marker || fail "the guarded Prisma handoff did not leave a valid durable marker."
[[ "$BODYCAST_MARKER_RELEASE_SHA" == "$RELEASE_SHA" && "$BODYCAST_MARKER_STATE" == "ddl-started" \
  && "$BODYCAST_MARKER_SPAWN_STATE" == "started" ]] || fail "Prisma returned without an acknowledged durable spawn marker; maintenance remains active."

# The postflight is read-only and must match the rehearsed encrypted-backup restore.
BODYCAST_PRESERVED_APP_ISOLATION="$PRESERVED_APP_ISOLATION" BODYCAST_DB_PREFLIGHT_MANIFEST="$MANIFEST_ID" \
  bash "$ROOT_DIR/scripts/production-db-target.sh" --preflight "$DB_CONTAINER" \
  > "$CONTEXT_DIR/live-report-postflight.json"
AUTH_SOURCE_GUARD_ARGS=()
if [[ "$MANIFEST_ID" == "auth-multiuser-v1" ]]; then
  AUTH_SOURCE_DATA_FINGERPRINT="$(bash "$ROOT_DIR/scripts/production-db-data-fingerprint.sh" \
    --production-container "$DB_CONTAINER" --auth-multiuser-source-inputs)" \
    || fail "Could not capture the post-DDL Auth source-input fingerprint."
  [[ "$AUTH_SOURCE_DATA_FINGERPRINT" =~ ^[a-f0-9]{64}$ ]] \
    || fail "Post-DDL Auth source-input fingerprint is malformed."
  AUTH_SOURCE_GUARD_ARGS=(--env "BODYCAST_AUTH_SOURCE_DATA_FINGERPRINT=$AUTH_SOURCE_DATA_FINGERPRINT")
fi
compose --profile tools run --rm --no-deps \
  --user "$(id -u):$(id -g)" \
  --volume "$CONTEXT_DIR:/run/bodycast:ro" \
  "${AUTH_SOURCE_GUARD_ARGS[@]}" \
  --entrypoint node migrate /app/scripts/production-migration-final-guard.mjs \
  --after-ddl \
  --report /run/bodycast/live-report-postflight.json \
  --restore /run/bodycast/restore-result.json \
  --preflight /run/bodycast/preflight-result.json \
  --manifest "$MANIFEST_ID" \
  --repository /app \
  > "$CONTEXT_DIR/postflight-result.json"
if [[ "$MANIFEST_ID" == "auth-multiuser-v1" ]]; then
  echo "Post-DDL Auth source-input projection matches the isolated migration rehearsal."
fi
# Glossary data import (manifest glossary-import-v1): the file is verified against the SHA-256 pinned for this manifest
# before it runs, and the whole replacement is one transaction. Its DO block asserts the reviewed counts, so a differing
# table rolls the import back and leaves the marker at ddl-started for the operator.
if [[ "$MANIFEST_ID" == "glossary-import-v1" ]]; then
  readonly GLOSSARY_IMPORT_SQL_SHA256="98e17e6ce0266c60d4f83a9ab039e4ae5348e17a7e3c52b9da17942bdc119e70"
  GLOSSARY_GZ="$CONTEXT_DIR/glossary-import-v1.sql.gz"
  GLOSSARY_SQL="$CONTEXT_DIR/glossary-import-v1.sql"
  [[ -f "$GLOSSARY_GZ" && ! -L "$GLOSSARY_GZ" ]] || fail "the glossary import file is missing from the private context."
  gzip -dc "$GLOSSARY_GZ" > "$GLOSSARY_SQL"
  chmod 600 "$GLOSSARY_SQL"
  [[ "$(sha256sum "$GLOSSARY_SQL" | cut -d' ' -f1)" == "$GLOSSARY_IMPORT_SQL_SHA256" ]] \
    || fail "the glossary import file does not match the pinned SHA-256."
  docker exec -i "$DB_CONTAINER" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$GLOSSARY_SQL" \
    || fail "the glossary import transaction failed and was rolled back."
  rm -f "$GLOSSARY_SQL"
  echo "Glossary import committed: counts match the reviewed dry run."
fi

write_bodycast_release_marker "$RELEASE_SHA" schema-applied
if [[ "$REQUESTED_MODE" == "online-inbody-expansion" ]]; then
  echo "Reviewed additive InBody migration completed and read-only postflight passed; the prior app remained serving."
else
  echo "Reviewed migrations completed and read-only postflight passed; production remains in maintenance until exact-SHA non-serving deploy and V3/V4 gates pass."
fi
