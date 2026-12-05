#!/usr/bin/env bash
# Protected, no-restart preparation of the BodyCast Auth runtime environment.
# The workflow streams this fixed script over the pinned SSH connection.
set -Eeuo pipefail
set +x
export LC_ALL=C
umask 077
FAILURE_STAGE=preflight

MANAGED_KEYS="BETTER_AUTH_SECRET BETTER_AUTH_URL AUTH_TRUSTED_ORIGINS AUTH_TRUSTED_PROXIES AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED AUTH_PUBLIC_REGISTRATION_ENABLED AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT BREVO_API_KEY BREVO_SENDER_EMAIL BREVO_SENDER_NAME LEGACY_IOS_SHORTCUT_ENABLED"

read_runtime_env_setting() {
  local env_file="$1" key="$2" value
  value="$(awk -v wanted="$key" '
  function parse_assignment(line, equal, colon, separator) {
    sub(/^[[:space:]]+/, "", line)
    if (line ~ /^export[[:space:]]+/) sub(/^export[[:space:]]+/, "", line)
    if (line == "" || line ~ /^#/) return 0
    equal = index(line, "=")
    colon = index(line, ":")
    if (!equal && !colon) return 0
    separator = colon && (!equal || colon < equal) ? colon : equal
    parsed_key = substr(line, 1, separator - 1)
    sub(/^[[:space:]]+/, "", parsed_key)
    sub(/[[:space:]]+$/, "", parsed_key)
    parsed_value = substr(line, separator + 1)
    sub(/^[[:space:]]+/, "", parsed_value)
    return 1
  }
  {
    if (!parse_assignment($0) || parsed_key != wanted) next
    count++
    value = parsed_value
    sub(/^[[:space:]]+/, "", value)
    if (value ~ /^["\047]/) {
      quote = substr(value, 1, 1)
      remainder = substr(value, 2)
      end = index(remainder, quote)
      if (!end) exit 3
      trailing = substr(remainder, end + 1)
      if (trailing !~ /^[[:space:]]*(#.*)?$/) exit 3
      value = substr(remainder, 1, end - 1)
    } else {
      sub(/[[:space:]]+#.*$/, "", value)
      sub(/[[:space:]]+$/, "", value)
    }
  } END {
    if (count > 1) exit 2
    if (count == 1) print value; else print "__BODYCAST_ABSENT__"
  }' "$env_file")" || {
    echo "Runtime setting is duplicated or malformed: $key" >&2
    return 1
  }
  printf '%s' "$value"
}

normalize_integer_limit() {
  local value="$1" minimum="$2" maximum="$3"
  awk -v value="$value" -v minimum="$minimum" -v maximum="$maximum" 'BEGIN {
    value = trim(value)
    if (value ~ /^0[xX][[:xdigit:]]+$/) {
      digits = substr(value, 3)
      for (i = 1; i <= length(digits); i++) number = number * 16 + index("0123456789abcdef", tolower(substr(digits, i, 1))) - 1
    } else if (value ~ /^0[bB][01]+$/) {
      digits = substr(value, 3)
      for (i = 1; i <= length(digits); i++) number = number * 2 + substr(digits, i, 1)
    } else if (value ~ /^0[oO][0-7]+$/) {
      digits = substr(value, 3)
      for (i = 1; i <= length(digits); i++) number = number * 8 + substr(digits, i, 1)
    } else if (value ~ /^[[:space:]]*[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?[[:space:]]*$/) {
      number = value + 0
    } else {
      exit 1
    }
    if (number < minimum || number > maximum || number != int(number)) exit 1
    printf "%.0f", number
  }
  function trim(input) {
    sub(/^[[:space:]]+/, "", input)
    sub(/[[:space:]]+$/, "", input)
    return input
  }'
}

select_public_otp_daily_limit() {
  local env_file="$1" shared public
  shared="$(read_runtime_env_setting "$env_file" AUTH_EMAIL_DAILY_LIMIT)" || return 1
  [[ "$shared" == "__BODYCAST_ABSENT__" ]] && shared=250
  shared="$(normalize_integer_limit "$shared" 1 100000)" || {
    echo "AUTH_EMAIL_DAILY_LIMIT must be an integer from 1 to 100000." >&2
    return 1
  }
  (( shared >= 2 )) || {
    echo "Public OTP requires AUTH_EMAIL_DAILY_LIMIT to be at least 2." >&2
    return 1
  }

  public="$(read_runtime_env_setting "$env_file" AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT)" || return 1
  if public="$(normalize_integer_limit "$public" 1 "$((shared - 1))")"; then
    printf '%s' "$public"
    return 0
  fi
  public=100
  (( public < shared )) || public=$((shared - 1))
  printf '%s' "$public"
}

verify_pinned_release_file() {
  local path="$1" expected="$2" label="$3" actual
  [[ -f "$path" && ! -L "$path" ]] || {
    echo "The pinned $label release file is unavailable or unsafe." >&2
    return 1
  }
  actual="$(sha256sum "$path" | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] || {
    echo "The production checkout $label release file differs from exact main." >&2
    return 1
  }
}

stage_pinned_release_helper() {
  local target_dir="$1" name="$2" expected="$3" encoded="$4" target actual
  [[ ( "$name" =~ ^production-[a-z0-9-]+\.(sh|mjs)$ || "$name" == "docker-compose.prod.yml" ) \
    && "$expected" =~ ^[a-f0-9]{64}$ \
    && "$encoded" =~ ^[A-Za-z0-9+/]*={0,2}$ ]] || {
    echo "The exact-main release package is malformed." >&2
    return 1
  }
  target="$target_dir/$name"
  printf '%s' "$encoded" | base64 --decode > "$target" || {
    echo "The exact-main release helper could not be staged." >&2
    return 1
  }
  if [[ "${BODYCAST_AUTH_CONFIG_TEST_ONLY:-}" == "1" ]]; then
    chmod 600 "$target" 2>/dev/null || true
  else
    chmod 600 "$target" || return 1
  fi
  actual="$(sha256sum "$target" | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] || {
    rm -f -- "$target"
    echo "The staged $name helper differs from exact main." >&2
    return 1
  }
}

stage_release_helper_package() {
  local target_dir="$1"
  stage_pinned_release_helper "$target_dir" production-release-marker.sh \
    "$RELEASE_MARKER_SHA256" "${BODYCAST_RELEASE_MARKER_B64:-}" \
    && stage_pinned_release_helper "$target_dir" production-schema-deploy-handoff.mjs \
      "$SCHEMA_HANDOFF_SHA256" "${BODYCAST_SCHEMA_HANDOFF_B64:-}" \
    && stage_pinned_release_helper "$target_dir" production-app-capabilities.mjs \
      "$APP_CAPABILITIES_SHA256" "${BODYCAST_APP_CAPABILITIES_B64:-}" \
    && stage_pinned_release_helper "$target_dir" production-migration-manifests.mjs \
      "$MIGRATION_MANIFESTS_SHA256" "${BODYCAST_MIGRATION_MANIFESTS_B64:-}"
}

rewrite_runtime_env() {
  local source_file="$1" target_file="$2"
  local key value
  for key in $MANAGED_KEYS; do
    value="${!key-}"
    [[ -n "$value" && "$value" != *$'\n'* && "$value" != *$'\r'* ]] || {
      echo "Auth configuration contains an empty or multiline managed value." >&2
      return 1
    }
  done

  awk -v managed_keys="$MANAGED_KEYS" '
    function parse_assignment(line, equal, colon, separator) {
      sub(/^[[:space:]]+/, "", line)
      if (line ~ /^export[[:space:]]+/) sub(/^export[[:space:]]+/, "", line)
      if (line == "" || line ~ /^#/) return 0
      equal = index(line, "=")
      colon = index(line, ":")
      if (!equal && !colon) return 0
      separator = colon && (!equal || colon < equal) ? colon : equal
      parsed_key = substr(line, 1, separator - 1)
      sub(/^[[:space:]]+/, "", parsed_key)
      sub(/[[:space:]]+$/, "", parsed_key)
      return 1
    }
    BEGIN {
      count = split(managed_keys, keys, " ")
      for (i = 1; i <= count; i++) managed[keys[i]] = 1
    }
    {
      if (parse_assignment($0) && parsed_key in managed) {
        seen[parsed_key]++
        next
      }
      print
    }
    END {
      for (i = 1; i <= count; i++) {
        key = keys[i]
        if (seen[key] > 1) {
          print "Duplicate managed runtime variable: " key > "/dev/stderr"
          exit 41
        }
      }
      for (i = 1; i <= count; i++) {
        key = keys[i]
        if (!(key in ENVIRON)) {
          print "Missing managed runtime variable: " key > "/dev/stderr"
          exit 42
        }
        print key "=" ENVIRON[key]
      }
    }
  ' "$source_file" > "$target_file"
}

public_route_state() {
  local status="$1" headers="$2" body="$3" marker
  if [[ "$status" =~ ^(200|301|302|303|307|308)$ ]] \
      && ! grep -qi '^X-BodyCast-Deploy-Maintenance:' "$headers" \
      && ! grep -Fq 'BodyCast is temporarily unavailable while the model is updated.' "$body"; then
    printf 'serving'
    return 0
  fi
  [[ "$status" == "503" ]] \
    && grep -Fqx 'BodyCast is temporarily unavailable while the model is updated.' "$body" \
    && awk 'tolower($0) ~ /^cache-control:/ { sub(/^[^:]*:[[:space:]]*/, ""); sub(/[[:space:]]*\r$/, ""); if (tolower($0) == "no-store") found = 1 } END { exit !found }' "$headers" || return 1
  marker="$(awk 'tolower($0) ~ /^x-bodycast-deploy-maintenance:/ { count++; sub(/^[^:]*:[[:space:]]*/, ""); sub(/[[:space:]]*\r$/, ""); value = $0 } END { if (count != 1) exit 1; print value }' "$headers")" || return 1
  [[ "$marker" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || return 1
  printf 'maintenance:%s' "$marker"
}

select_better_auth_secret() {
  local source_file="$1" count value
  count="$(awk -F= '$1 == "BETTER_AUTH_SECRET" { count++ } END { print count + 0 }' "$source_file")"
  [[ "$count" -le 1 ]] || { echo "BETTER_AUTH_SECRET is duplicated in the runtime environment." >&2; return 1; }
  value="$(awk -F= '$1 == "BETTER_AUTH_SECRET" { sub(/^[^=]*=/, ""); print }' "$source_file")"
  if [[ "$value" == \"*\" && ${#value} -ge 2 ]]; then value="${value#\"}"; value="${value%\"}"; fi
  if [[ "$value" == \'*\' && ${#value} -ge 2 ]]; then value="${value#\'}"; value="${value%\'}"; fi
  case "$value" in
    change_me|replace_with_long_random_secret|replace_with_strong_database_password|replace_with_at_least_32_random_characters|bodycast-local-development-only-secret-change-me|bodycast-ci-only-auth-secret-not-for-deployment|integration-test-secret|fixture-better-auth-secret-0123456789|fixture-ios-shortcut-secret|isolated-test-shortcut-key-000000|isolated-auth-test-secret-with-32-characters|isolated-work-interval-auth-secret-with-32-characters|a-long-test-secret|a-long-model-test-secret)
      value=""
      ;;
  esac
  if [[ "$value" =~ ^[A-Za-z0-9_+/=-]{32,}$ ]]; then
    printf '%s' "$value"
  else
    openssl rand -hex 32
  fi
}

current_app_ready_marker_matches() {
  local app_sha="$1"
  [[ "$app_sha" =~ ^[a-f0-9]{40}$ \
    && "$BODYCAST_MARKER_STATE" == "app-ready" \
    && "$BODYCAST_MARKER_RELEASE_SHA" == "$app_sha" ]]
}

if [[ "${BODYCAST_AUTH_CONFIG_TEST_ONLY:-}" == "1" ]]; then
  if [[ "$#" == 2 && "$1" == "--select-secret-test" ]]; then
    select_better_auth_secret "$2"
    exit 0
  fi
  if [[ "$#" == 4 && "$1" == "--verify-pinned-file-test" ]]; then
    verify_pinned_release_file "$2" "$3" "$4"
    exit $?
  fi
  if [[ "$#" == 10 && "$1" == "--stage-release-helper-test" ]]; then
    RELEASE_HELPER_DIR="$2"
    RELEASE_MARKER_SHA256="$3"
    SCHEMA_HANDOFF_SHA256="$4"
    APP_CAPABILITIES_SHA256="$5"
    MIGRATION_MANIFESTS_SHA256="$6"
    BODYCAST_RELEASE_MARKER_B64="$(base64 -w0 < "$7")"
    BODYCAST_SCHEMA_HANDOFF_B64="$(base64 -w0 < "$8")"
    BODYCAST_APP_CAPABILITIES_B64="$(base64 -w0 < "$9")"
    BODYCAST_MIGRATION_MANIFESTS_B64="$(base64 -w0 < "${10}")"
    mkdir -p -- "$RELEASE_HELPER_DIR"
    stage_release_helper_package "$RELEASE_HELPER_DIR"
    exit $?
  fi
  if [[ "$#" == 4 && "$1" == "--stage-compose-test" ]]; then
    RELEASE_HELPER_DIR="$2"
    PROD_COMPOSE_SHA256="$3"
    BODYCAST_PROD_COMPOSE_B64="$(base64 -w0 < "$4")"
    mkdir -p -- "$RELEASE_HELPER_DIR"
    stage_pinned_release_helper "$RELEASE_HELPER_DIR" docker-compose.prod.yml \
      "$PROD_COMPOSE_SHA256" "$BODYCAST_PROD_COMPOSE_B64"
    exit $?
  fi
  if [[ "$#" == 4 && "$1" == "--public-route-state-test" ]]; then
    public_route_state "$2" "$3" "$4"
    exit $?
  fi
  if [[ "$#" == 4 && "$1" == "--current-app-ready-marker-test" ]]; then
    BODYCAST_MARKER_STATE="$2"
    BODYCAST_MARKER_RELEASE_SHA="$3"
    current_app_ready_marker_matches "$4"
    exit $?
  fi
  if [[ "$#" == 2 && "$1" == "--select-public-otp-daily-limit-test" ]]; then
    select_public_otp_daily_limit "$2"
    exit $?
  fi
  [[ "$#" == 3 && "$1" == "--rewrite-test" ]] || exit 2
  rewrite_runtime_env "$2" "$3"
  exit 0
fi

TEMP_ROOT=""
RELEASE_HELPER_DIR=""
TEMP_ENV=""
BACKUP_FILE=""
committed=0
cleanup() {
  local status=$? rollback_tmp
  trap - EXIT INT TERM HUP
  if (( status != 0 )); then
    printf 'auth_config_failure_stage=%s\n' "$FAILURE_STAGE" || true
  fi
  if [[ "$committed" == "1" && -f "$BACKUP_FILE" && ! -L "$BACKUP_FILE" ]]; then
    rollback_tmp="$(mktemp "$DEPLOY_PATH/.env.bodycast-auth-rollback.XXXXXX")"
    cp -- "$BACKUP_FILE" "$rollback_tmp"
    chmod 600 "$rollback_tmp"
    sync -f "$rollback_tmp"
    mv -fT -- "$rollback_tmp" "$ENV_FILE"
    sync -f "$DEPLOY_PATH"
    committed=0
    rm -f -- "$BACKUP_FILE"
    echo "Previous Auth runtime configuration restored." >&2
  elif [[ "$committed" == "0" && -n "$BACKUP_FILE" ]]; then
    rm -f -- "$BACKUP_FILE"
  fi
  [[ -z "$TEMP_ENV" ]] || rm -f -- "$TEMP_ENV"
  [[ -z "$TEMP_ROOT" ]] || rm -rf -- "$TEMP_ROOT"
  [[ -z "$RELEASE_HELPER_DIR" ]] || rm -rf -- "$RELEASE_HELPER_DIR"
  [[ "$committed" != "2" || -z "$BACKUP_FILE" ]] || rm -f -- "$BACKUP_FILE"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

FAILURE_STAGE=input_validation
decode_input() {
  [[ "${!1-}" =~ ^[A-Za-z0-9+/]*={0,2}$ ]] || {
    echo "Protected configuration input is malformed." >&2
    return 1
  }
  printf '%s' "${!1}" | base64 --decode
}

DEPLOY_PATH="$(decode_input BODYCAST_DEPLOY_PATH_B64)"
APP_HOST="$(decode_input BODYCAST_APP_HOST_B64)"
BREVO_API_KEY="$(decode_input BODYCAST_BREVO_API_KEY_B64)"
RELEASE_SHA="${BODYCAST_RELEASE_SHA:-}"
RUN_ID="${BODYCAST_WORKFLOW_RUN_ID:-}"
RUN_ATTEMPT="${BODYCAST_WORKFLOW_RUN_ATTEMPT:-}"
RELEASE_LOCK_SHA256="${BODYCAST_RELEASE_LOCK_SHA256:-}"
RELEASE_MARKER_SHA256="${BODYCAST_RELEASE_MARKER_SHA256:-}"
SCHEMA_HANDOFF_SHA256="${BODYCAST_SCHEMA_HANDOFF_SHA256:-}"
APP_CAPABILITIES_SHA256="${BODYCAST_APP_CAPABILITIES_SHA256:-}"
MIGRATION_MANIFESTS_SHA256="${BODYCAST_MIGRATION_MANIFESTS_SHA256:-}"
PROD_COMPOSE_SHA256="${BODYCAST_PROD_COMPOSE_SHA256:-}"
unset BODYCAST_DEPLOY_PATH_B64 BODYCAST_APP_HOST_B64 BODYCAST_BREVO_API_KEY_B64

[[ "$DEPLOY_PATH" == "/srv/bodycast" && "$APP_HOST" == "bodycast.ihorhub.eu" \
  && "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ \
  && "$RUN_ID" =~ ^[1-9][0-9]{0,19}$ \
  && "$RUN_ATTEMPT" =~ ^[1-9][0-9]{0,19}$ \
  && "$RELEASE_LOCK_SHA256" =~ ^[0-9a-f]{64}$ \
  && "$RELEASE_MARKER_SHA256" =~ ^[0-9a-f]{64}$ \
  && "$SCHEMA_HANDOFF_SHA256" =~ ^[0-9a-f]{64}$ \
  && "$APP_CAPABILITIES_SHA256" =~ ^[0-9a-f]{64}$ \
  && "$MIGRATION_MANIFESTS_SHA256" =~ ^[0-9a-f]{64}$ \
  && "$PROD_COMPOSE_SHA256" =~ ^[0-9a-f]{64}$ \
  && "$BREVO_API_KEY" =~ ^[A-Za-z0-9_-]{20,}$ ]] || {
  echo "Pinned production Auth configuration inputs are invalid." >&2
  exit 1
}

FAILURE_STAGE=checkout_validation
DEPLOY_CANONICAL="$(realpath -e -- "$DEPLOY_PATH")"
[[ "$DEPLOY_CANONICAL" == "$DEPLOY_PATH" && -d "$DEPLOY_PATH" && ! -L "$DEPLOY_PATH" ]] || {
  echo "The configured BodyCast deployment path is not canonical." >&2
  exit 1
}
GIT_ROOT="$(git -C "$DEPLOY_PATH" rev-parse --show-toplevel 2>/dev/null)"
GIT_DIR="$(git -C "$DEPLOY_PATH" rev-parse --absolute-git-dir 2>/dev/null)"
[[ "$GIT_ROOT" == "$DEPLOY_PATH" && -d "$GIT_DIR" && ! -L "$GIT_DIR" ]] || {
  echo "The configured path is not the BodyCast Git checkout." >&2
  exit 1
}
ORIGIN_URL="$(git -C "$DEPLOY_PATH" remote get-url origin)"
[[ "$ORIGIN_URL" == "git@github.com:krustallik/body-model.git" || "$ORIGIN_URL" == "https://github.com/krustallik/body-model.git" ]] || {
  echo "The configured checkout is not the canonical BodyCast repository." >&2
  exit 1
}
# Reuse only release primitives whose bytes match exact main. The server
# checkout may serve an older app SHA, so its HEAD is intentionally not pinned.
FAILURE_STAGE=release_lock_validation
verify_pinned_release_file "$DEPLOY_PATH/scripts/production-release-lock.sh" "$RELEASE_LOCK_SHA256" "lock" || exit 1
cd -- "$DEPLOY_PATH"
[[ "$(git rev-parse --absolute-git-dir 2>/dev/null)" == "$GIT_DIR" ]] || {
  echo "The working directory does not resolve to the pinned BodyCast Git metadata." >&2
  exit 1
}
source "$DEPLOY_PATH/scripts/production-release-lock.sh"
bodycast_acquire_production_release_lock

# Recheck checkout state only after serialization with release writers.
[[ "$(git rev-parse --show-toplevel 2>/dev/null)" == "$DEPLOY_PATH" \
  && "$(git rev-parse --absolute-git-dir 2>/dev/null)" == "$GIT_DIR" \
  && -z "$(git status --porcelain=v1 --untracked-files=all)" ]] || {
  echo "The BodyCast checkout changed or is dirty under the release lock." >&2
  exit 1
}
FAILURE_STAGE=release_lock_revalidation
verify_pinned_release_file "$DEPLOY_PATH/scripts/production-release-lock.sh" "$RELEASE_LOCK_SHA256" "lock" || exit 1
FAILURE_STAGE=release_marker_validation
RELEASE_HELPER_DIR="$(mktemp -d /var/tmp/bodycast-auth-release-helpers.XXXXXX)"
chmod 700 "$RELEASE_HELPER_DIR"
stage_release_helper_package "$RELEASE_HELPER_DIR" || exit 1
FAILURE_STAGE=schema_handoff_validation
verify_pinned_release_file "$RELEASE_HELPER_DIR/production-schema-deploy-handoff.mjs" "$SCHEMA_HANDOFF_SHA256" "schema handoff validator" || exit 1
FAILURE_STAGE=app_capabilities_validation
verify_pinned_release_file "$RELEASE_HELPER_DIR/production-app-capabilities.mjs" "$APP_CAPABILITIES_SHA256" "app capabilities dependency" || exit 1
FAILURE_STAGE=production_compose_validation
stage_pinned_release_helper "$RELEASE_HELPER_DIR" docker-compose.prod.yml \
  "$PROD_COMPOSE_SHA256" "${BODYCAST_PROD_COMPOSE_B64:-}" || exit 1
verify_pinned_release_file "$RELEASE_HELPER_DIR/docker-compose.prod.yml" "$PROD_COMPOSE_SHA256" "production Compose" || exit 1

FAILURE_STAGE=deploy_key_validation
if [[ "$ORIGIN_URL" == "git@github.com:krustallik/body-model.git" ]]; then
  GITHUB_DEPLOY_KEY="/root/.ssh/bodycast_github_deploy"
  [[ -f "$GITHUB_DEPLOY_KEY" && ! -L "$GITHUB_DEPLOY_KEY" \
    && "$(stat -c '%u' "$GITHUB_DEPLOY_KEY")" == "0" \
    && ( "$(stat -c '%a' "$GITHUB_DEPLOY_KEY")" == "600" || "$(stat -c '%a' "$GITHUB_DEPLOY_KEY")" == "400" ) ]] || {
    echo "The root-only read-only BodyCast GitHub deploy key is unavailable or unsafe." >&2
    exit 1
  }
  export GIT_SSH_COMMAND="ssh -i $GITHUB_DEPLOY_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes"
fi
FAILURE_STAGE=remote_main_verification
export GIT_TERMINAL_PROMPT=0
REMOTE_MAIN="$(git -C "$DEPLOY_PATH" ls-remote origin refs/heads/main | awk 'NR == 1 { print $1 }')" || {
  echo "The current BodyCast main SHA could not be verified from the production checkout." >&2
  exit 1
}
[[ "$REMOTE_MAIN" == "$RELEASE_SHA" ]] || {
  echo "Production configuration candidate is no longer the exact current main SHA." >&2
  exit 1
}

FAILURE_STAGE=runtime_env_validation
ENV_FILE="$DEPLOY_PATH/.env"
[[ -f "$ENV_FILE" && ! -L "$ENV_FILE" && "$(stat -c '%u' "$ENV_FILE")" == "0" ]] || {
  echo "The BodyCast runtime environment file is absent or not root-owned." >&2
  exit 1
}
ENV_MODE="$(stat -c '%a' "$ENV_FILE")"
[[ "$ENV_MODE" =~ ^[0-7]{3,4}$ ]] && (( (8#$ENV_MODE & 0022) == 0 )) || {
  echo "The BodyCast runtime environment file has unsafe write permissions." >&2
  exit 1
}
ENV_DIGEST_BEFORE="$(sha256sum "$ENV_FILE" | awk '{print $1}')"

TEMP_ROOT="$(mktemp -d /var/tmp/bodycast-auth-config.XXXXXX)"
chmod 700 "$TEMP_ROOT"
capture_public_state() {
  local tag="$1" home_status home_state api_status api_state
  command -v curl >/dev/null 2>&1 || { echo "HTTPS state probe is unavailable." >&2; return 1; }
  home_status="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 15 \
    --dump-header "$TEMP_ROOT/${tag}-home.headers" --output "$TEMP_ROOT/${tag}-home.body" \
    --write-out '%{http_code}' "https://$APP_HOST/" 2>"$TEMP_ROOT/${tag}-home.err")" || {
    echo "The current BodyCast HTTPS endpoint is unavailable." >&2; return 1;
  }
  home_state="$(public_route_state "$home_status" "$TEMP_ROOT/${tag}-home.headers" "$TEMP_ROOT/${tag}-home.body")" || {
    echo "The current BodyCast website state could not be verified." >&2; return 1;
  }
  api_status="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 10 \
    --dump-header "$TEMP_ROOT/${tag}-health.headers" --output "$TEMP_ROOT/${tag}-health.body" \
    --write-out '%{http_code}' "https://$APP_HOST/api/health" 2>"$TEMP_ROOT/${tag}-health.err")" || {
    echo "The current BodyCast health endpoint is unavailable." >&2; return 1;
  }
  api_state="$(public_route_state "$api_status" "$TEMP_ROOT/${tag}-health.headers" "$TEMP_ROOT/${tag}-health.body")" || {
    echo "The current BodyCast health endpoint state could not be verified." >&2; return 1;
  }
  if [[ "$home_state" == "serving" ]]; then
    [[ "$api_state" == "serving" ]] && grep -Fq '"status":"ok"' "$TEMP_ROOT/${tag}-health.body" || {
      echo "The current BodyCast health API is not healthy." >&2; return 1;
    }
  elif [[ "$api_state" != "$home_state" ]]; then
    echo "The current BodyCast maintenance response is inconsistent across routes." >&2
    return 1
  fi
  printf '%s' "$home_state"
}

assert_public_state() {
  local tag="$1" expected="$2" actual
  actual="$(capture_public_state "$tag")" || return 1
  [[ "$actual" == "$expected" ]] || {
    echo "The public BodyCast route changed state during Auth configuration." >&2
    return 1
  }
}

app_state() {
  docker inspect --format '{{.Id}}|{{.State.Running}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.RestartCount}}|{{json .Config.Env}}' bodycast-app-prod 2>/dev/null
}
db_state() {
  docker inspect --format '{{.Id}}|{{.State.Running}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.RestartCount}}' bodycast-db-prod 2>/dev/null
}

FAILURE_STAGE=live_container_validation
APP_BEFORE="$(app_state)" || { echo "The existing BodyCast app container is unavailable." >&2; exit 1; }
DB_BEFORE="$(db_state)" || { echo "The existing BodyCast PostgreSQL container is unavailable." >&2; exit 1; }
APP_ID_BEFORE="${APP_BEFORE%%|*}"
DB_ID_BEFORE="${DB_BEFORE%%|*}"
[[ "${APP_BEFORE#*|}" == true\|healthy\|* && "${DB_BEFORE#*|}" == true\|healthy\|* ]] || {
  echo "The existing BodyCast app or PostgreSQL is not healthy; runtime configuration was not changed." >&2
  exit 1
}
APP_RELEASE_SHA="$(docker inspect --format '{{index .Config.Labels "org.bodycast.release-sha"}}' bodycast-app-prod 2>/dev/null)" || {
  echo "The existing BodyCast app release SHA could not be verified." >&2; exit 1;
}
[[ "$APP_RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]] || {
  echo "The existing BodyCast app release SHA is invalid." >&2; exit 1;
}

# Auth configuration may run during a held app-ready handoff. Keep that
# marker intact and require it to identify the healthy live app exactly.
source "$RELEASE_HELPER_DIR/production-release-marker.sh"
RELEASE_MARKER_SHA=""
RELEASE_MARKER_DIGEST=""
if read_bodycast_release_marker; then
  current_app_ready_marker_matches "$APP_RELEASE_SHA" || {
    echo "Auth configuration requires an app-ready marker for the healthy live app." >&2
    exit 1
  }
  RELEASE_MARKER_SHA="$BODYCAST_MARKER_RELEASE_SHA"
  RELEASE_MARKER_DIGEST="$(sha256sum "$BODYCAST_MARKER_FILE_PATH" | awk '{print $1}')"
  [[ "$RELEASE_MARKER_DIGEST" =~ ^[a-f0-9]{64}$ ]] || {
    echo "The live app-ready marker digest is invalid." >&2; exit 1;
  }
else
  marker_status=$?
  [[ "$marker_status" == 1 ]] || {
    echo "Production release marker state is ambiguous." >&2
    exit 1
  }
fi
FAILURE_STAGE=public_endpoint_validation
PUBLIC_STATE_BEFORE="$(capture_public_state before)" || exit 1

FAILURE_STAGE=proxy_validation
CADDY_IDS="$(docker ps -aq --filter name=caddy)"
CADDY_MATCHES=0
CADDY_IP=""
while IFS= read -r caddy_id; do
  [[ -n "$caddy_id" ]] || continue
  caddy_name="$(docker inspect --format '{{.Name}}' "$caddy_id" 2>/dev/null | sed 's#^/##')"
  caddy_state="$(docker inspect --format '{{.State.Running}}' "$caddy_id" 2>/dev/null || true)"
  caddy_ip="$(docker inspect --format '{{with index .NetworkSettings.Networks "gymbeam-internal"}}{{.IPAddress}}{{end}}' "$caddy_id" 2>/dev/null || true)"
  if [[ "$caddy_name" =~ [Cc][Aa][Dd][Dd][Yy] && "$caddy_state" == true && "$caddy_ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
    CADDY_MATCHES=$((CADDY_MATCHES + 1))
    CADDY_IP="$caddy_ip"
  fi
done <<< "$CADDY_IDS"
[[ "$CADDY_MATCHES" == 1 ]] || {
  echo "The verified BodyCast reverse proxy is not running on its configured Docker network." >&2
  exit 1
}

FAILURE_STAGE=runtime_env_content_validation
DB_LINES_BEFORE="$(awk -F= '$1 == "DATABASE_URL" { count++; print } END { if (count != 1) exit 1 }' "$ENV_FILE")" || {
  echo "DATABASE_URL must occur exactly once in the existing runtime environment." >&2; exit 1;
}
SHORTCUT_LINES_BEFORE="$(awk -F= '$1 == "IOS_SHORTCUT_API_KEY" { count++; print } END { if (count != 1) exit 1 }' "$ENV_FILE")" || {
  echo "IOS_SHORTCUT_API_KEY must occur exactly once in the existing runtime environment." >&2; exit 1;
}
BETTER_AUTH_SECRET="$(select_better_auth_secret "$ENV_FILE")"
AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT="$(select_public_otp_daily_limit "$ENV_FILE")"

BETTER_AUTH_URL="https://$APP_HOST"
AUTH_TRUSTED_ORIGINS="https://$APP_HOST"
AUTH_TRUSTED_PROXIES="$CADDY_IP/32"
AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=false
AUTH_PUBLIC_REGISTRATION_ENABLED=true
BREVO_SENDER_EMAIL="no-reply@ihorhub.eu"
BREVO_SENDER_NAME="BodyCast"
LEGACY_IOS_SHORTCUT_ENABLED=true
export BETTER_AUTH_SECRET BETTER_AUTH_URL AUTH_TRUSTED_ORIGINS AUTH_TRUSTED_PROXIES \
  AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED AUTH_PUBLIC_REGISTRATION_ENABLED \
  AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT \
  BREVO_API_KEY BREVO_SENDER_EMAIL BREVO_SENDER_NAME LEGACY_IOS_SHORTCUT_ENABLED

CANDIDATE_ENV="$TEMP_ROOT/.env"
rewrite_runtime_env "$ENV_FILE" "$CANDIDATE_ENV"
chmod 600 "$CANDIDATE_ENV"
CANDIDATE_DIGEST="$(sha256sum "$CANDIDATE_ENV" | awk '{print $1}')"
[[ "$(awk -F= '$1 == "DATABASE_URL" { count++; print } END { if (count != 1) exit 1 }' "$CANDIDATE_ENV")" == "$DB_LINES_BEFORE" \
  && "$(awk -F= '$1 == "IOS_SHORTCUT_API_KEY" { count++; print } END { if (count != 1) exit 1 }' "$CANDIDATE_ENV")" == "$SHORTCUT_LINES_BEFORE" ]] || {
  echo "The candidate environment did not preserve database and Shortcut entries exactly." >&2; exit 1;
}

FAILURE_STAGE=candidate_compose_validation
COMPOSE_DIR="$TEMP_ROOT/compose"
mkdir -m 700 "$COMPOSE_DIR"
cp -- "$RELEASE_HELPER_DIR/docker-compose.prod.yml" "$COMPOSE_DIR/docker-compose.prod.yml"
cp -- "$CANDIDATE_ENV" "$COMPOSE_DIR/.env"
chmod 600 "$COMPOSE_DIR/.env"
COMPOSE_JSON="$TEMP_ROOT/compose.json"
if ! docker compose --project-directory "$COMPOSE_DIR" --env-file "$COMPOSE_DIR/.env" \
  -f "$COMPOSE_DIR/docker-compose.prod.yml" config --format json > "$COMPOSE_JSON" 2> "$TEMP_ROOT/compose.err"; then
  echo "Candidate production Compose configuration failed validation." >&2
  exit 1
fi
chmod 600 "$COMPOSE_JSON"

validate_candidate() {
  local runtime_json="$1" result="$2"
  if {
    base64 -w0 < "$COMPOSE_JSON"
    printf '\n'
    printf '%s' "$runtime_json" | base64 -w0
    printf '\n%s\n' "$CADDY_IP"
  } | docker exec --interactive --env "BODYCAST_CONFIG_APP_HOST=$APP_HOST" bodycast-app-prod node --input-type=module -e '
let input = "";
for await (const chunk of process.stdin) input += chunk;
const lines = input.trim().split(/\r?\n/);
const report = Object.create(null);
const yes = (key, value) => { report[key] = value ? "yes" : "no"; };
let ready = false;
try {
  if (lines.length !== 3) throw new Error("input");
  const doc = JSON.parse(Buffer.from(lines[0], "base64").toString("utf8"));
  const live = new Map(JSON.parse(Buffer.from(lines[1], "base64").toString("utf8")).map((item) => {
    const at = item.indexOf("="); return [item.slice(0, at), item.slice(at + 1)];
  }));
  const caddyIp = lines[2];
  const env = doc?.services?.app?.environment;
  if (!env || typeof env !== "object" || Array.isArray(env)) throw new Error("compose");
  const origin = `https://${process.env.BODYCAST_CONFIG_APP_HOST}`;
  const secretValid = typeof env.BETTER_AUTH_SECRET === "string" && /^[A-Za-z0-9_+\/=\-]{32,}$/.test(env.BETTER_AUTH_SECRET);
  const origins = String(env.AUTH_TRUSTED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  const proxies = String(env.AUTH_TRUSTED_PROXIES ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  yes("auth_config_node_env_production", env.NODE_ENV === "production");
  yes("auth_config_secret_valid", secretValid);
  yes("auth_config_url_matches", env.BETTER_AUTH_URL === origin);
  yes("auth_config_origins_valid", origins.length > 0 && origins.every((value) => value === origin));
  const { isIP } = await import("node:net");
  yes("auth_config_proxy_matches_caddy", isIP(caddyIp) === 4 && proxies.length === 1 && proxies[0] === `${caddyIp}/32`);
  yes("auth_config_bootstrap_disabled", env.AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED === "false");
  yes("auth_config_public_registration_enabled", env.AUTH_PUBLIC_REGISTRATION_ENABLED === "true");
  const sharedEmailLimit = Number(env.AUTH_EMAIL_DAILY_LIMIT ?? 250);
  const publicOtpLimit = Number(env.AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT);
  yes("auth_config_public_otp_quota_valid", Number.isInteger(sharedEmailLimit) && sharedEmailLimit >= 2 && sharedEmailLimit <= 100000
    && Number.isInteger(publicOtpLimit) && publicOtpLimit >= 1 && publicOtpLimit < sharedEmailLimit && publicOtpLimit <= 100000);
  yes("auth_config_brevo_configured", typeof env.BREVO_API_KEY === "string" && env.BREVO_API_KEY.length > 0
    && env.BREVO_SENDER_EMAIL === "no-reply@ihorhub.eu" && env.BREVO_SENDER_NAME === "BodyCast");
  yes("auth_config_legacy_shortcut_enabled", env.LEGACY_IOS_SHORTCUT_ENABLED === "true");
  yes("auth_config_database_url_unchanged", env.DATABASE_URL === live.get("DATABASE_URL"));
  yes("auth_config_shortcut_key_unchanged", env.IOS_SHORTCUT_API_KEY === live.get("IOS_SHORTCUT_API_KEY"));
  if (!Object.values(report).every((value) => value === "yes")) throw new Error("static");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const headers = { "api-key": env.BREVO_API_KEY, accept: "application/json" };
    const get = (path) => fetch(`https://api.brevo.com/v3/${path}`, {
      method: "GET", headers, redirect: "error", cache: "no-store", signal: controller.signal,
    });
    const [accountResponse, senderResponse, domainResponse, reportResponse] = await Promise.all([
      get("account"), get("senders"), get("senders/domains"), get("smtp/statistics/reports?days=1&limit=1"),
    ]);
    report.auth_config_brevo_api_status = "account=" + accountResponse.status
      + ",senders=" + senderResponse.status + ",domains=" + domainResponse.status
      + ",smtp_report=" + reportResponse.status;
    yes("auth_config_brevo_api", [accountResponse, senderResponse, domainResponse, reportResponse].every((response) => response.ok));
    const account = accountResponse.ok ? await accountResponse.json() : {};
    const senders = senderResponse.ok ? await senderResponse.json() : {};
    const domains = domainResponse.ok ? await domainResponse.json() : {};
    const activeSender = Array.isArray(senders?.senders) && senders.senders.some((sender) =>
      sender?.email?.toLowerCase() === env.BREVO_SENDER_EMAIL.toLowerCase()
        && sender?.name === env.BREVO_SENDER_NAME && sender?.active === true);
    const domainAuthenticated = Array.isArray(domains?.domains) && domains.domains.some((domain) =>
      domain?.domain_name?.toLowerCase() === "ihorhub.eu" && domain?.authenticated === true && domain?.verified === true);
    const credits = Array.isArray(account?.plan) ? account.plan.filter((item) => item?.creditsType === "sendLimit") : [];
    const creditStatus = credits.length === 0 ? "not_reported"
      : credits.some((item) => Number(item?.credits) > 0) ? "positive" : "zero";
    yes("auth_config_brevo_sender_active", activeSender);
    yes("auth_config_brevo_domain_authenticated", domainAuthenticated);
    yes("auth_config_brevo_transactional_relay_enabled", account?.relay?.enabled === true);
    yes("auth_config_brevo_transactional_stats_available", reportResponse.ok);
    report.auth_config_brevo_send_limit_status = creditStatus;
    ready = activeSender && domainAuthenticated && account?.relay?.enabled === true
      && reportResponse.ok && creditStatus === "positive";
    yes("auth_config_candidate_ready", ready);
  } finally { clearTimeout(timeout); }
} catch {
  if (!("auth_config_candidate_ready" in report)) yes("auth_config_candidate_ready", false);
  if (!("auth_config_brevo_api" in report)) report.auth_config_brevo_api = "not_verified";
  if (!("auth_config_brevo_api_status" in report)) report.auth_config_brevo_api_status = "network_or_response_error";
}
for (const [key, value] of Object.entries(report)) process.stdout.write(`${key}=${value}\n`);
if (!ready || !Object.entries(report).every(([key, value]) => key.endsWith("_candidate_ready") ? value === "yes"
  : value === "yes" || key === "auth_config_brevo_send_limit_status" || key === "auth_config_brevo_api_status")) process.exitCode = 1;
' > "$result" 2>/dev/null; then
    return 0
  else
    [[ ! -f "$result" ]] || cat "$result"
    echo "Candidate Auth/Brevo configuration validation failed; provider response details were suppressed." >&2
    return 1
  fi
}

FAILURE_STAGE=candidate_validation
VALIDATION_RESULT="$TEMP_ROOT/validation.result"
# Extract the existing live container environment without exposing it in output.
RUNTIME_JSON="$(docker inspect --format '{{json .Config.Env}}' bodycast-app-prod 2>/dev/null)" || {
  echo "The existing app runtime environment could not be inspected." >&2; exit 1;
}
if ! validate_candidate "$RUNTIME_JSON" "$VALIDATION_RESULT"; then exit 1; fi

# Keep an owner-only rollback copy until the on-disk config has passed its
# post-commit Compose/provider checks. The currently serving container is never restarted.
FAILURE_STAGE=atomic_update
BACKUP_CANDIDATE="$DEPLOY_PATH/.env.bodycast-auth-backup.${RUN_ID}.${RUN_ATTEMPT}"
[[ ! -e "$BACKUP_CANDIDATE" && ! -L "$BACKUP_CANDIDATE" ]] || {
  echo "A prior Auth configuration recovery copy exists; refusing to overwrite it." >&2
  exit 1
}
BACKUP_FILE="$BACKUP_CANDIDATE"
[[ "$(sha256sum "$ENV_FILE" | awk '{print $1}')" == "$ENV_DIGEST_BEFORE" ]] || {
  echo "The BodyCast runtime environment changed during candidate validation; refusing to overwrite it." >&2
  exit 1
}
cp -p -- "$ENV_FILE" "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"
sync -f "$BACKUP_FILE"
[[ "$(sha256sum "$BACKUP_FILE" | awk '{print $1}')" == "$ENV_DIGEST_BEFORE" ]] || {
  echo "The Auth runtime recovery copy does not match the original environment." >&2
  exit 1
}
TEMP_ENV="$(mktemp "$DEPLOY_PATH/.env.bodycast-auth-new.XXXXXX")"
chmod 600 "$TEMP_ENV"
rewrite_runtime_env "$BACKUP_FILE" "$TEMP_ENV"
[[ "$(sha256sum "$TEMP_ENV" | awk '{print $1}')" == "$CANDIDATE_DIGEST" ]] || {
  echo "The final Auth candidate differs from the previously validated configuration." >&2
  exit 1
}
[[ "$(awk -F= '$1 == "DATABASE_URL" { count++; print } END { if (count != 1) exit 1 }' "$TEMP_ENV")" == "$DB_LINES_BEFORE" \
  && "$(awk -F= '$1 == "IOS_SHORTCUT_API_KEY" { count++; print } END { if (count != 1) exit 1 }' "$TEMP_ENV")" == "$SHORTCUT_LINES_BEFORE" ]] || {
  rm -f -- "$TEMP_ENV"
  echo "Runtime environment preservation check failed before commit." >&2
  exit 1
}
[[ "$(sha256sum "$ENV_FILE" | awk '{print $1}')" == "$ENV_DIGEST_BEFORE" ]] || {
  echo "The BodyCast runtime environment changed before atomic commit; refusing to overwrite it." >&2
  exit 1
}
[[ "$(sha256sum "$BACKUP_FILE" | awk '{print $1}')" == "$ENV_DIGEST_BEFORE" ]] || {
  echo "The Auth runtime recovery copy changed before atomic commit; refusing to overwrite the environment." >&2
  exit 1
}
sync -f "$TEMP_ENV"
committed=1
mv -fT -- "$TEMP_ENV" "$ENV_FILE"
sync -f "$DEPLOY_PATH"
FAILURE_STAGE=post_commit_validation
# Re-render the committed file and repeat all candidate checks before removing
# the recovery copy. This remains read-only with respect to Docker and PostgreSQL.
cp -- "$ENV_FILE" "$COMPOSE_DIR/.env"
chmod 600 "$COMPOSE_DIR/.env"
if ! docker compose --project-directory "$COMPOSE_DIR" --env-file "$COMPOSE_DIR/.env" \
  -f "$COMPOSE_DIR/docker-compose.prod.yml" config --format json > "$COMPOSE_JSON" 2> "$TEMP_ROOT/compose-post.err"; then
  echo "Committed Auth environment failed Compose validation; restoring the previous configuration." >&2
  exit 1
fi
chmod 600 "$COMPOSE_JSON"
if ! validate_candidate "$RUNTIME_JSON" "$VALIDATION_RESULT"; then
  echo "Committed Auth environment failed provider validation; restoring the previous configuration." >&2
  exit 1
fi
assert_public_state after "$PUBLIC_STATE_BEFORE" || { echo "Public state changed during configuration; restoring the previous configuration." >&2; exit 1; }

APP_AFTER="$(app_state)" || { echo "The existing app container disappeared during configuration." >&2; exit 1; }
DB_AFTER="$(db_state)" || { echo "PostgreSQL disappeared during configuration." >&2; exit 1; }
[[ "${APP_AFTER%%|*}" == "$APP_ID_BEFORE" && "${DB_AFTER%%|*}" == "$DB_ID_BEFORE" \
  && "$APP_AFTER" == "$APP_BEFORE" && "$DB_AFTER" == "$DB_BEFORE" ]] || {
  echo "A BodyCast container changed during Auth configuration; restoring the previous configuration." >&2
  exit 1
}
if [[ -n "$RELEASE_MARKER_SHA" ]]; then
  assert_bodycast_release_marker_matches "$RELEASE_MARKER_SHA" "app-ready" "$RELEASE_MARKER_DIGEST" || {
    echo "The retained app-ready marker changed during Auth configuration; restoring the previous configuration." >&2
    exit 1
  }
fi

cat "$VALIDATION_RESULT"
printf 'auth_config_prepared=yes\ncurrent_live_container_unchanged=yes\ncandidate_runtime_verified=yes\n'
committed=2
rm -f -- "$BACKUP_FILE"
[[ -z "$RELEASE_HELPER_DIR" ]] || rm -rf -- "$RELEASE_HELPER_DIR"
trap - EXIT INT TERM HUP
rm -rf -- "$TEMP_ROOT"
