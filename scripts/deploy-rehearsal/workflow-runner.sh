set -Eeuo pipefail
[[ "$CI_RUN_ID" =~ ^[1-9][0-9]*$ && "$CI_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ \
  && "$BASE_CI_RUN_ID" =~ ^[1-9][0-9]*$ && "$BASE_CI_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ \
  && "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ && "$BASE_SHA" =~ ^[0-9a-f]{40}$ ]] || {
  echo "::error::Rehearsal artifact identity is malformed."; exit 1;
}

ARTIFACT_URLS="$(node --input-type=module <<'NODE'
const token = process.env.GH_TOKEN;
const repository = "krustallik/body-model";
const candidateSha = process.env.DEPLOY_SHA;
const baseSha = process.env.BASE_SHA;
const ciRunId = process.env.CI_RUN_ID;
const ciAttempt = process.env.CI_RUN_ATTEMPT;
const baseCiRunId = process.env.BASE_CI_RUN_ID;
const baseCiAttempt = process.env.BASE_CI_RUN_ATTEMPT;
if (!token) throw new Error("GitHub Actions read token is unavailable.");

async function api(path, redirect = "error") {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
    redirect,
    signal: AbortSignal.timeout(15000),
  });
  return response;
}

function verifyArtifact(artifact, { id, name, runId, sha }) {
  if (!artifact || artifact.id !== Number(id) || artifact.name !== name || artifact.expired !== false
      || artifact.size_in_bytes < 1000000
      || !/^sha256:[0-9a-f]{64}$/.test(artifact.digest)
      || artifact.workflow_run?.id !== Number(runId) || artifact.workflow_run?.head_sha !== sha) {
    throw new Error(`The exact ${name} workflow artifact is missing or has an unexpected identity.`);
  }
  return artifact;
}

const candidateName = `bodycast-app-${candidateSha}-${ciAttempt}`;
const candidateListResponse = await api(`/actions/runs/${ciRunId}/artifacts?per_page=100`);
if (!candidateListResponse.ok) throw new Error(`Could not inspect exact-SHA CI artifacts (${candidateListResponse.status}).`);
const candidateList = await candidateListResponse.json();
const matching = candidateList.artifacts?.filter((artifact) => artifact.name === candidateName) ?? [];
if (matching.length !== 1) throw new Error("The exact candidate CI image artifact is missing or ambiguous.");
const candidate = verifyArtifact(matching[0], {
  id: matching[0].id, name: candidateName, runId: ciRunId, sha: candidateSha,
});

const baseName = `bodycast-app-${baseSha}-${baseCiAttempt}`;
const baseListResponse = await api(`/actions/runs/${baseCiRunId}/artifacts?per_page=100`);
if (!baseListResponse.ok) throw new Error(`Could not inspect exact immediate-parent CI artifacts (${baseListResponse.status}).`);
const baseList = await baseListResponse.json();
const matchingBase = baseList.artifacts?.filter((artifact) => artifact.name === baseName) ?? [];
if (matchingBase.length !== 1) throw new Error("The exact immediate-parent CI image artifact is missing or ambiguous.");
const base = verifyArtifact(matchingBase[0], {
  id: matchingBase[0].id, name: baseName, runId: baseCiRunId, sha: baseSha,
});

process.stdout.write(`${candidate.id}\t${candidate.digest}\t${base.id}\t${base.digest}\n`);
NODE
)"
IFS=$'\t' read -r CANDIDATE_ARTIFACT_ID CANDIDATE_ARTIFACT_DIGEST BASE_ARTIFACT_ID BASE_ARTIFACT_DIGEST \
  <<< "$ARTIFACT_URLS"
unset ARTIFACT_URLS
[[ "$CANDIDATE_ARTIFACT_ID" =~ ^[1-9][0-9]*$ && "$BASE_ARTIFACT_ID" =~ ^[1-9][0-9]*$ \
  && "$CANDIDATE_ARTIFACT_DIGEST" =~ ^sha256:[0-9a-f]{64}$ \
  && "$BASE_ARTIFACT_DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || {
  echo "::error::GitHub returned an invalid exact-image artifact response."; exit 1;
}
REMOTE_HOME="$(ssh -p "$REHEARSAL_SSH_PORT" -i "$BODYCAST_REHEARSAL_SSH_KEY" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$BODYCAST_REHEARSAL_KNOWN_HOSTS" -o ConnectTimeout=10 \
  "$REHEARSAL_SSH_USER@$REHEARSAL_SSH_HOST" 'printf "%s" "$HOME"')"
[[ "$REMOTE_HOME" =~ ^/[A-Za-z0-9._/-]+$ && "$REMOTE_HOME" != "/" \
  && "$REMOTE_HOME" != *".."* && "$REMOTE_HOME" != *"//"* ]] || {
  echo "::error::The rehearsal SSH account returned an unsafe home directory."; exit 1;
}
REMOTE_CACHE_PATH="$REMOTE_HOME/.cache/bodycast-rehearsal"
REMOTE_CANDIDATE_IMAGE_TAR="$REMOTE_CACHE_PATH/candidate-${DEPLOY_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}.tar"
REMOTE_BASE_IMAGE_TAR="$REMOTE_CACHE_PATH/base-${BASE_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}.tar"
REMOTE_CANDIDATE_IMAGE_ZIP="$REMOTE_CANDIDATE_IMAGE_TAR.zip"
REMOTE_BASE_IMAGE_ZIP="$REMOTE_BASE_IMAGE_TAR.zip"
REMOTE_CANDIDATE_IMAGE_PARTIAL="$REMOTE_CANDIDATE_IMAGE_TAR.partial"
REMOTE_BASE_IMAGE_PARTIAL="$REMOTE_BASE_IMAGE_TAR.partial"
DEPLOY_PATH_B64="$(printf '%s' "$REHEARSAL_SSH_DEPLOY_PATH" | base64 -w0)"
DEPLOY_SHA_B64="$(printf '%s' "$DEPLOY_SHA" | base64 -w0)"
BASE_SHA_B64="$(printf '%s' "$BASE_SHA" | base64 -w0)"
REMOTE_CANDIDATE_IMAGE_TAR_B64="$(printf '%s' "$REMOTE_CANDIDATE_IMAGE_TAR" | base64 -w0)"
REMOTE_BASE_IMAGE_TAR_B64="$(printf '%s' "$REMOTE_BASE_IMAGE_TAR" | base64 -w0)"
REMOTE_CANDIDATE_IMAGE_ZIP_B64="$(printf '%s' "$REMOTE_CANDIDATE_IMAGE_ZIP" | base64 -w0)"
REMOTE_BASE_IMAGE_ZIP_B64="$(printf '%s' "$REMOTE_BASE_IMAGE_ZIP" | base64 -w0)"
REMOTE_CANDIDATE_IMAGE_PARTIAL_B64="$(printf '%s' "$REMOTE_CANDIDATE_IMAGE_PARTIAL" | base64 -w0)"
REMOTE_BASE_IMAGE_PARTIAL_B64="$(printf '%s' "$REMOTE_BASE_IMAGE_PARTIAL" | base64 -w0)"

