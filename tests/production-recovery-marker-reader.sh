#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
V2_PATH="$TMP/marker-v2.json"
GIT_DIR_PATH="$TMP/git-meta"
mkdir -m 700 "$GIT_DIR_PATH"
git init --bare --quiet "$GIT_DIR_PATH"
sed -e "s|/var/lib/bodycast/recovery/marker-v2.json|$V2_PATH|g" -e 's/\r$//' \
  "$ROOT/scripts/production-release-marker.sh" > "$TMP/production-release-marker.sh"
cp "$ROOT/scripts/production-migration-manifests.mjs" "$TMP/production-migration-manifests.mjs"
cp "$ROOT/scripts/production-app-capabilities.mjs" "$TMP/production-app-capabilities.mjs"
cp "$ROOT/scripts/production-schema-deploy-handoff.mjs" "$TMP/production-schema-deploy-handoff.mjs"

export GIT_DIR="$GIT_DIR_PATH"
source "$TMP/production-release-marker.sh"
bodycast_prepare_release_marker_directory

status=0
read_bodycast_release_marker || status=$?
[[ "$status" -eq 1 ]] || { echo "Missing markers must be the only absent state." >&2; exit 1; }

printf 'schemaVersion=1\nmanifestId=active-energy-unified-v2\nreleaseSha=%040d\nstate=ddl-started\n' 0 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
read_bodycast_release_marker
[[ "$BODYCAST_MARKER_STATE" == "ddl-started" ]] || { echo "Valid V1 marker was not parsed." >&2; exit 1; }

# Unsupported V1 schema/state is an existing marker failure, never absence.
printf 'schemaVersion=9\nmanifestId=active-energy-unified-v2\nreleaseSha=%040d\nstate=ddl-started\n' 0 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
status=0
read_bodycast_release_marker || status=$?
[[ "$status" -eq 2 ]] || { echo "Unsupported V1 schema was not blocked." >&2; exit 1; }
printf 'schemaVersion=1\nmanifestId=active-energy-unified-v2\nreleaseSha=%040d\nstate=unknown\n' 0 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
status=0
read_bodycast_release_marker || status=$?
[[ "$status" -eq 2 ]] || { echo "Unsupported V1 state was not blocked." >&2; exit 1; }
printf 'schemaVersion=1\nmanifestId=active-energy-unified-v2\nreleaseSha=%040d\nstate=ddl-started\n' 0 \
  > "$BODYCAST_RELEASE_MARKER_PATH"

# Any V2 path existence is blocking before content parsing, even with a valid V1 marker.
for state in ddl-started schema-applied app-ready restore-authorized restore-in-progress restore-verified \
  recovery-authorized rollback-app-ready writers-enabled recovery-complete traffic-open recovery-finalized unknown; do
  printf '{"schemaVersion":2,"state":"%s"}\n' "$state" > "$V2_PATH"
  status=0
  read_bodycast_release_marker || status=$?
  [[ "$status" -eq 2 ]] || { echo "V2 state '$state' did not fail closed." >&2; exit 1; }
done
for content in 'not-json' '{"schemaVersion":999,"state":"future"}' '{"schemaVersion":2,"state":"unknown"}' \
  '{"schemaVersion":2,"state":"restore-authorized","journalGeneration":8}' 'schemaVersion=1'; do
  printf '%s\n' "$content" > "$V2_PATH"
  status=0
  read_bodycast_release_marker || status=$?
  [[ "$status" -eq 2 ]] || { echo "Malformed, future, or legacy V2 marker content was not blocked." >&2; exit 1; }
done

status=0
write_bodycast_release_marker "$(printf '%040d' 1)" app-ready || status=$?
[[ "$status" -eq 2 ]] || { echo "Ordinary V1 writer bypassed an existing V2 marker." >&2; exit 1; }

status=0
clear_bodycast_release_marker || status=$?
[[ "$status" -eq 2 && -f "$BODYCAST_RELEASE_MARKER_PATH" ]] || { echo "Ordinary V1 clear bypassed an existing V2 marker." >&2; exit 1; }

