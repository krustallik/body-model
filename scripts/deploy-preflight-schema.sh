#!/usr/bin/env bash
# Non-destructive production schema compatibility preflight.
# Blocks ordinary deploy when Prisma migrations are pending.
# Never runs prisma migrate deploy / reset, replay, or activation.
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

readonly COMPOSE_FILE="docker-compose.prod.yml"
readonly DB_CONTAINER="bodycast-db-prod"
readonly EXPECTED_PRODUCTION_DB_IDENTITY="${BODYCAST_EXPECTED_PRODUCTION_DB_IDENTITY:-}"
source "$ROOT_DIR/scripts/production-db-identity.sh"

compose() {
  docker compose -f "$COMPOSE_FILE" "$@"
}

if ! db_status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$DB_CONTAINER")"; then
  echo "BLOCKED: existing production database container is unavailable; schema preflight will not start it." >&2
  exit 2
fi
[[ "$db_status" == "healthy" ]] || {
  echo "BLOCKED: existing production database is not healthy (state: ${db_status}); schema preflight will not start it." >&2
  exit 2
}

if [[ -n "${BODYCAST_MIGRATOR_IMAGE:-}" ]]; then
  [[ "${DEPLOY_SHA:-}" =~ ^[a-f0-9]{40}$ ]] || {
    echo "BLOCKED: exact-SHA schema preflight requires a full lowercase release SHA." >&2
    exit 2
  }
  readonly DEPLOY_SHA
  readonly CI_MIGRATOR_IMAGE="bodycast-migrator:$DEPLOY_SHA"
  [[ "$BODYCAST_MIGRATOR_IMAGE" == "$CI_MIGRATOR_IMAGE" ]] || {
    echo "BLOCKED: schema preflight was given a migrator image for a different release SHA." >&2
    exit 2
  }
  CI_MIGRATOR_RELEASE_SHA="$(docker image inspect --format '{{ index .Config.Labels "org.bodycast.release-sha" }}' "$CI_MIGRATOR_IMAGE")" || {
    echo "BLOCKED: the exact-SHA CI migrator image is unavailable." >&2
    exit 2
  }
  [[ "$CI_MIGRATOR_RELEASE_SHA" == "$DEPLOY_SHA" ]] || {
    echo "BLOCKED: the CI migrator image label differs from the requested deployment SHA." >&2
    exit 2
  }
else
  compose --profile tools build migrate
fi

if [[ -n "$EXPECTED_PRODUCTION_DB_IDENTITY" ]]; then
  bodycast_assert_production_db_identity_unchanged "$EXPECTED_PRODUCTION_DB_IDENTITY"
  bodycast_assert_prisma_database_identity_matches "$EXPECTED_PRODUCTION_DB_IDENTITY"
fi

status_log="$(mktemp)"
set +e
compose --profile tools run --rm --no-deps --entrypoint npx migrate prisma migrate status >"$status_log" 2>&1
status_code=$?
set -e
cat "$status_log"

if grep -Eqi 'Following migration|have not yet been applied|Database schema is not empty|drift detected|The following migration' "$status_log"; then
  echo "BLOCKED: production schema is not compatible with this application revision." >&2
  echo "Ordinary automatic deployment does not run prisma migrate deploy." >&2
  echo "Pending migration identifiers appear in the status output above." >&2
  echo "Authorize a separate production migration procedure before releasing this commit." >&2
  rm -f "$status_log"
  exit 2
fi

if [[ "$status_code" -ne 0 ]]; then
  echo "BLOCKED: unable to verify production schema compatibility (prisma migrate status exited ${status_code})." >&2
  rm -f "$status_log"
  exit 2
fi

if ! grep -Eqi 'Database schema is up to date' "$status_log"; then
  echo "BLOCKED: prisma migrate status did not confirm an up-to-date schema." >&2
  rm -f "$status_log"
  exit 2
fi

: >"$status_log"
set +e
compose --profile tools run --rm --no-deps --entrypoint npx migrate prisma migrate diff \
  --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma \
  --exit-code >"$status_log" 2>&1
schema_diff_code=$?
set -e
cat "$status_log"

if [[ "$schema_diff_code" -ne 0 ]]; then
  echo "BLOCKED: the live PostgreSQL schema differs from this checkout's Prisma data model, or schema compatibility could not be verified (prisma migrate diff exited ${schema_diff_code})." >&2
  rm -f "$status_log"
  exit 2
fi

rm -f "$status_log"
echo "Schema preflight OK: migration history is current and the live PostgreSQL schema matches this checkout's Prisma data model."