ssh -p "$REHEARSAL_SSH_PORT" -i "$BODYCAST_REHEARSAL_SSH_KEY" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$BODYCAST_REHEARSAL_KNOWN_HOSTS" -o ConnectTimeout=10 \
  "$REHEARSAL_SSH_USER@$REHEARSAL_SSH_HOST" \
  "set -Eeuo pipefail; [[ -d '$REMOTE_HOME' && ! -L '$REMOTE_HOME' ]]; \
    [[ ! -e '$REMOTE_HOME/.cache' || ( -d '$REMOTE_HOME/.cache' && ! -L '$REMOTE_HOME/.cache' ) ]]; \
    if pgrep -u \"\$(id -u)\" -f 'bash scripts/deploy-rehearsal\\.sh' >/dev/null; then \
      echo 'An isolated rehearsal process is still active.' >&2; exit 1; \
    else \
      pgrep_status=\$?; \
      [[ \"\$pgrep_status\" -eq 1 ]] || { echo 'Could not inspect isolated rehearsal processes.' >&2; exit \"\$pgrep_status\"; }; \
    fi; \
    echo \"REHEARSAL_HOST_CPU_COUNT=\$(nproc)\"; \
    echo \"REHEARSAL_HOST_MEM_AVAILABLE_KIB=\$(awk '/^MemAvailable:/ { print \$2 }' /proc/meminfo)\"; \
    echo \"REHEARSAL_HOST_HOME_DISK_AVAILABLE_KIB=\$(df -Pk '$REMOTE_HOME' | awk 'NR == 2 { print \$4 }')\"; \
    install -d -m 700 -- '$REMOTE_CACHE_PATH'; \
    [[ -d '$REMOTE_CACHE_PATH' && ! -L '$REMOTE_CACHE_PATH' ]]; \
    [[ \"\$(stat -c '%d' '$REMOTE_HOME')\" == \"\$(stat -c '%d' '$REMOTE_CACHE_PATH')\" ]] || { \
      echo 'The rehearsal image cache is not on the measured home filesystem.' >&2; exit 1; }; \
    [[ ! -e '$REMOTE_CANDIDATE_IMAGE_TAR' && ! -L '$REMOTE_CANDIDATE_IMAGE_TAR' ]]; \
    [[ ! -e '$REMOTE_BASE_IMAGE_TAR' && ! -L '$REMOTE_BASE_IMAGE_TAR' ]] && \
    [[ ! -e '$REMOTE_CANDIDATE_IMAGE_ZIP' && ! -L '$REMOTE_CANDIDATE_IMAGE_ZIP' ]] && \
    [[ ! -e '$REMOTE_BASE_IMAGE_ZIP' && ! -L '$REMOTE_BASE_IMAGE_ZIP' ]] && \
    [[ ! -e '$REMOTE_CANDIDATE_IMAGE_PARTIAL' && ! -L '$REMOTE_CANDIDATE_IMAGE_PARTIAL' ]] && \
    [[ ! -e '$REMOTE_BASE_IMAGE_PARTIAL' && ! -L '$REMOTE_BASE_IMAGE_PARTIAL' ]]"

CI_IMAGE_TRANSFER_ATTEMPTED=0
cleanup_rehearsal_image() {
  if [[ "$CI_IMAGE_TRANSFER_ATTEMPTED" == "1" ]]; then
    timeout 12s ssh -p "$REHEARSAL_SSH_PORT" -i "$BODYCAST_REHEARSAL_SSH_KEY" \
      -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
      -o "UserKnownHostsFile=$BODYCAST_REHEARSAL_KNOWN_HOSTS" -o ConnectTimeout=5 \
      "$REHEARSAL_SSH_USER@$REHEARSAL_SSH_HOST" \
      "rm -f -- '$REMOTE_CANDIDATE_IMAGE_TAR' '$REMOTE_BASE_IMAGE_TAR' '$REMOTE_CANDIDATE_IMAGE_ZIP' '$REMOTE_BASE_IMAGE_ZIP' '$REMOTE_CANDIDATE_IMAGE_PARTIAL' '$REMOTE_BASE_IMAGE_PARTIAL'" \
      >/dev/null 2>&1 || true
  fi
}
trap cleanup_rehearsal_image EXIT
CI_IMAGE_TRANSFER_ATTEMPTED=1
echo "The isolated rehearsal host will fetch the two exact, checksummed GitHub artifacts directly."