rm "$V2_PATH"
printf 'schemaVersion=2\nmanifestId=unified-v4-republication-v1\nreleaseSha=%040d\nstate=ddl-starting\nworkflowRunId=390001\nworkflowRunAttempt=1\nauthorizationId=authorization-marker-test-12345\nlineageDigest=%064d\nspawnState=not-started\n' 1 2 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
read_bodycast_release_marker
[[ "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 \
  && "$BODYCAST_MARKER_MANIFEST_ID" == "unified-v4-republication-v1" \
  && "$BODYCAST_MARKER_RELEASE_SHA" == "$(printf '%040d' 1)" \
  && "$BODYCAST_MARKER_STATE" == "ddl-starting" \
  && "$BODYCAST_MARKER_WORKFLOW_RUN_ID" == "390001" \
  && "$BODYCAST_MARKER_WORKFLOW_RUN_ATTEMPT" == "1" \
  && "$BODYCAST_MARKER_AUTHORIZATION_ID" == "authorization-marker-test-12345" \
  && "$BODYCAST_MARKER_LINEAGE_DIGEST" == "$(printf '%064d' 2)" \
  && "$BODYCAST_MARKER_SPAWN_STATE" == "not-started" ]] || {
  echo "New V4 migration marker was not parsed and validated exactly." >&2; exit 1;
}
# Model the durable acknowledgement written immediately before Prisma spawn.
printf 'schemaVersion=2\nmanifestId=unified-v4-republication-v1\nreleaseSha=%040d\nstate=ddl-started\nworkflowRunId=390001\nworkflowRunAttempt=1\nauthorizationId=authorization-marker-test-12345\nlineageDigest=%064d\nspawnState=started\n' 1 2 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
read_bodycast_release_marker
write_bodycast_release_marker "$(printf '%040d' 1)" schema-applied
grep -Fxq 'manifestId=unified-v4-republication-v1' "$BODYCAST_RELEASE_MARKER_PATH" || {
  echo "New V4 migration manifest identity was not preserved during marker transition." >&2; exit 1;
}

# Auth multi-user migration handoff must remain readable by the host-side
# validator after Prisma starts and through the normal schema/app-ready states.
printf 'schemaVersion=2\nmanifestId=auth-multiuser-v1\nreleaseSha=%040d\nstate=ddl-starting\nworkflowRunId=390002\nworkflowRunAttempt=1\nauthorizationId=authorization-auth-marker-test\nlineageDigest=%064d\nspawnState=not-started\n' 3 4 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
read_bodycast_release_marker
[[ "$BODYCAST_MARKER_SCHEMA_VERSION" == 2 && "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" \
  && "$BODYCAST_MARKER_STATE" == "ddl-starting" && "$BODYCAST_MARKER_SPAWN_STATE" == "not-started" ]] || {
  echo "Auth pre-spawn marker was not parsed and validated exactly." >&2; exit 1;
}
printf 'schemaVersion=2\nmanifestId=auth-multiuser-v1\nreleaseSha=%040d\nstate=ddl-started\nworkflowRunId=390002\nworkflowRunAttempt=1\nauthorizationId=authorization-auth-marker-test\nlineageDigest=%064d\nspawnState=started\n' 3 4 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
read_bodycast_release_marker
write_bodycast_release_marker "$(printf '%040d' 3)" schema-applied
write_bodycast_release_marker "$(printf '%040d' 3)" app-ready
read_bodycast_release_marker
[[ "$BODYCAST_MARKER_MANIFEST_ID" == "auth-multiuser-v1" && "$BODYCAST_MARKER_STATE" == "app-ready" ]] || {
  echo "Auth migration manifest identity did not survive the host marker lifecycle." >&2; exit 1;
}

printf 'schemaVersion=1\nmanifestId=unified-v4-republication-v1\nreleaseSha=%040d\nstate=ddl-started\n' 1 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
status=0
read_bodycast_release_marker || status=$?
[[ "$status" -eq 2 ]] || { echo "New manifest was incorrectly admitted through a legacy V1 marker." >&2; exit 1; }

printf 'schemaVersion=3\nmanifestId=unified-v4-republication-v1\nmigrationOriginSha=%040d\ndeploySha=%040d\nstate=schema-applied\nworkflowRunId=390001\nworkflowRunAttempt=1\nauthorizationId=authorization-marker-test-12345\nlineageDigest=%064d\nspawnState=started\nsourceMarkerDigest=%064d\ncompatibilityDigest=%064d\n' 1 2 3 4 5 \
  > "$BODYCAST_RELEASE_MARKER_PATH"
status=0
read_bodycast_release_marker 2> "$TMP/v3-marker-validation.stderr" || status=$?
[[ "$status" -eq 2 ]] || { echo "New manifest was incorrectly admitted through a legacy V3 deploy-handoff marker." >&2; exit 1; }
grep -Fq 'Production schema deploy handoff marker is not recognized.' "$TMP/v3-marker-validation.stderr"
grep -Fq 'schema deploy handoff marker provenance is not admitted' "$TMP/v3-marker-validation.stderr"
! grep -Fq 'ERR_MODULE_NOT_FOUND' "$TMP/v3-marker-validation.stderr"

rm "$BODYCAST_RELEASE_MARKER_PATH"
ln -s "$TMP/missing-target" "$V2_PATH"
status=0
read_bodycast_release_marker || status=$?
[[ "$status" -eq 2 ]] || { echo "Symlink V2 marker did not fail closed." >&2; exit 1; }

echo "Production recovery marker reader fail-closed checks passed."