REMOTE_SCRIPT="$(cat <<'REMOTE'
set -Eeuo pipefail
DEPLOY_SHA="$(printf '%s' "$1" | base64 --decode)"
RUN_ID="$2"
RUN_ATTEMPT="$3"
BASE_SHA="$(printf '%s' "$4" | base64 --decode)"
DEPLOY_PATH="$(printf '%s' "$5" | base64 --decode)"
CANDIDATE_IMAGE_TAR="$(printf '%s' "$6" | base64 --decode)"
BASE_IMAGE_TAR="$(printf '%s' "$7" | base64 --decode)"
SCENARIO="$(printf '%s' "$8" | base64 --decode)"
CANDIDATE_IMAGE_ZIP="$(printf '%s' "$9" | base64 --decode)"
BASE_IMAGE_ZIP="$(printf '%s' "${10}" | base64 --decode)"
CANDIDATE_IMAGE_PARTIAL="$(printf '%s' "${11}" | base64 --decode)"
BASE_IMAGE_PARTIAL="$(printf '%s' "${12}" | base64 --decode)"
[[ "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ && "$BASE_SHA" =~ ^[0-9a-f]{40}$ \
  && "$RUN_ID" =~ ^[1-9][0-9]*$ && "$RUN_ATTEMPT" =~ ^[1-9][0-9]*$ \
  && ( "$SCENARIO" == full || "$SCENARIO" == migration || "$SCENARIO" == failures \
    || "$SCENARIO" == cutover-rollback || "$SCENARIO" == worker-handoff ) \
  && "$DEPLOY_PATH" == "$HOME/"* \
  && "$CANDIDATE_IMAGE_TAR" == "$HOME/.cache/bodycast-rehearsal/"* \
  && "$BASE_IMAGE_TAR" == "$HOME/.cache/bodycast-rehearsal/"* \
  && "$CANDIDATE_IMAGE_ZIP" == "$HOME/.cache/bodycast-rehearsal/"* \
  && "$BASE_IMAGE_ZIP" == "$HOME/.cache/bodycast-rehearsal/"* \
  && "$CANDIDATE_IMAGE_PARTIAL" == "$HOME/.cache/bodycast-rehearsal/"* \
  && "$BASE_IMAGE_PARTIAL" == "$HOME/.cache/bodycast-rehearsal/"* ]] || exit 2
[[ -d "$DEPLOY_PATH" && ! -L "$DEPLOY_PATH" ]] || {
  echo "The isolated rehearsal checkout is unavailable." >&2; exit 1;
}
DEPLOY_PATH="$(realpath -e -- "$DEPLOY_PATH")"
[[ "$DEPLOY_PATH" == "$HOME/"* && ! -L "$DEPLOY_PATH" ]] || {
  echo "The isolated rehearsal checkout resolves outside the rehearsal account home." >&2; exit 1;
}
cd -- "$DEPLOY_PATH"
[[ "$(git rev-parse --show-toplevel)" == "$DEPLOY_PATH" \
  && -d "$DEPLOY_PATH/.git" && ! -L "$DEPLOY_PATH/.git" \
  && "$(git rev-parse --path-format=absolute --absolute-git-dir)" == "$DEPLOY_PATH/.git" \
  && "$(git rev-parse --path-format=absolute --git-common-dir)" == "$DEPLOY_PATH/.git" \
  && -z "$(git status --porcelain=v1 --untracked-files=all)" ]] || {
  echo "The rehearsal path must be a clean independent clone with private Git metadata; linked worktrees and shared refs are not allowed." >&2; exit 1;
}
ORIGIN_URL="$(git remote get-url origin)"
case "$ORIGIN_URL" in
  git@github.com:krustallik/body-model.git|https://github.com/krustallik/body-model.git) ;;
  *) echo "Rehearsal checkout origin is not the canonical BodyCast repository." >&2; exit 1 ;;
esac
git fetch --no-tags origin "$DEPLOY_SHA"
git fetch --no-tags origin "$BASE_SHA"
git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main
[[ "$(git rev-parse refs/remotes/origin/main)" == "$DEPLOY_SHA" \
  && "$(git rev-parse "$DEPLOY_SHA^1")" == "$BASE_SHA" ]] || {
  echo "Candidate SHA is stale or the supplied base SHA is not its immediate first parent." >&2; exit 1;
}
git checkout --detach "$DEPLOY_SHA"
[[ "$(git rev-parse HEAD)" == "$DEPLOY_SHA" \
  && -z "$(git status --porcelain=v1 --untracked-files=all)" ]] || {
  echo "Could not prepare a clean exact-candidate rehearsal checkout." >&2; exit 1;
}
source scripts/deploy-rehearsal/environment.sh
remote_disk_available_kib="$(df -Pk "$HOME" | awk 'NR == 2 { print $4 }')"
[[ "$remote_disk_available_kib" =~ ^[0-9]+$ ]] \
  && (( remote_disk_available_kib >= REHEARSAL_DISK_RESERVE_KIB + REHEARSAL_IMAGE_CACHE_PEAK_KIB )) || {
  echo "The isolated rehearsal host needs a 10 GiB disk reserve and 900 MiB image-cache allowance before transfer." >&2
  exit 1
}
unset remote_disk_available_kib

cleanup_image_artifacts() {
  rm -f -- "$CANDIDATE_IMAGE_TAR" "$BASE_IMAGE_TAR" "$CANDIDATE_IMAGE_ZIP" \
    "$BASE_IMAGE_ZIP" "$CANDIDATE_IMAGE_PARTIAL" "$BASE_IMAGE_PARTIAL"
}
trap cleanup_image_artifacts EXIT
download_image_artifact() {
  local artifact="$1" expected_name="$2" zip_path="$3" image_path="$4" partial_path="$5"
  local artifact_url artifact_digest image_max_bytes=300000000
  printf 'REHEARSAL_REQUEST_ARTIFACT=%s\n' "$artifact"
  IFS= read -r artifact_url && IFS= read -r artifact_digest || {
    echo "The runner did not provide the signed URL for the $artifact image artifact." >&2; return 1;
  }
  local artifact_url_pattern='^https://[A-Za-z0-9.-]+\.blob\.core\.windows\.net/[A-Za-z0-9._~/%?&=+-]+$'
  [[ "$artifact_url" =~ $artifact_url_pattern \
    && "$artifact_digest" =~ ^sha256:[0-9a-f]{64}$ \
    && ! -e "$zip_path" && ! -L "$zip_path" && ! -e "$partial_path" && ! -L "$partial_path" ]] || {
    echo "The $artifact image artifact response has an invalid identity or path." >&2; return 1;
  }
  printf 'Downloading the %s image artifact directly from GitHub storage.\n' "$artifact"
  timeout 55m curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --max-redirs 2 --max-time 3250 --max-filesize "$image_max_bytes" --config - <<CURL_CONFIG
url = "$artifact_url"
output = "$zip_path"
CURL_CONFIG
  printf '%s  %s\n' "${artifact_digest#sha256:}" "$zip_path" | sha256sum --check --status || {
    echo "The $artifact image artifact checksum does not match GitHub metadata." >&2; return 1;
  }
  python3 - "$zip_path" "$partial_path" "$expected_name" "$image_max_bytes" <<'PY'
import shutil
import sys
import zipfile
from pathlib import Path

archive_path, destination, expected_name, max_member_bytes = sys.argv[1:]
max_member_bytes = int(max_member_bytes)
try:
    with zipfile.ZipFile(archive_path) as archive:
        members = archive.infolist()
        if len(members) != 1 or members[0].filename != expected_name or members[0].is_dir():
            raise SystemExit("The image artifact contains unexpected or ambiguous files.")
        if members[0].file_size <= 0 or members[0].file_size > max_member_bytes:
            raise SystemExit("The image archive exceeds the rehearsal disk budget.")
        with archive.open(members[0]) as source, open(destination, "xb") as target:
            shutil.copyfileobj(source, target, 4 * 1024 * 1024)
        if Path(destination).stat().st_size != members[0].file_size:
            raise SystemExit("The image archive extraction was incomplete.")
except (OSError, zipfile.BadZipFile, RuntimeError) as error:
    raise SystemExit(f"Could not extract the exact image artifact: {type(error).__name__}.")
PY
  [[ -f "$partial_path" && ! -L "$partial_path" && -s "$partial_path" ]] || return 1
  chmod 600 -- "$partial_path"
  mv -- "$partial_path" "$image_path"
  rm -f -- "$zip_path"
}
download_image_artifact candidate "bodycast-app-$DEPLOY_SHA.tar" \
  "$CANDIDATE_IMAGE_ZIP" "$CANDIDATE_IMAGE_TAR" "$CANDIDATE_IMAGE_PARTIAL"
download_image_artifact parent "bodycast-app-$BASE_SHA.tar" \
  "$BASE_IMAGE_ZIP" "$BASE_IMAGE_TAR" "$BASE_IMAGE_PARTIAL"
[[ -f scripts/deploy-rehearsal.sh && ! -L scripts/deploy-rehearsal.sh ]] || {
  echo "The fixed isolated rehearsal wrapper is unavailable." >&2; exit 1;
}
chmod 600 -- "$CANDIDATE_IMAGE_TAR" "$BASE_IMAGE_TAR"
APP_HOST=localhost bash scripts/deploy-rehearsal.sh \
  "$DEPLOY_SHA" "$RUN_ID" "$RUN_ATTEMPT" "$BASE_SHA" \
  "$CANDIDATE_IMAGE_TAR" "$BASE_IMAGE_TAR" "$SCENARIO"
EVIDENCE_ARCHIVE="$HOME/.cache/bodycast-rehearsal/evidence-${RUN_ID}-${RUN_ATTEMPT}-${DEPLOY_SHA}.tar.gz"
[[ -f "$EVIDENCE_ARCHIVE" && ! -L "$EVIDENCE_ARCHIVE" && -s "$EVIDENCE_ARCHIVE" ]] || {
  echo "Successful rehearsal did not preserve its evidence archive." >&2; exit 1;
}
printf '%s\n' REHEARSAL_EVIDENCE_ARCHIVE_BEGIN
base64 -w0 "$EVIDENCE_ARCHIVE"
printf '\n%s\n' REHEARSAL_EVIDENCE_ARCHIVE_END
rm -f -- "$EVIDENCE_ARCHIVE"
REMOTE
)"
request_artifact_url() {
  ARTIFACT_ID="$1" node --input-type=module <<'NODE'
const token = process.env.GH_TOKEN;
const artifactId = process.env.ARTIFACT_ID;
if (!token || !/^[1-9][0-9]*$/.test(artifactId ?? "")) throw new Error("Temporary artifact authorization is unavailable.");
const response = await fetch(`https://api.github.com/repos/krustallik/body-model/actions/artifacts/${artifactId}/zip`, {
  headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
  redirect: "manual",
  signal: AbortSignal.timeout(15000),
});
const location = response.headers.get("location");
if (response.status !== 302 || !location) throw new Error(`Could not obtain a temporary URL for artifact ${artifactId}.`);
const url = new URL(location);
if (url.protocol !== "https:" || url.username || url.password || !url.search
    || !url.hostname.endsWith(".blob.core.windows.net")) {
  throw new Error("GitHub returned an unexpected temporary artifact host.");
}
process.stdout.write(url.href);
NODE
}
REMOTE_SCRIPT_B64="$(printf '%s' "$REMOTE_SCRIPT" | base64 -w0)"
SCENARIO_B64="$(printf '%s' "$SCENARIO" | base64 -w0)"
REMOTE_COMMAND="bash -c \"\$(printf '%s' '$REMOTE_SCRIPT_B64' | base64 --decode)\" -- \
  '$DEPLOY_SHA_B64' '$GITHUB_RUN_ID' '$GITHUB_RUN_ATTEMPT' '$BASE_SHA_B64' \
  '$DEPLOY_PATH_B64' '$REMOTE_CANDIDATE_IMAGE_TAR_B64' '$REMOTE_BASE_IMAGE_TAR_B64' \
  '$SCENARIO_B64' '$REMOTE_CANDIDATE_IMAGE_ZIP_B64' '$REMOTE_BASE_IMAGE_ZIP_B64' \
  '$REMOTE_CANDIDATE_IMAGE_PARTIAL_B64' '$REMOTE_BASE_IMAGE_PARTIAL_B64'"

echo "Starting the isolated deployment rehearsal on the host."
request_oidc_token() {
  node --input-type=module <<'NODE'
const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
if (!requestUrl || !requestToken) throw new Error("GitHub Actions OIDC request context is unavailable.");
const url = new URL(requestUrl);
url.searchParams.set("audience", "bodycast-isolated-rehearsal");
const response = await fetch(url, {
  headers: { authorization: `Bearer ${requestToken}`, accept: "application/json" },
  redirect: "error", signal: AbortSignal.timeout(15000),
});
if (!response.ok) throw new Error(`GitHub OIDC request failed (${response.status}).`);
const payload = await response.json();
if (typeof payload?.value !== "string" || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(payload.value)) {
  throw new Error("GitHub OIDC response is malformed.");
}
process.stdout.write(payload.value);
NODE
}
coproc REHEARSAL_SSH {
  timeout 140m ssh -p "$REHEARSAL_SSH_PORT" \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=6 \
  -i "$BODYCAST_REHEARSAL_SSH_KEY" -o BatchMode=yes -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$BODYCAST_REHEARSAL_KNOWN_HOSTS" \
  -o ConnectTimeout=10 "$REHEARSAL_SSH_USER@$REHEARSAL_SSH_HOST" "$REMOTE_COMMAND"
}
ssh_pid="$REHEARSAL_SSH_PID"
exec {ssh_input_fd}>&"${REHEARSAL_SSH[1]}"
exec {ssh_output_fd}<&"${REHEARSAL_SSH[0]}"
token_phase=0
artifact_phase=0
artifact_names=(candidate parent)
case "$SCENARIO" in
  full) token_phases=(readiness-rollback candidate-start-failure database-readiness-rollback interrupted-cutover cutover-rollback forward reverse) ;;
  failures) token_phases=(readiness-rollback candidate-start-failure database-readiness-rollback interrupted-cutover) ;;
  cutover-rollback) token_phases=(cutover-rollback) ;;
  worker-handoff) token_phases=(forward reverse) ;;
  migration) token_phases=() ;;
esac
evidence_stream=false
evidence_started=false
evidence_finished=false
EVIDENCE_BASE64="$RUNNER_TEMP/bodycast-rehearsal-evidence.tar.gz.b64"
EVIDENCE_ARCHIVE="$RUNNER_TEMP/rehearsal-evidence.tar.gz"
: > "$EVIDENCE_BASE64"
while IFS= read -r -u "$ssh_output_fd" line; do
  if [[ "$line" == REHEARSAL_EVIDENCE_ARCHIVE_BEGIN ]]; then
    [[ "$evidence_stream" == false && "$evidence_started" == false ]] || {
      echo "Unexpected nested or repeated rehearsal evidence stream." >&2; exit 1;
    }
    evidence_stream=true
    evidence_started=true
  elif [[ "$line" == REHEARSAL_EVIDENCE_ARCHIVE_END ]]; then
    [[ "$evidence_stream" == true ]] || { echo "Unexpected rehearsal evidence terminator." >&2; exit 1; }
    evidence_stream=false
    evidence_finished=true
  elif [[ "$evidence_stream" == true ]]; then
    [[ "$line" =~ ^[A-Za-z0-9+/=]+$ ]] || { echo "Malformed rehearsal evidence stream." >&2; exit 1; }
    printf '%s' "$line" >> "$EVIDENCE_BASE64"
  elif [[ "$line" == REHEARSAL_REQUEST_OIDC_TOKEN=* ]]; then
    [[ "$token_phase" -lt "${#token_phases[@]}" ]] || { echo "Unexpected extra rehearsal OIDC token request." >&2; exit 1; }
    phase="${line#REHEARSAL_REQUEST_OIDC_TOKEN=}"
    [[ "$phase" == "${token_phases[$token_phase]}" ]] || {
      echo "Unexpected rehearsal OIDC phase request." >&2
      kill "$ssh_pid" >/dev/null 2>&1 || true
      exit 1
    }
    if ! OIDC_TOKEN="$(request_oidc_token)"; then
      echo "Could not mint a just-in-time rehearsal OIDC token." >&2
      kill "$ssh_pid" >/dev/null 2>&1 || true
      exit 1
    fi
    printf '%s\n' "$OIDC_TOKEN" >&"$ssh_input_fd"
    unset OIDC_TOKEN
    ((token_phase += 1))
  elif [[ "$line" == REHEARSAL_REQUEST_ARTIFACT=* ]]; then
    [[ "$artifact_phase" -lt "${#artifact_names[@]}" ]] || { echo "Unexpected extra rehearsal artifact request." >&2; exit 1; }
    artifact="${line#REHEARSAL_REQUEST_ARTIFACT=}"
    [[ "$artifact" == "${artifact_names[$artifact_phase]}" ]] || {
      echo "Unexpected rehearsal artifact request order." >&2
      kill "$ssh_pid" >/dev/null 2>&1 || true
      exit 1
    }
    if [[ "$artifact" == candidate ]]; then
      artifact_id="$CANDIDATE_ARTIFACT_ID"
      artifact_digest="$CANDIDATE_ARTIFACT_DIGEST"
    else
      artifact_id="$BASE_ARTIFACT_ID"
      artifact_digest="$BASE_ARTIFACT_DIGEST"
    fi
    if ! artifact_url="$(request_artifact_url "$artifact_id")"; then
      echo "Could not authorize the exact $artifact image artifact download." >&2
      kill "$ssh_pid" >/dev/null 2>&1 || true
      exit 1
    fi
    printf '%s\n%s\n' "$artifact_url" "$artifact_digest" >&"$ssh_input_fd"
    unset artifact_url artifact_digest artifact_id
    ((artifact_phase += 1))
    if [[ "$artifact_phase" -eq "${#artifact_names[@]}" ]]; then
      unset GH_TOKEN CANDIDATE_ARTIFACT_ID CANDIDATE_ARTIFACT_DIGEST BASE_ARTIFACT_ID BASE_ARTIFACT_DIGEST
    fi
  else
    printf '%s\n' "$line"
  fi
done
exec {ssh_input_fd}>&-
exec {ssh_output_fd}<&-
if ! wait "$ssh_pid"; then
  echo "Isolated deployment rehearsal SSH command failed." >&2
  exit 1
fi
[[ "$token_phase" -eq "${#token_phases[@]}" ]] || { echo "The rehearsal did not complete all requested OIDC phases." >&2; exit 1; }
[[ "$artifact_phase" -eq "${#artifact_names[@]}" ]] || { echo "The rehearsal did not download both exact image artifacts." >&2; exit 1; }
[[ "$evidence_started" == true && "$evidence_finished" == true && "$evidence_stream" == false ]] || {
  echo "The rehearsal did not return its complete evidence archive." >&2; exit 1;
}
base64 --decode "$EVIDENCE_BASE64" > "$EVIDENCE_ARCHIVE"
rm -f -- "$EVIDENCE_BASE64"
gzip -t "$EVIDENCE_ARCHIVE"
EVIDENCE_DIR="$RUNNER_TEMP/bodycast-rehearsal-evidence"
mkdir -m 700 "$EVIDENCE_DIR"
python3 - "$EVIDENCE_ARCHIVE" "$EVIDENCE_DIR" "$DEPLOY_SHA" "$BASE_SHA" "$SCENARIO" <<'PY'
import hashlib
import json
import re
import sys
import tarfile
from pathlib import Path

archive, destination, candidate_sha, base_sha, scenario = sys.argv[1:]
expected = {"continuous-probes.jsonl", "concurrent-writes.jsonl", "deployment-windows.tsv",
            "healthcheck-ledger.tsv", "runtime-telemetry.jsonl", "auth-session-results.tsv",
            "worker-handoff.tsv", "summary.json"}
if scenario == "full":
    expected.update({"rollback-write-results.tsv", "readiness-rollback.tsv", "candidate-start-failure.tsv",
                     "database-readiness-failure.tsv", "interrupted-cutover.tsv", "populated-migration.tsv"})
elif scenario == "worker-handoff":
    pass
elif scenario == "migration":
    expected = {"continuous-probes.jsonl", "concurrent-writes.jsonl", "healthcheck-ledger.tsv",
                "runtime-telemetry.jsonl", "auth-session-results.tsv", "populated-migration.tsv", "summary.json"}
elif scenario == "failures":
    expected = {"continuous-probes.jsonl", "concurrent-writes.jsonl", "healthcheck-ledger.tsv",
                "runtime-telemetry.jsonl", "auth-session-results.tsv", "readiness-rollback.tsv",
                "candidate-start-failure.tsv", "database-readiness-failure.tsv", "interrupted-cutover.tsv", "summary.json"}
elif scenario == "cutover-rollback":
    expected = {"continuous-probes.jsonl", "concurrent-writes.jsonl", "healthcheck-ledger.tsv",
                "runtime-telemetry.jsonl", "auth-session-results.tsv", "rollback-write-results.tsv", "summary.json"}
else:
    raise SystemExit("Unknown isolated rehearsal scenario in evidence validation.")
root = Path(destination)
with tarfile.open(archive, "r:gz") as bundle:
    members = bundle.getmembers()
    if {member.name for member in members} != expected or any(not member.isfile() for member in members):
        raise SystemExit("Rehearsal evidence archive has missing, extra, or non-regular members.")
    for member in members:
        if "/" in member.name or "\\" in member.name:
            raise SystemExit("Rehearsal evidence archive contains an unsafe path.")
        source = bundle.extractfile(member)
        if source is None:
            raise SystemExit("Rehearsal evidence member is unreadable.")
        (root / member.name).write_bytes(source.read())
summary = json.loads((root / "summary.json").read_text(encoding="utf-8"))
if summary.get("candidateSha") != candidate_sha or summary.get("baseSha") != base_sha:
    raise SystemExit("Rehearsal evidence does not match the authorized SHA pair.")
if set(summary.get("evidenceSha256", {})) != expected - {"summary.json"}:
    raise SystemExit("Rehearsal evidence checksum manifest is incomplete.")
for name, digest in summary["evidenceSha256"].items():
    if hashlib.sha256((root / name).read_bytes()).hexdigest() != digest:
        raise SystemExit(f"Rehearsal evidence checksum mismatch: {name}")
if scenario in {"migration", "failures", "cutover-rollback"}:
    if summary.get("scenario") != scenario:
        raise SystemExit("Rehearsal evidence does not declare the selected standalone scenario.")
    probes = [json.loads(line) for line in (root / "continuous-probes.jsonl").read_text().splitlines() if line]
    writes = [json.loads(line) for line in (root / "concurrent-writes.jsonl").read_text().splitlines() if line]
    ledger = (root / "healthcheck-ledger.tsv").read_text().splitlines()
    telemetry = [json.loads(line) for line in (root / "runtime-telemetry.jsonl").read_text().splitlines() if line]
    auth = [line.split("\t") for line in (root / "auth-session-results.tsv").read_text().splitlines() if line]
    expected_auth = [["callback", "200", "session-created"], ["baseline", "200", "user-match"],
                     ["password-setup", "200", "completed"], ["login", "200", "user-match"],
                     ["sign-out", "200", "accepted"], ["after-sign-out", "200", "null-session"]]
    times = [row.get("observed_at_epoch_ms") for row in probes]
    max_gap = max((right-left for left,right in zip(times,times[1:])), default=0)
    if (not probes or any(row.get("status") != "200" for row in probes)
            or any(not isinstance(value, int) or isinstance(value, bool) for value in times)
            or any(right <= left for left, right in zip(times, times[1:]))
            or max_gap > 10000
            or not writes or len(writes) != len(ledger) or not telemetry or auth != expected_auth
            or summary.get("probeCount") != len(probes)
            or summary.get("probeMaxGapMs") != max_gap
            or summary.get("syntheticWriteCount") != len(writes)
            or summary.get("telemetrySamples") != len(telemetry)
            or summary.get("authSessionPhases") != [row[0] for row in expected_auth]):
        raise SystemExit("Standalone scenario availability, persisted writes, Auth, or telemetry evidence is incomplete.")
    if scenario == "migration":
        rows = [line.split("\t", 1) for line in (root / "populated-migration.tsv").read_text().splitlines() if line]
        values = dict(rows)
        controlled_failure = next((row[1].split("\t") for row in rows if row[0] == "controlled_failure"), [])
        before, after = values.get("raw_provenance_before_sha256", ""), values.get("raw_provenance_after_sha256", "")
        migration_checks = {
            "candidate_sha": values.get("candidate_sha") == candidate_sha,
            "base_sha": values.get("base_sha") == base_sha,
            "baseline_through": values.get("baseline_through") == "20261122140000_session_load_assessment",
            "raw_provenance_fingerprint": bool(re.fullmatch(r"[a-f0-9]{64}", before)) and before == after,
            "encrypted_backup_restore": values.get("encrypted_backup_restore") == "verified",
            "controlled_failure": bool(controlled_failure) and controlled_failure[-1] == "partial_ddl_absent_verified:true",
            "v7_profile_invalidation": values.get("v7_profile_invalidation") == "verified for profiles 1,2,3",
            "forward_recovery": values.get("forward_recovery") == "verified",
            "previous_app_after_migration": values.get("previous_app_after_migration") == "healthy",
        }
        failed_checks = [name for name, passed in migration_checks.items() if not passed]
        if failed_checks:
            raise SystemExit("Standalone populated-migration evidence failed: " + ", ".join(failed_checks))
    elif scenario == "failures":
        expected_rows = {
            "readiness-rollback.tsv": ["readiness-rollback", "passed", "injected_candidate_failure=true", "prior_slot=bodycast-app-prod"],
            "candidate-start-failure.tsv": ["candidate-start-failure", "injected", "42", "parent-route", "bodycast-app-prod", "parent-healthy", "true", "candidate-absent", "true"],
            "database-readiness-failure.tsv": ["database-readiness-failure", "injected", "candidate-db-network-disconnected", "parent-route", "bodycast-app-prod", "parent-healthy", "true", "db-healthy", "true", "db-select-1", "true", "candidate-absent", "true"],
            "interrupted-cutover.tsv": ["interrupted-cutover", "TERM", "143", "prior-route", "bodycast-app-prod", "route-restored", "true", "parent-healthy", "true", "worker-owner-preserved", "true", "recovery-evidence-cleared", "true"],
        }
        for name, expected_row in expected_rows.items():
            rows = [line.split("\t") for line in (root / name).read_text().splitlines() if line]
            if rows != [expected_row]:
                raise SystemExit(f"Standalone failure evidence is incomplete: {name}")
    else:
        rows = [line.split("\t") for line in (root / "rollback-write-results.tsv").read_text().splitlines() if line]
        if (len(rows) != 1 or len(rows[0]) != 8 or rows[0][0:2] != ["cutover-rollback", "201"]
                or not rows[0][2].isdigit() or rows[0][3:5] != ["read-back", "200"]
                or any(not value.isdigit() for value in rows[0][5:8])
                or int(rows[0][6]) - int(rows[0][5]) != int(rows[0][7]) or int(rows[0][7]) > 30000):
            raise SystemExit("Standalone cutover/rollback evidence is incomplete.")
    print(f"REHEARSAL_SCENARIO_EVIDENCE=verified scenario:{scenario} candidate_sha:{candidate_sha}")
    raise SystemExit(0)
if scenario == "worker-handoff":
    if summary.get("scenario") != scenario or summary.get("candidateSha") != candidate_sha or summary.get("baseSha") != base_sha:
        raise SystemExit("Rehearsal evidence does not declare the selected worker-handoff scenario.")
    worker_handoff = [line.split("\t") for line in (root / "worker-handoff.tsv").read_text().splitlines() if line]
    if (len(worker_handoff) != 6 or len(worker_handoff[0]) != 7 or len(worker_handoff[-1]) != 13
            or worker_handoff[0][0] != "prepared" or worker_handoff[-1][0] != "completed"
            or worker_handoff[0][1] != worker_handoff[-1][1]
            or worker_handoff[0][5] != f"{worker_handoff[-1][2]}|0|t|t|{worker_handoff[-1][3]}|0|t|t"
            or worker_handoff[0][6] != candidate_sha or worker_handoff[-1][4] != candidate_sha
            or worker_handoff[-1][5] != "healthy" or worker_handoff[-1][6] != worker_handoff[-1][2]
            or worker_handoff[-1][9] != worker_handoff[-1][3]
            or worker_handoff[-1][7:9] != ["t", "t"] or worker_handoff[-1][10:12] != ["t", "t"]
            or worker_handoff[-1][12] != "1|1|1"):
        raise SystemExit("Candidate worker handoff evidence does not prove durable queue completion.")
    expected_worker_events = [["event", "health-started", worker_handoff[0][5].split("|")[0]],
                              ["event", "health-completed", worker_handoff[0][5].split("|")[0]],
                              ["event", "training-started", worker_handoff[0][5].split("|")[4]],
                              ["event", "training-completed", worker_handoff[0][5].split("|")[4]]]
    if (any(len(row) != 4 or row[:3] != expected or not row[3].isdigit() or int(row[3]) < 1
            for row, expected in zip(worker_handoff[1:-1], expected_worker_events))
            or worker_handoff[1][3] != worker_handoff[2][3]
            or worker_handoff[3][3] != worker_handoff[4][3]):
        raise SystemExit("Candidate worker logs do not prove both expected queue generations started and completed.")
    worker_summary = summary.get("workerHandoff", {})
    if (worker_summary.get("profileId") != int(worker_handoff[-1][1])
            or worker_summary.get("healthGeneration") != int(worker_handoff[-1][2])
            or worker_summary.get("trainingGeneration") != int(worker_handoff[-1][3])
            or worker_summary.get("workerSha") != candidate_sha
            or worker_summary.get("persistedSources") != "1|1|1"):
        raise SystemExit("Worker evidence summary does not match the durable handoff rows.")
    probes = [json.loads(line) for line in (root / "continuous-probes.jsonl").read_text().splitlines() if line]
    writes = [json.loads(line) for line in (root / "concurrent-writes.jsonl").read_text().splitlines() if line]
    timestamps = [row.get("observed_at_epoch_ms") for row in probes]
    max_gap = max((b-a for a,b in zip(timestamps,timestamps[1:])), default=0)
    ledger = (root / "healthcheck-ledger.tsv").read_text().splitlines()
    windows = [line.split("\t") for line in (root / "deployment-windows.tsv").read_text().splitlines() if line]
    auth = [line.split("\t") for line in (root / "auth-session-results.tsv").read_text().splitlines() if line]
    expected_auth = [["callback", "200", "session-created"], ["baseline", "200", "user-match"],
                     ["password-setup", "200", "completed"], ["login", "200", "user-match"],
                     ["blue-to-green", "200", "user-match"], ["green-to-blue", "200", "user-match"],
                     ["sign-out", "200", "accepted"], ["after-sign-out", "200", "null-session"]]
    telemetry = [json.loads(line) for line in (root / "runtime-telemetry.jsonl").read_text().splitlines() if line]
    if (not probes or any(row.get("status") != "200" for row in probes)
            or any(not isinstance(value, int) or isinstance(value, bool) for value in timestamps)
            or any(b <= a for a,b in zip(timestamps,timestamps[1:])) or max_gap > 10000
            or summary.get("probeMaxGapMs") != max_gap
            or len(writes) != summary.get("syntheticWriteCount") or len(writes) != len(ledger)
            or [row[0] for row in windows] != ["blue-to-green", "green-to-blue"]
            or any(not any(int(row[1]) <= write["committed_at_epoch_ms"] <= int(row[2]) for write in writes)
                   for row in windows)
            or auth != expected_auth or summary.get("authSessionPhases") != [row[0] for row in expected_auth]
            or not telemetry or summary.get("telemetrySamples") != len(telemetry)):
        raise SystemExit("Worker scenario availability, durable-write, or rotation evidence is incomplete.")
    print(f"REHEARSAL_WORKER_EVIDENCE=verified candidate_sha:{candidate_sha}")
    raise SystemExit(0)
probes = [json.loads(line) for line in (root / "continuous-probes.jsonl").read_text().splitlines() if line]
writes = [json.loads(line) for line in (root / "concurrent-writes.jsonl").read_text().splitlines() if line]
windows = [line.split("\t", 1)[0] for line in (root / "deployment-windows.tsv").read_text().splitlines() if line]
telemetry = [json.loads(line) for line in (root / "runtime-telemetry.jsonl").read_text().splitlines() if line]
auth_rows = [line.split("\t") for line in (root / "auth-session-results.tsv").read_text().splitlines() if line]
expected_auth_rows = [["callback", "200", "session-created"], ["baseline", "200", "user-match"],
                      ["password-setup", "200", "completed"], ["login", "200", "user-match"],
                      ["blue-to-green", "200", "user-match"], ["green-to-blue", "200", "user-match"],
                      ["sign-out", "200", "accepted"],
                      ["after-sign-out", "200", "null-session"]]
if auth_rows != expected_auth_rows or summary.get("authSessionPhases") != [row[0] for row in expected_auth_rows]:
    raise SystemExit("Synthetic authenticated session continuity evidence is incomplete.")
probe_timestamps = [row["observed_at_epoch_ms"] for row in probes]
if any(not isinstance(timestamp, int) or isinstance(timestamp, bool) for timestamp in probe_timestamps):
    raise SystemExit("Raw HTTPS probe timestamps must be integer epoch milliseconds.")
if any(right <= left for left, right in zip(probe_timestamps, probe_timestamps[1:])):
    raise SystemExit("Raw HTTPS probe timestamps are not strictly increasing.")
raw_max_gap_ms = max((right - left for left, right in zip(probe_timestamps, probe_timestamps[1:])), default=0)
if (not probes or any(row.get("status") != "200" for row in probes)
        or raw_max_gap_ms > 10000 or summary.get("probeMaxGapMs") != raw_max_gap_ms):
    raise SystemExit("Raw HTTPS probes do not satisfy availability acceptance.")
if len(writes) != summary.get("syntheticWriteCount") or len(writes) != len((root / "healthcheck-ledger.tsv").read_text().splitlines()):
    raise SystemExit("Raw write log does not match the persisted synthetic database ledger.")
if windows != ["blue-to-green", "green-to-blue"] or len(telemetry) != summary.get("telemetrySamples") or not telemetry:
    raise SystemExit("Rehearsal windows or runtime telemetry are incomplete.")
readiness_rows = [line.split("\t") for line in (root / "readiness-rollback.tsv").read_text().splitlines() if line]
expected_readiness = ["readiness-rollback", "passed", "injected_candidate_failure=true", "prior_slot=bodycast-app-prod"]
if readiness_rows != [expected_readiness] or summary.get("readinessRollback") != expected_readiness[0]:
    raise SystemExit("Candidate readiness failure did not preserve the exact healthy parent route/app.")
rollback_rows = [line.split("\t") for line in (root / "rollback-write-results.tsv").read_text().splitlines() if line]
if (len(rollback_rows) != 1 or len(rollback_rows[0]) != 8
        or rollback_rows[0][0:2] != ["cutover-rollback", "201"]
        or not rollback_rows[0][2].isdigit() or int(rollback_rows[0][2]) < 1
        or rollback_rows[0][3:5] != ["read-back", "200"]
        or any(not value.isdigit() for value in rollback_rows[0][5:8])
        or int(rollback_rows[0][6]) < int(rollback_rows[0][5])
        or int(rollback_rows[0][6]) - int(rollback_rows[0][5]) != int(rollback_rows[0][7])
        or int(rollback_rows[0][7]) > 30000):
    raise SystemExit("Candidate Training write was not read back after a timely compatible rollback.")
start_failure_rows = [line.split("\t") for line in (root / "candidate-start-failure.tsv").read_text().splitlines() if line]
expected_start_failure = ["candidate-start-failure", "injected", "42", "parent-route", "bodycast-app-prod",
                          "parent-healthy", "true", "candidate-absent", "true"]
if start_failure_rows != [expected_start_failure] or summary.get("candidateStartFailure") != expected_start_failure[0]:
    raise SystemExit("Candidate startup failure did not preserve the exact healthy parent route/app.")
database_readiness_rows = [line.split("\t") for line in (root / "database-readiness-failure.tsv").read_text().splitlines() if line]
expected_database_readiness = ["database-readiness-failure", "injected", "candidate-db-network-disconnected",
                               "parent-route", "bodycast-app-prod", "parent-healthy", "true",
                               "db-healthy", "true", "db-select-1", "true", "candidate-absent", "true"]
if (database_readiness_rows != [expected_database_readiness]
        or summary.get("databaseReadinessFailure") != expected_database_readiness[0]):
    raise SystemExit("Candidate DB-backed readiness failure did not preserve the healthy parent and database.")
interrupted_rows = [line.split("\t") for line in (root / "interrupted-cutover.tsv").read_text().splitlines() if line]
expected_interrupted = ["interrupted-cutover", "TERM", "143", "prior-route", "bodycast-app-prod",
                        "route-restored", "true", "parent-healthy", "true", "worker-owner-preserved",
                        "true", "recovery-evidence-cleared", "true"]
if (interrupted_rows != [expected_interrupted]
        or summary.get("interruptedCutover") != expected_interrupted[0]):
    raise SystemExit("Interrupted cutover did not restore the healthy parent route and worker owner.")
worker_handoff = [line.split("\t") for line in (root / "worker-handoff.tsv").read_text().splitlines() if line]
if (len(worker_handoff) != 6 or len(worker_handoff[0]) != 7 or len(worker_handoff[-1]) != 13
        or worker_handoff[0][0] != "prepared" or worker_handoff[-1][0] != "completed"
        or worker_handoff[0][1] != worker_handoff[-1][1]
        or worker_handoff[0][5] != f"{worker_handoff[-1][2]}|0|t|t|{worker_handoff[-1][3]}|0|t|t"
        or worker_handoff[0][6] != candidate_sha or worker_handoff[-1][4] != candidate_sha
        or worker_handoff[-1][5] != "healthy"
        or worker_handoff[-1][6] != worker_handoff[-1][2]
        or worker_handoff[-1][9] != worker_handoff[-1][3]
        or worker_handoff[-1][7:9] != ["t", "t"]
        or worker_handoff[-1][10:12] != ["t", "t"]
        or worker_handoff[-1][12] != "1|1|1"):
    raise SystemExit("Candidate worker handoff did not complete both expected queue generations with durable source writes.")
expected_worker_events = [["event", "health-started", worker_handoff[0][5].split("|")[0]],
                          ["event", "health-completed", worker_handoff[0][5].split("|")[0]],
                          ["event", "training-started", worker_handoff[0][5].split("|")[4]],
                          ["event", "training-completed", worker_handoff[0][5].split("|")[4]]]
if any(len(row) != 4 or row[:3] != expected or not row[3].isdigit() or int(row[3]) < 1
       for row, expected in zip(worker_handoff[1:-1], expected_worker_events)):
    raise SystemExit("Candidate worker handoff event evidence is missing an expected queue generation/attempt.")
if worker_handoff[1][3] != worker_handoff[2][3] or worker_handoff[3][3] != worker_handoff[4][3]:
    raise SystemExit("Candidate worker start and completion events do not match the same queue attempts.")
for row in telemetry:
    database_stats = [int(value) for value in row["database_stats"].split("|")]
    loadavg = [float(value) for value in row["host_loadavg"]]
    disk_io = [line.split(":") for line in row["host_disk_io"]]
    container_states = [state.split("|") for state in row["container_states"]]
    systemd_services = [service.split("|") for service in row["systemd_services"]]
    if (row["host_cpu_count"] < 1 or row["host_mem_available_kib"] < 1
            or row["host_home_disk_available_kib"] < 1 or len(loadavg) != 3
            or any(value < 0 for value in loadavg) or row["host_oom_kills"] < 0
            or not disk_io or any(len(device) != 3 or int(device[1]) < 0 or int(device[2]) < 0 for device in disk_io)
            or len(database_stats) != 4 or database_stats[0] < 1 or database_stats[1] < 1
            or database_stats[2] < 1 or database_stats[3] < 0 or not row["containers"]
            or not container_states or any(len(state) != 4 or state[2] not in {"created", "restarting", "running", "removing", "paused", "exited", "dead"} or not state[3]
                                            for state in container_states)
            or not systemd_services or any(len(service) != 3 or not all(service) for service in systemd_services)):
        raise SystemExit("Rehearsal runtime resource, database, or service-health telemetry is incomplete.")
PY
archive_sha256="$(sha256sum "$EVIDENCE_ARCHIVE" | awk '{print $1}')"
printf '%s  %s\n' "$archive_sha256" "$EVIDENCE_ARCHIVE" | sha256sum -c
echo "REHEARSAL_EVIDENCE_SHA256=$archive_sha256"
mv -- "$EVIDENCE_ARCHIVE" "$EVIDENCE_DIR/rehearsal-evidence.tar.gz"
