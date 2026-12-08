#!/usr/bin/env bash
set -Eeuo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
INSPECTOR="$REPO_ROOT/scripts/production-checkout-diagnostic.sh"
IS_LINUX=0
if [[ "$(uname -s)" == Linux ]]; then IS_LINUX=1; fi
FIXTURE_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/bodycast-checkout-diagnostic.XXXXXX")"
trap 'rm -rf -- "$FIXTURE_ROOT"' EXIT
FIXTURE_BIN="$FIXTURE_ROOT/bin"
mkdir -p "$FIXTURE_BIN"

cat > "$FIXTURE_BIN/docker" <<'DOCKER'
#!/usr/bin/env bash
set -Eeuo pipefail
if [[ -n "${DOCKER_EVENTS:-}" ]]; then printf '%s\n' "$*" >> "$DOCKER_EVENTS"; fi
if [[ "$1" == info ]]; then
  [[ "${DOCKER_INFO_FAIL:-0}" == 0 ]] || exit 91
  exit 0
fi
if [[ "$1" == network ]]; then
  if [[ "$#" == 5 && "${2:-}" == inspect && "${3:-}" == --format \
    && "${4:-}" == '{{.Name}}|{{.Driver}}|{{.Scope}}' && "${5:-}" == bridge ]]; then
    [[ "${DOCKER_BRIDGE_NETWORK_FAIL:-0}" == 0 ]] || exit 87
    printf '%s\n' "${DOCKER_BRIDGE_NETWORK_OUTPUT:-bridge|bridge|local}"
    exit 0
  fi
  if [[ "$#" == 5 && "${2:-}" == inspect && "${3:-}" == --format \
    && "${4:-}" == '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' \
    && "${5:-}" == bodycast-backend-prod ]]; then
    [[ "${DOCKER_BACKEND_NETWORK_FAIL:-0}" == 0 ]] || exit 87
    printf '%s\n' "${DOCKER_BACKEND_NETWORK_OUTPUT-bodycast-db-prod}"
    exit 0
  fi
  exit 88
fi
if [[ "$1" == compose ]]; then
  [[ "$#" == 6 && "${2:-}" == -f && "${3:-}" == docker-compose.prod.yml \
    && "${4:-}" == config && "${5:-}" == --format && "${6:-}" == json ]] || exit 89
  if [[ "${DOCKER_COMPOSE_ENV_MISMATCH:-0}" == 1 ]]; then
    sed "s/$AUTH_TEST_BETTER_AUTH_SECRET/different-secret/" "$AUTH_COMPOSE_CONFIG"
  else
    cat "$AUTH_COMPOSE_CONFIG"
  fi
  exit 0
fi
if [[ "$1" == image ]]; then
  case "${2:-}" in
    ls)
      [[ "${DOCKER_IMAGE_LS_FAIL:-0}" == 0 ]] || exit 93
      [[ "${3:-}" == --no-trunc && "${4:-}" == --format && "${5:-}" == '{{.ID}}' \
        && "${6:-}" == bodycast-app:deploy-rollback && "$#" == 6 ]] || exit 94
      [[ -z "${DOCKER_IMAGE_LIST_OUTPUT:-}" ]] || printf '%s\n' "$DOCKER_IMAGE_LIST_OUTPUT"
      exit 0
      ;;
    inspect)
      if [[ "${3:-}" == --format \
        && "${4:-}" == '{{range $key, $value := .Config.Labels}}{{if eq $key "org.bodycast.release-sha"}}__BODYCAST_SHA_PRESENT__{{$value}}{{end}}{{end}}__BODYCAST_SHA_END__' \
        && ("${5:-}" == sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
          || "${5:-}" == sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee) && "$#" == 5 ]]; then
        [[ "${DOCKER_APP_IMAGE_INSPECT_FAIL:-0}" == 0 ]] || exit 97
        if [[ "${DOCKER_APP_IMAGE_RELEASE_LABEL_PRESENT:-1}" == 0 ]]; then
          printf '__BODYCAST_SHA_END__\n'
        elif [[ "${5:-}" == sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee ]]; then
          printf '__BODYCAST_SHA_PRESENT__%s__BODYCAST_SHA_END__\n' "${DOCKER_WORKER_IMAGE_RELEASE_SHA-1111111111111111111111111111111111111111}"
        else
          printf '__BODYCAST_SHA_PRESENT__%s__BODYCAST_SHA_END__\n' "${DOCKER_APP_IMAGE_RELEASE_SHA-1111111111111111111111111111111111111111}"
        fi
        exit 0
      fi
      [[ "${DOCKER_IMAGE_INSPECT_FAIL:-0}" == 0 ]] || exit 95
      [[ "${3:-}" == --format && "${4:-}" == '{{.Id}}' \
        && "${5:-}" == bodycast-app:deploy-rollback && "$#" == 5 ]] || exit 96
      printf '%s\n' "${DOCKER_IMAGE_INSPECT_OUTPUT:-sha256:1111111111111111111111111111111111111111111111111111111111111111}"
      exit 0
      ;;
    *) exit 97 ;;
  esac
fi
if [[ "$1" == ps ]]; then
  [[ "${DOCKER_PS_FAIL:-0}" == 0 ]] || exit 91
  requested=""
  case "${4:-}" in
    name=^/bodycast-app-prod$) requested=bodycast-app-prod ;;
    name=^/bodycast-app-worker-prod$) requested=bodycast-app-worker-prod ;;
    name=^/bodycast-db-prod$) requested=bodycast-db-prod ;;
    name=^/gymbeam-caddy$) requested=gymbeam-caddy ;;
    name=caddy)
      [[ "${5:-}" == --format && "${6:-}" == '{{.Names}}' && "$#" == 6 ]] || exit 98
      [[ -z "${DOCKER_CADDY_NAMES:-gymbeam-caddy}" ]] || printf '%s\n' "${DOCKER_CADDY_NAMES:-gymbeam-caddy}"
      exit 0
      ;;
    *) exit 92 ;;
  esac
  [[ "${DOCKER_PS_PRESENT:-}" == "$requested" ]] && printf '%s\n' "$requested"
  exit 0
fi
if [[ "$1" == logs ]]; then
  [[ "$#" == 4 && "${2:-}" == --since=4h \
    && "${3:-}" == --tail=10002 \
    && ("${4:-}" == bodycast-app-prod || "${4:-}" == bodycast-app-worker-prod \
      || "${4:-}" == bodycast-app-candidate) ]] || exit 87
  [[ "${DOCKER_LOGS_FAIL:-0}" == 0 ]] || exit 88
  if [[ -n "${DOCKER_LOG_FILE:-}" ]]; then
    cat "$DOCKER_LOG_FILE"
  elif [[ "${4:-}" == bodycast-app-worker-prod && -n "${DOCKER_WORKER_LOG_OUTPUT:-}" ]]; then
    printf '%s' "$DOCKER_WORKER_LOG_OUTPUT"
  elif [[ "${4:-}" == bodycast-app-candidate && -n "${DOCKER_CANDIDATE_LOG_OUTPUT:-}" ]]; then
    printf '%s' "$DOCKER_CANDIDATE_LOG_OUTPUT"
  elif [[ -n "${DOCKER_LOG_OUTPUT:-}" ]]; then
    printf '%s' "$DOCKER_LOG_OUTPUT"
  fi
  exit 0
fi
if [[ "$1" == exec ]]; then
  [[ "${DOCKER_EXEC_FAIL:-0}" == 0 ]] || exit 99
  if [[ "${2:-}" == gymbeam-caddy && "${3:-}" == caddy && "${4:-}" == validate ]]; then
    [[ "${DOCKER_CADDY_CONFIG_VALIDATE_FAIL:-0}" == 0 ]]
    exit $?
  fi
  if [[ "${5:-}" == bodycast-app-prod && "${6:-}" == node && "${7:-}" == --input-type=module ]]; then
    [[ "$#" == 7 && "${2:-}" == --interactive && "${3:-}" == --env \
      && "${4:-}" == BODYCAST_AUTH_DIAGNOSTIC_APP_HOST=* ]] || exit 98
    cat > "$AUTH_DIAG_INPUT"
    diagnostic_host="${4#BODYCAST_AUTH_DIAGNOSTIC_APP_HOST=}"
    {
      cat <<'MOCK_FETCH'
globalThis.__bodycastDiagnosticCalls = [];
if (process.env.AUTH_RUNTIME_FIXTURE === "missing_secret") delete process.env.BETTER_AUTH_SECRET;
if (process.env.AUTH_RUNTIME_FIXTURE === "development_secret") process.env.BETTER_AUTH_SECRET = "bodycast-local-development-only-secret-change-me";
if (process.env.AUTH_RUNTIME_FIXTURE === "ci_auth_secret") process.env.BETTER_AUTH_SECRET = "bodycast-ci-only-auth-secret-not-for-deployment";
if (process.env.AUTH_RUNTIME_FIXTURE === "ci_shortcut_key") process.env.IOS_SHORTCUT_API_KEY = "integration-test-secret";
if (process.env.AUTH_RUNTIME_FIXTURE === "committed_fixture_secret") process.env.BETTER_AUTH_SECRET = "fixture-better-auth-secret-0123456789";
if (process.env.AUTH_RUNTIME_FIXTURE === "committed_fixture_shortcut") process.env.IOS_SHORTCUT_API_KEY = "fixture-ios-shortcut-secret";
if (process.env.AUTH_RUNTIME_FIXTURE === "isolated_auth_secret") process.env.BETTER_AUTH_SECRET = "isolated-auth-test-secret-with-32-characters";
if (process.env.AUTH_RUNTIME_FIXTURE === "isolated_work_secret") process.env.BETTER_AUTH_SECRET = "isolated-work-interval-auth-secret-with-32-characters";
if (process.env.AUTH_RUNTIME_FIXTURE === "isolated_shortcut_key") process.env.IOS_SHORTCUT_API_KEY = "isolated-test-shortcut-key-000000";
if (process.env.AUTH_RUNTIME_FIXTURE === "short_test_shortcut_key") process.env.IOS_SHORTCUT_API_KEY = "a-long-test-secret";
if (process.env.AUTH_RUNTIME_FIXTURE === "model_test_shortcut_key") process.env.IOS_SHORTCUT_API_KEY = "a-long-model-test-secret";
if (process.env.AUTH_RUNTIME_FIXTURE === "bad_proxy") process.env.AUTH_TRUSTED_PROXIES = "999.9.9.9/32";
if (process.env.AUTH_RUNTIME_FIXTURE === "signup_enabled") process.env.AUTH_PUBLIC_REGISTRATION_ENABLED = "true";
if (process.env.AUTH_RUNTIME_FIXTURE === "signup_invalid") process.env.AUTH_PUBLIC_REGISTRATION_ENABLED = "disabled";
if (process.env.AUTH_RUNTIME_FIXTURE === "legacy_disabled") process.env.LEGACY_IOS_SHORTCUT_ENABLED = "false";
if (process.env.AUTH_RUNTIME_FIXTURE === "owner_mismatch") process.env.AUTH_PROFILE_ONE_OWNER_EMAIL = "different@example.test";
if (process.env.AUTH_RUNTIME_FIXTURE === "owner_double_dot") process.env.AUTH_PROFILE_ONE_OWNER_EMAIL = "owner@bodycast..com";
if (process.env.AUTH_RUNTIME_FIXTURE === "owner_one_letter_tld") process.env.AUTH_PROFILE_ONE_OWNER_EMAIL = "owner@bodycast.c";
if (process.env.AUTH_RUNTIME_FIXTURE === "sender_double_dot") process.env.BREVO_SENDER_EMAIL = "sender@bodycast..com";
globalThis.fetch = async (url, options = {}) => {
  const method = options.method ?? "GET";
  globalThis.__bodycastDiagnosticCalls.push([String(url), method]);
  if (method !== "GET" || options.headers?.["api-key"] !== process.env.BREVO_API_KEY) return new Response("", { status: 401 });
  if (process.env.AUTH_RUNTIME_FIXTURE === "brevo_rejected") return new Response("", { status: 401 });
  if (String(url) === "https://api.brevo.com/v3/account") return new Response("{}", { status: 200 });
  if (String(url) === "https://api.brevo.com/v3/senders") {
    const active = process.env.AUTH_RUNTIME_FIXTURE !== "sender_inactive";
    return new Response(JSON.stringify({ senders: [{ email: process.env.BREVO_SENDER_EMAIL, name: process.env.BREVO_SENDER_NAME, active }] }), { status: 200 });
  }
  return new Response("", { status: 404 });
};
process.on("beforeExit", () => {
  const calls = globalThis.__bodycastDiagnosticCalls;
  const shouldCheckBrevo = !["missing_secret", "development_secret", "ci_auth_secret", "ci_shortcut_key", "committed_fixture_secret", "committed_fixture_shortcut", "isolated_auth_secret", "isolated_work_secret", "isolated_shortcut_key", "short_test_shortcut_key", "model_test_shortcut_key", "bad_proxy", "signup_enabled", "signup_invalid", "legacy_disabled", "owner_mismatch", "owner_double_dot", "owner_one_letter_tld", "sender_double_dot"].includes(process.env.AUTH_RUNTIME_FIXTURE);
  if (calls.length !== (shouldCheckBrevo ? 2 : 0) || calls.some(([url, method]) => method !== "GET"
    || !["https://api.brevo.com/v3/account", "https://api.brevo.com/v3/senders"].includes(url))) process.exitCode = 93;
});
MOCK_FETCH
      cat "$AUTH_DIAG_INPUT"
    } | env \
      BODYCAST_AUTH_DIAGNOSTIC_APP_HOST="$diagnostic_host" \
      NODE_ENV=production \
      BETTER_AUTH_SECRET="$AUTH_TEST_BETTER_AUTH_SECRET" \
      BETTER_AUTH_URL="https://$diagnostic_host" \
      AUTH_TRUSTED_ORIGINS="https://$diagnostic_host" \
      AUTH_TRUSTED_PROXIES=172.20.0.1/32 \
      AUTH_PROFILE_ONE_OWNER_EMAIL=owner@example.test \
      AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED=true \
      AUTH_PUBLIC_REGISTRATION_ENABLED=false \
      BREVO_API_KEY=fixture-brevo-api-secret \
      BREVO_SENDER_EMAIL=sender@example.test \
      BREVO_SENDER_NAME=BodyCast \
      LEGACY_IOS_SHORTCUT_ENABLED=true \
      IOS_SHORTCUT_API_KEY="$AUTH_TEST_SHORTCUT_KEY" \
      AUTH_RUNTIME_FIXTURE="${AUTH_RUNTIME_FIXTURE:-ready}" \
      node --input-type=module
    exit $?
  fi
  [[ "$#" == 7 && "${2:-}" == --interactive && "${3:-}" == bodycast-db-prod \
    && "${4:-}" == bash && "${5:-}" == -s && "${6:-}" == -- \
    && "${7:-}" == 172.20.0.2 ]] || exit 98
  cat > "$DOCKER_EXEC_INPUT"
  grep -Fq "PGOPTIONS='-c default_transaction_read_only=on" "$DOCKER_EXEC_INPUT" || exit 97
  grep -Fq 'BEGIN READ ONLY;' "$DOCKER_EXEC_INPUT" || exit 96
  grep -Fq 'FROM pg_stat_activity' "$DOCKER_EXEC_INPUT" || exit 65
  grep -Fq "WHEN application_name = 'bodycast-prisma-ddl-guard' THEN 'prisma_ddl_guard'" "$DOCKER_EXEC_INPUT" || exit 64
  grep -Fq "ELSE 'other'" "$DOCKER_EXEC_INPUT" || exit 63
  grep -Fq 'ActiveEnergyEventAlias' "$DOCKER_EXEC_INPUT" || exit 95
  grep -Fq 'ActiveEnergyCanonicalEvent' "$DOCKER_EXEC_INPUT" || exit 94
  grep -Fq 'Workout' "$DOCKER_EXEC_INPUT" || exit 93
  grep -Fq 'sourceType' "$DOCKER_EXEC_INPUT" || exit 91
  grep -Fq 'count(DISTINCT workout_id)' "$DOCKER_EXEC_INPUT" || exit 90
  grep -Fq 'WHERE w."id" = 56' "$DOCKER_EXEC_INPUT" || exit 78
  grep -Fq 'WHERE w."id" = 72' "$DOCKER_EXEC_INPUT" || exit 70
  grep -Fq "'targetWorkout72'" "$DOCKER_EXEC_INPUT" || exit 69
  grep -Fq '"ActiveEnergyResolutionRevision"' "$DOCKER_EXEC_INPUT" || exit 77
  grep -Fq '"ActiveEnergyCandidate"' "$DOCKER_EXEC_INPUT" || exit 76
  grep -Fq '"StrengthDiarySession"' "$DOCKER_EXEC_INPUT" || exit 89
  grep -Fq '"StrengthSessionAccountingSnapshot"' "$DOCKER_EXEC_INPUT" || exit 68
  grep -Fq '"ExperimentalStrengthEnergyShadow"' "$DOCKER_EXEC_INPUT" || exit 67
  grep -Fq "'strengthBinding'" "$DOCKER_EXEC_INPUT" || exit 66
  grep -Fq '"accountingTimeZone"' "$DOCKER_EXEC_INPUT" || exit 88
  grep -Fq "to_char(" "$DOCKER_EXEC_INPUT" || exit 87
  grep -Fq 'TIMESTAMPTZ '\''2026-10-21 00:00:00+00'\''' "$DOCKER_EXEC_INPUT" || exit 86
  grep -Fq '"status" = '\''COMPLETED'\''' "$DOCKER_EXEC_INPUT" || exit 84
  grep -Fq '"entryMode" = '\''LIVE'\''' "$DOCKER_EXEC_INPUT" || exit 83
  grep -Fq '"matchedWorkoutId" IS NULL' "$DOCKER_EXEC_INPUT" || exit 82
  grep -Fq '"effectiveAccountingAt" AT TIME ZONE "accountingTimeZone"' "$DOCKER_EXEC_INPUT" || exit 80
  grep -Fq '"webStartedAt" AT TIME ZONE "accountingTimeZone"' "$DOCKER_EXEC_INPUT" || exit 79
  grep -Fq 'WHERE target_session_matches = 1' "$DOCKER_EXEC_INPUT" || exit 81
  grep -Fq 'target_web_started_live_sessions AS' "$DOCKER_EXEC_INPUT" || exit 80
  grep -Fq "'strength-session:' || session_id::text" "$DOCKER_EXEC_INPUT" || exit 79
  grep -Fq 'current_valid_local_day_events' "$DOCKER_EXEC_INPUT" || exit 78
  grep -Fq 'incident_training_source_change_summary' "$DOCKER_EXEC_INPUT" || exit 77
  grep -Fq 'FROM "HealthSyncRefreshJob"' "$DOCKER_EXEC_INPUT" || exit 71
  grep -Fq 'FROM "TrainingRefreshJob"' "$DOCKER_EXEC_INPUT" || exit 70
  grep -Fq 'WHERE "profileId" = 1' "$DOCKER_EXEC_INPUT" || exit 68
  grep -Fq 'PhysiologyV7ConcurrentSourceChangeError' "$DOCKER_EXEC_INPUT" || exit 69
  grep -Fq '"ownerToken" IS NOT NULL AND "ownerLeaseUntil" > now()' "$DOCKER_EXEC_INPUT" || exit 67
  grep -Fq '"requestedGeneration" AS requested_generation' "$DOCKER_EXEC_INPUT" || exit 66
  grep -Fq '"completedGeneration" AS completed_generation' "$DOCKER_EXEC_INPUT" || exit 65
  grep -Fq '"manualRecalculationGeneration" AS manual_recalculation_generation' "$DOCKER_EXEC_INPUT" || exit 64
  grep -Fq 'COALESCE(max(refresh_rows.manual_recalculation_generation), 0) AS manual_recalculation_generation' "$DOCKER_EXEC_INPUT" || exit 63
  grep -Fq 'generate_series(job."completedGeneration" + 1, job."requestedGeneration")' "$DOCKER_EXEC_INPUT" || exit 62
  grep -Fq 'pending."generation" <> job."manualRecalculationGeneration"' "$DOCKER_EXEC_INPUT" || exit 61
  grep -Fq 'count(*) FILTER (WHERE EXISTS (' "$DOCKER_EXEC_INPUT" || exit 60
  grep -Fq 'AND NOT EXISTS (' "$DOCKER_EXEC_INPUT" || exit 55
  grep -Fq 'count(*) FILTER (WHERE pending."generation" <> job."manualRecalculationGeneration"' "$DOCKER_EXEC_INPUT" || exit 59
  grep -Fq 'change."profileId" = job."profileId"' "$DOCKER_EXEC_INPUT" || exit 58
  grep -Fq 'change."generation" = pending."generation"' "$DOCKER_EXEC_INPUT" || exit 57
  grep -Fq 'change."acknowledgedAt" IS NULL' "$DOCKER_EXEC_INPUT" || exit 56
  grep -Fq '"lastProgressStage"' "$DOCKER_EXEC_INPUT" || exit 64
  grep -Fq '"lastProgressAt"' "$DOCKER_EXEC_INPUT" || exit 63
  grep -Fq '"lastErrorAt"' "$DOCKER_EXEC_INPUT" || exit 62
  grep -Fq "WHEN 'NoActiveModelEpisodeError' THEN 'NoActiveModelEpisodeError'" "$DOCKER_EXEC_INPUT" || exit 61
  grep -Fq "WHEN 'PhysiologyV7ConcurrentSourceChangeError' THEN 'PhysiologyV7ConcurrentSourceChangeError'" "$DOCKER_EXEC_INPUT" || exit 60
  grep -Fq "WHEN 'active-energy-production-convergence' THEN 'active-energy-production-convergence'" "$DOCKER_EXEC_INPUT" || exit 62
  grep -Fq 'FROM "TrainingSourceChange"' "$DOCKER_EXEC_INPUT" || exit 76
  grep -Fq '"createdAt" >= clock_timestamp() - INTERVAL '\''30 minutes'\''' "$DOCKER_EXEC_INPUT" || exit 78
  grep -Fq '"operationKind" ~ '\''^[a-z0-9_-]{1,64}$'\''' "$DOCKER_EXEC_INPUT" || exit 77
  grep -Fq 'row_number() OVER (ORDER BY change_count DESC, source_kind)' "$DOCKER_EXEC_INPUT" || exit 79
  grep -Fq "CASE WHEN kind_rank <= 7 THEN source_kind ELSE 'other' END" "$DOCKER_EXEC_INPUT" || exit 81
  grep -Fq 'sum(change_count) AS change_count' "$DOCKER_EXEC_INPUT" || exit 82
  grep -Fq 'TIMESTAMPTZ '\''2026-11-25 00:00:00+00'\''' "$DOCKER_EXEC_INPUT" || exit 75
  grep -Fq 'TIMESTAMPTZ '\''2026-12-01 00:00:00+00'\''' "$DOCKER_EXEC_INPUT" || exit 74
  grep -Fq '"oldModelDates" @> ARRAY['\''2026-10-22'\'']::varchar[]' "$DOCKER_EXEC_INPUT" || exit 73
  grep -Fq '"newModelDates" @> ARRAY['\''2026-10-22'\'']::varchar[]' "$DOCKER_EXEC_INPUT" || exit 72
  if grep -Fq '"matchStatus" = '\''UNMATCHED'\''' "$DOCKER_EXEC_INPUT"; then exit 85; fi
  if grep -Eiq '^[[:space:]]*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP)[[:space:]]' "$DOCKER_EXEC_INPUT"; then exit 92; fi
  grep -Fq 'ExperimentalStepperActiveEnergyShadow' "$DOCKER_EXEC_INPUT" || exit 75
  grep -Fq "'sourceFingerprint'" "$DOCKER_EXEC_INPUT" || exit 74
  grep -Fq "'modelRevision'" "$DOCKER_EXEC_INPUT" || exit 73
  grep -Fq "'result'" "$DOCKER_EXEC_INPUT" || exit 72
  mock_result="${DOCKER_EXEC_RESULT:-7|2|5|0|2|1|6|1|6|1|0|1|1|1|1|1|1|1|5|2|1|1|1|1|1|1|1|1|1|1|3|2|1|1|1|1|1|1|1|9|4|2|1|health_pending=1,health_generation_gap=4,health_runnable=0,health_live_lease=1,health_backoff=0,health_not_due=0,health_last_error=1,health_last_error_type=PhysiologyV7ConcurrentSourceChangeError,health_last_error_age_seconds=38,health_fence_error=1,health_max_cumulative_attempts=74,health_requested_generation=119,health_completed_generation=115,health_manual_recalculation_generation=0,health_progress_stage=none,health_progress_age_seconds=none,training_pending=1,training_generation_gap=2,training_runnable=1,training_live_lease=0,training_backoff=0,training_not_due=0,training_last_error=0,training_last_error_type=none,training_last_error_age_seconds=none,training_fence_error=0,training_max_cumulative_attempts=2,training_requested_generation=27,training_completed_generation=25,training_manual_recalculation_generation=0,training_progress_stage=active-energy-production-convergence,training_progress_age_seconds=642,convergence_fence_present=1,convergence_fence_live_owner=0,training_pending_generations_with_unacknowledged_source=2,training_pending_generations_missing_unacknowledged_source=0,recent_training_source_changes_top7_plus_other=health-linked-workout-reconciled=2,health-strength-input-refresh=3,manual_model_recalculation=1,other=3,stepper_workout_delete=1,stepper_workout_set_upsert=2,training_manual_workout_update=1,training_program_update=1|none}"
  if [[ "$mock_result" != __diagnostic_query_error__* ]]; then
    mock_shadow_payload="${mock_result##*|}"
    mock_result="${mock_result%|*}|${DOCKER_ACTIVITY_RESULT:-none}|$mock_shadow_payload"
  fi
  printf '%s\n' "$mock_result"
  exit 0
fi
[[ "$1" == inspect ]] || exit 90
container="${@: -1}"
[[ "${DOCKER_INSPECT_FAIL:-}" != "$container" ]] || exit 1
if [[ "${2:-}" == --format \
  && "${3:-}" == '{{.Name}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}|{{index .Config.Labels "org.bodycast.release-sha"}}' ]]; then
  case "$container" in
    bodycast-db-prod) printf '%s\n' '/bodycast-db-prod|running|healthy|unless-stopped|' ;;
    bodycast-app-prod) printf '%s\n' '/bodycast-app-prod|running|healthy|unless-stopped|1111111111111111111111111111111111111111' ;;
    bodycast-app-worker-prod) printf '%s\n' '/bodycast-app-worker-prod|running|healthy|unless-stopped|1111111111111111111111111111111111111111' ;;
    bodycast-app-candidate) printf '%s\n' '/bodycast-app-candidate|running|healthy|unless-stopped|2222222222222222222222222222222222222222' ;;
    bodycast-sidecar)
      if [[ "${DOCKER_BACKEND_CLIENT_MALFORMED:-0}" == 1 ]]; then
        printf '%s\n' '/bodycast-sidecar|secret-raw-state|none|no|<no value>'
      else
        printf '%s\n' '/bodycast-sidecar|exited|none|no|<no value>'
      fi
      ;;
    *) exit 92 ;;
  esac
  exit 0
fi
if [[ "$container" == bodycast-db-prod && "${2:-}" == --format \
  && "${3:-}" == *NetworkSettings.Networks* ]]; then
  printf '%s\n' '172.20.0.2'
  exit 0
fi
if [[ "$container" == bodycast-app-prod && "${2:-}" == --format \
  && "${3:-}" == "{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}" ]]; then
  printf '%s\n' 'running|healthy'
  exit 0
fi
if [[ "$container" == bodycast-app-prod && "${2:-}" == --format \
  && "${3:-}" == '{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}__BODYCAST_APP_END__' ]]; then
  printf 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|running|healthy__BODYCAST_APP_END__\n'
  exit 0
fi
if [[ "$container" == bodycast-app-worker-prod && "${2:-}" == --format \
  && "${3:-}" == '{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' ]]; then
  printf '%s\n' 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|running|healthy|unless-stopped'
  exit 0
fi
if [[ "$container" == bodycast-app-prod && "${2:-}" == --format \
  && "${3:-}" == '{{json .Config.Env}}' ]]; then
  cat "$AUTH_RUNTIME_ENV"
  exit 0
fi
if [[ "$container" == bodycast-db-prod && "${2:-}" == --format \
  && "${3:-}" == "{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}" ]]; then
  printf '%s\n' 'running|healthy'
  exit 0
fi
if [[ "$container" == gymbeam-caddy && "${2:-}" == --format && "${3:-}" == "{{.State.Status}}" ]]; then
  [[ "${DOCKER_CADDY_STATE:-running}" == running ]] || { printf '%s\n' "${DOCKER_CADDY_STATE}"; exit 0; }
  printf '%s\n' running
  exit 0
fi
case "$container" in
  bodycast-app-prod)
    printf '%s\n' 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|running|healthy|unless-stopped|1111111111111111111111111111111111111111'
    ;;
  bodycast-app-worker-prod)
    printf '%s\n' 'abababababababababababababababababababababababababababababababab|sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|running|healthy|unless-stopped|1111111111111111111111111111111111111111'
    ;;
  bodycast-db-prod)
    printf '%s\n' 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc|sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd|running|healthy|unless-stopped|'
    ;;
  gymbeam-caddy)
    printf '%s\n' 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee|sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff|running|none|unless-stopped|'
    ;;
  *) exit 1 ;;
esac
DOCKER

cat > "$FIXTURE_BIN/timeout" <<'TIMEOUT'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "${1:-}" == 8s ]] || exit 98
shift
if [[ "${CADDY_TIMEOUT_TEST:-0}" == 1 ]]; then exit 124; fi
exec "$@"
TIMEOUT

cat > "$FIXTURE_BIN/curl" <<'CURL'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >> "$CURL_EVENTS"
case "$*" in
  *'/api/health'*)
    printf '%s\n%s\n' "${FIXTURE_API_HEALTH_BODY:-{\"status\":\"ok\"}}" "${FIXTURE_API_HEALTH_STATUS:-200}"
    ;;
  *'--write-out'*)
    ui_url="${*: -1}"
    if [[ "$ui_url" == 'https://bodycast.example.test/' ]]; then
      printf 'HTTP/2 307\r\nLocation: %s\r\n\r\n__BODYCAST_UI_RESULT__307|text/html; charset=utf-8' "${FIXTURE_UI_REDIRECT_LOCATION:-/login}"
    elif [[ "$ui_url" == 'https://bodycast.example.test/login' ]]; then
      printf 'HTTP/2 %s\r\nContent-Type: %s\r\n\r\n__BODYCAST_UI_RESULT__%s|%s' \
        "${FIXTURE_UI_FINAL_STATUS:-200}" "${FIXTURE_UI_CONTENT_TYPE:-text/html; charset=utf-8}" \
        "${FIXTURE_UI_FINAL_STATUS:-200}" "${FIXTURE_UI_CONTENT_TYPE:-text/html; charset=utf-8}"
    else
      printf 'HTTP/2 404\r\n\r\n__BODYCAST_UI_RESULT__404|text/plain'
    fi
    ;;
  *)
cat <<'RESPONSE'
HTTP/2 503
Cache-Control: no-store
X-BodyCast-Deploy-Maintenance: fixture-marker-secret

BodyCast is temporarily unavailable while the model is updated.
RESPONSE
    ;;
esac
CURL
cat > "$FIXTURE_BIN/ip" <<'IP'
#!/usr/bin/env bash
set -Eeuo pipefail
[[ "$*" == "link show dev docker0" ]] || exit 89
[[ "${IP_DOCKER0_STATUS:-present}" == present ]]
IP
chmod +x "$FIXTURE_BIN/docker" "$FIXTURE_BIN/timeout" "$FIXTURE_BIN/curl" "$FIXTURE_BIN/ip"
: > "$FIXTURE_ROOT/curl-events"
: > "$FIXTURE_ROOT/docker-events"

TEST_REPO="$FIXTURE_ROOT/repo"
mkdir -p "$TEST_REPO"
git -C "$TEST_REPO" init --quiet
git -C "$TEST_REPO" config user.name 'BodyCast diagnostic test'
git -C "$TEST_REPO" config user.email 'diagnostic-test@example.invalid'
git -C "$TEST_REPO" config core.autocrlf false
printf 'tracked baseline\n' > "$TEST_REPO/tracked.txt"
cp "$REPO_ROOT/docker-compose.prod.yml" "$TEST_REPO/docker-compose.prod.yml"
git -C "$TEST_REPO" add tracked.txt docker-compose.prod.yml
git -C "$TEST_REPO" commit --quiet -m 'fixture baseline'
git -C "$TEST_REPO" update-ref refs/remotes/origin/main "$(git -C "$TEST_REPO" rev-parse HEAD)"
MARKER_HELPER_ARCHIVE_B64="$(git -C "$REPO_ROOT" archive --format=tar HEAD \
  scripts/github-owner-identity.mjs scripts/postgres-database-identity.mjs \
  scripts/production-app-capabilities.mjs scripts/production-app-runtime-digest.mjs \
  scripts/production-db-preflight.mjs scripts/production-empty-install-ledger.mjs \
  scripts/production-migration-authorization.mjs scripts/production-migration-integrity.mjs \
  scripts/production-migration-manifests.mjs scripts/production-migration-preflight.mjs \
  scripts/production-previous-app-provenance.mjs scripts/production-release-marker-diagnostic.mjs \
  scripts/production-schema-deploy-handoff.mjs \
  scripts/production-writer-drain.mjs | gzip -c | base64 -w0)"

ROUTE_FIXTURE_PARENT="$FIXTURE_ROOT/caddy"
ROUTE_FIXTURE_DIR="$ROUTE_FIXTURE_PARENT/live"
mkdir -p "$ROUTE_FIXTURE_DIR"
APP_HOST=bodycast.example.test CADDY_ROUTES_PATH="$ROUTE_FIXTURE_DIR"
source "$REPO_ROOT/scripts/production-route-primitives.sh"
{
  bodycast_render_route_header
  printf '%s\n' '    reverse_proxy bodycast-app-prod:3000' '}'
} > "$ROUTE_FIXTURE_DIR/bodycast.caddy"

AUTH_TEST_BETTER_AUTH_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
AUTH_TEST_SHORTCUT_KEY="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))')"
AUTH_COMPOSE_CONFIG="$FIXTURE_ROOT/auth-compose-config.json" \
AUTH_RUNTIME_ENV="$FIXTURE_ROOT/auth-runtime-env.json" \
AUTH_TEST_BETTER_AUTH_SECRET="$AUTH_TEST_BETTER_AUTH_SECRET" AUTH_TEST_SHORTCUT_KEY="$AUTH_TEST_SHORTCUT_KEY" \
  node --input-type=module <<'NODE'
import { writeFileSync } from "node:fs";
const environment = {
  DATABASE_URL: "postgresql://bodycast:fixture-database-password@db:5432/bodycast?schema=public",
  NODE_ENV: "production",
  IOS_SHORTCUT_API_KEY: process.env.AUTH_TEST_SHORTCUT_KEY,
  BETTER_AUTH_SECRET: process.env.AUTH_TEST_BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: "https://bodycast.example.test",
  AUTH_TRUSTED_ORIGINS: "https://bodycast.example.test",
  AUTH_TRUSTED_PROXIES: "172.20.0.1/32",
  AUTH_PROFILE_ONE_OWNER_EMAIL: "owner@example.test",
  AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED: "true",
  AUTH_PUBLIC_REGISTRATION_ENABLED: "false",
  BREVO_API_KEY: "fixture-brevo-api-secret",
  BREVO_SENDER_EMAIL: "sender@example.test",
  BREVO_SENDER_NAME: "BodyCast",
  LEGACY_IOS_SHORTCUT_ENABLED: "true",
};
writeFileSync(process.env.AUTH_COMPOSE_CONFIG, JSON.stringify({ services: { app: { environment } } }));
writeFileSync(process.env.AUTH_RUNTIME_ENV, JSON.stringify(Object.entries(environment).map(([key, value]) => `${key}=${value}`)));
NODE

trimmed_owner_email="$(printf '%s' '  OWNER@example.test  ' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | tr '[:upper:]' '[:lower:]')"
[[ "$trimmed_owner_email" == owner@example.test ]] || { echo 'Owner expectation normalization must trim and lowercase.' >&2; exit 1; }
embedded_newline_owner_email="$(printf 'owner@example.\ncom' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | tr '[:upper:]' '[:lower:]')"
if EXPECTED_OWNER_EMAIL_NORMALIZED="$embedded_newline_owner_email" node --input-type=module <<'NODE'
const emailPattern = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
if (!emailPattern.test(process.env.EXPECTED_OWNER_EMAIL_NORMALIZED ?? "")) process.exit(1);
NODE
then
  echo 'Embedded line breaks in owner expectation must remain invalid.' >&2
  exit 1
fi

assert_field() {
  local report="$1" field="$2" expected="$3" actual
  actual="$(awk -F= -v wanted="$field" '$1 == wanted { sub(/^[^=]*=/, ""); print; exit }' <<<"$report")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'Test line %s: expected %s=%s, got %s\n' "${BASH_LINENO[0]}" "$field" "$expected" "${actual:-<missing>}" >&2
    exit 1
  fi
}

run_inspector() {
  local path="$1"
  local diagnostic_scope="${DIAGNOSTIC_SCOPE:-checkout}"
  local app_host_b64="$(printf '%s' 'bodycast.example.test' | base64 -w0)"
  local compose_file_sha256="${COMPOSE_FILE_SHA256:-$(sha256sum "$REPO_ROOT/docker-compose.prod.yml" | awk '{print $1}')}"
  local expected_owner_email_b64="$(printf '%s' 'owner@example.test' | base64 -w0)"
  local caddy_routes_path_b64=""
  local route_path_helper_b64=""
  local route_primitives_b64=""
  local caddy_upstream_helper_b64=""
  if [[ "${INCLUDE_ROUTE_DIAGNOSTIC:-0}" == 1 ]]; then
    caddy_routes_path_b64="$(printf '%s' "$ROUTE_FIXTURE_DIR" | base64 -w0)"
    route_path_helper_b64="$(base64 -w0 "$REPO_ROOT/scripts/production-route-path.sh")"
    route_primitives_b64="$(base64 -w0 "$REPO_ROOT/scripts/production-route-primitives.sh")"
    caddy_upstream_helper_b64="$(base64 -w0 "$REPO_ROOT/scripts/production-caddy-upstream.mjs")"
  fi
  if [[ "${OMIT_CHECKOUT_INPUTS:-0}" == 1 ]]; then
    app_host_b64=""
    compose_file_sha256=""
    expected_owner_email_b64=""
    caddy_routes_path_b64=""
  fi
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null PATH="$FIXTURE_BIN:$PATH" \
    CURL_EVENTS="$FIXTURE_ROOT/curl-events" \
    DOCKER_EVENTS="$FIXTURE_ROOT/docker-events" \
    BODYCAST_CHECKOUT_DIAGNOSTIC_SCOPE="$diagnostic_scope" \
    BODYCAST_APP_LOG_PARSER_B64="$(base64 -w0 "$REPO_ROOT/scripts/parse-production-app-logs.mjs")" \
    BODYCAST_DIAGNOSTIC_EXPECTED_MAIN_SHA="${BODYCAST_DIAGNOSTIC_EXPECTED_MAIN_SHA:-1111111111111111111111111111111111111111}" \
    DOCKER_INSPECT_FAIL="${DOCKER_INSPECT_FAIL:-}" \
    DOCKER_BACKEND_NETWORK_FAIL="${DOCKER_BACKEND_NETWORK_FAIL:-0}" \
    DOCKER_BACKEND_NETWORK_OUTPUT="${DOCKER_BACKEND_NETWORK_OUTPUT-bodycast-db-prod}" \
    DOCKER_BACKEND_CLIENT_MALFORMED="${DOCKER_BACKEND_CLIENT_MALFORMED:-0}" \
    DOCKER_CADDY_STATE="${DOCKER_CADDY_STATE:-running}" \
    DOCKER_CADDY_CONFIG_VALIDATE_FAIL="${DOCKER_CADDY_CONFIG_VALIDATE_FAIL:-0}" \
    CADDY_TIMEOUT_TEST="${CADDY_TIMEOUT_TEST:-0}" \
    DOCKER_APP_IMAGE_INSPECT_FAIL="${DOCKER_APP_IMAGE_INSPECT_FAIL:-0}" \
    DOCKER_APP_IMAGE_RELEASE_LABEL_PRESENT="${DOCKER_APP_IMAGE_RELEASE_LABEL_PRESENT:-1}" \
    DOCKER_APP_IMAGE_RELEASE_SHA="${DOCKER_APP_IMAGE_RELEASE_SHA-1111111111111111111111111111111111111111}" \
    DOCKER_WORKER_IMAGE_RELEASE_SHA="${DOCKER_WORKER_IMAGE_RELEASE_SHA-1111111111111111111111111111111111111111}" \
    DOCKER_PS_PRESENT="${DOCKER_PS_PRESENT:-}" \
    DOCKER_PS_FAIL="${DOCKER_PS_FAIL:-0}" \
    DOCKER_CADDY_NAMES="${DOCKER_CADDY_NAMES-gymbeam-caddy}" \
    DOCKER_INFO_FAIL="${DOCKER_INFO_FAIL:-0}" \
    DOCKER_IMAGE_LS_FAIL="${DOCKER_IMAGE_LS_FAIL:-0}" \
    DOCKER_IMAGE_LIST_OUTPUT="${DOCKER_IMAGE_LIST_OUTPUT-sha256:1111111111111111111111111111111111111111111111111111111111111111}" \
    DOCKER_IMAGE_INSPECT_FAIL="${DOCKER_IMAGE_INSPECT_FAIL:-0}" \
    DOCKER_IMAGE_INSPECT_OUTPUT="${DOCKER_IMAGE_INSPECT_OUTPUT:-sha256:1111111111111111111111111111111111111111111111111111111111111111}" \
    DOCKER_EXEC_FAIL="${DOCKER_EXEC_FAIL:-0}" \
    DOCKER_LOGS_FAIL="${DOCKER_LOGS_FAIL:-0}" \
    DOCKER_LOG_OUTPUT="${DOCKER_LOG_OUTPUT:-}" \
    DOCKER_WORKER_LOG_OUTPUT="${DOCKER_WORKER_LOG_OUTPUT:-}" \
    DOCKER_LOG_FILE="${DOCKER_LOG_FILE:-}" \
    DOCKER_COMPOSE_ENV_MISMATCH="${DOCKER_COMPOSE_ENV_MISMATCH:-0}" \
    DOCKER_EXEC_RESULT="${DOCKER_EXEC_RESULT:-7|2|5|0|2|1|6|1|6|1|0|1|1|1|1|1|1|1|5|2|1|1|1|1|1|1|1|1|1|1|3|2|1|1|1|1|1|1|1|9|4|2|1|health_pending=1,health_generation_gap=4,health_runnable=0,health_live_lease=1,health_backoff=0,health_not_due=0,health_last_error=1,health_last_error_type=PhysiologyV7ConcurrentSourceChangeError,health_last_error_age_seconds=38,health_fence_error=1,health_max_cumulative_attempts=74,health_requested_generation=119,health_completed_generation=115,health_manual_recalculation_generation=0,health_progress_stage=none,health_progress_age_seconds=none,training_pending=1,training_generation_gap=2,training_runnable=1,training_live_lease=0,training_backoff=0,training_not_due=0,training_last_error=0,training_last_error_type=none,training_last_error_age_seconds=none,training_fence_error=0,training_max_cumulative_attempts=2,training_requested_generation=27,training_completed_generation=25,training_manual_recalculation_generation=0,training_progress_stage=active-energy-production-convergence,training_progress_age_seconds=642,convergence_fence_present=1,convergence_fence_live_owner=0,training_pending_generations_with_unacknowledged_source=2,training_pending_generations_missing_unacknowledged_source=0,recent_training_source_changes_top7_plus_other=health-linked-workout-reconciled=2,health-strength-input-refresh=3,manual_model_recalculation=1,other=3,stepper_workout_delete=1,stepper_workout_set_upsert=2,training_manual_workout_update=1,training_program_update=1|none}" \
    DOCKER_ACTIVITY_RESULT="${DOCKER_ACTIVITY_RESULT:-none}" \
    DOCKER_EXEC_INPUT="$FIXTURE_ROOT/docker-exec-input" \
    AUTH_COMPOSE_CONFIG="$FIXTURE_ROOT/auth-compose-config.json" \
    AUTH_RUNTIME_ENV="$FIXTURE_ROOT/auth-runtime-env.json" \
    AUTH_TEST_BETTER_AUTH_SECRET="$AUTH_TEST_BETTER_AUTH_SECRET" \
    AUTH_TEST_SHORTCUT_KEY="$AUTH_TEST_SHORTCUT_KEY" \
    AUTH_RUNTIME_FIXTURE="${AUTH_RUNTIME_FIXTURE:-ready}" \
    AUTH_DIAG_INPUT="$FIXTURE_ROOT/auth-diagnostic-input" \
    FIXTURE_API_HEALTH_STATUS="${FIXTURE_API_HEALTH_STATUS:-200}" \
    FIXTURE_API_HEALTH_BODY="${FIXTURE_API_HEALTH_BODY:-{\"status\":\"ok\"}}" \
    FIXTURE_UI_FINAL_STATUS="${FIXTURE_UI_FINAL_STATUS:-200}" \
    FIXTURE_UI_CONTENT_TYPE="${FIXTURE_UI_CONTENT_TYPE:-text/html; charset=utf-8}" \
    FIXTURE_UI_REDIRECT_LOCATION="${FIXTURE_UI_REDIRECT_LOCATION:-/login}" \
    APP_HOST_B64="$app_host_b64" \
    COMPOSE_FILE_SHA256="$compose_file_sha256" \
    EXPECTED_OWNER_EMAIL_B64="$expected_owner_email_b64" \
    CADDY_ROUTES_PATH_B64="$caddy_routes_path_b64" \
    BODYCAST_ROUTE_PATH_HELPER_B64="$route_path_helper_b64" \
    BODYCAST_ROUTE_PRIMITIVES_B64="$route_primitives_b64" \
    BODYCAST_CADDY_UPSTREAM_HELPER_B64="$caddy_upstream_helper_b64" \
    BODYCAST_MARKER_HELPER_ARCHIVE_B64="${BODYCAST_MARKER_HELPER_ARCHIVE_B64:-}" \
    DEPLOY_PATH_B64="$(printf '%s' "$path" | base64 -w0)" bash "$INSPECTOR"
}

INDEX_BEFORE="$(sha256sum "$TEST_REPO/.git/index" | awk '{print $1}')"
if [[ "$IS_LINUX" == 1 ]]; then
  CLEAN_REPORT="$(BODYCAST_MARKER_HELPER_ARCHIVE_B64="$MARKER_HELPER_ARCHIVE_B64" INCLUDE_ROUTE_DIAGNOSTIC=1 run_inspector "$TEST_REPO")"
else
  CLEAN_REPORT="$(BODYCAST_MARKER_HELPER_ARCHIVE_B64="$MARKER_HELPER_ARCHIVE_B64" run_inspector "$TEST_REPO")"
fi
INDEX_AFTER="$(sha256sum "$TEST_REPO/.git/index" | awk '{print $1}')"
[[ "$INDEX_BEFORE" == "$INDEX_AFTER" ]] || { echo 'Read-only status inspection changed the Git index.' >&2; exit 1; }
assert_field "$CLEAN_REPORT" diagnostic_status complete
if [[ "$IS_LINUX" == 1 ]]; then
  assert_field "$CLEAN_REPORT" deploy_path_literal_matches_git_root yes
  assert_field "$CLEAN_REPORT" deploy_path_canonical_matches_git_root yes
fi
assert_field "$CLEAN_REPORT" checkout_clean_as_existing_guard yes
assert_field "$CLEAN_REPORT" status_exit_code 0
assert_field "$CLEAN_REPORT" tracked_unstaged_path_count 0
assert_field "$CLEAN_REPORT" tracked_staged_path_count 0
assert_field "$CLEAN_REPORT" untracked_path_count 0
if [[ "$IS_LINUX" == 1 ]]; then
  assert_field "$CLEAN_REPORT" release_marker_diagnostic_status unavailable
else
  assert_field "$CLEAN_REPORT" release_marker_diagnostic_status checkout_not_verified
fi
assert_field "$CLEAN_REPORT" docker_daemon_available yes
assert_field "$CLEAN_REPORT" docker_default_bridge_network_status available
assert_field "$CLEAN_REPORT" docker0_interface_status present
assert_field "$CLEAN_REPORT" caddy_named_container_inventory gymbeam-caddy
assert_field "$CLEAN_REPORT" database_network_client_inventory bodycast-db-prod:running:healthy:unless-stopped:unknown
NETWORK_CLIENT_REPORT="$(DOCKER_BACKEND_NETWORK_OUTPUT=$'bodycast-db-prod\nbodycast-sidecar' run_inspector "$TEST_REPO")"
assert_field "$NETWORK_CLIENT_REPORT" database_network_client_inventory 'bodycast-db-prod:running:healthy:unless-stopped:unknown,bodycast-sidecar:exited:none:no:unknown'
NETWORK_INSPECT_FAILURE_REPORT="$(DOCKER_BACKEND_NETWORK_FAIL=1 run_inspector "$TEST_REPO")"
assert_field "$NETWORK_INSPECT_FAILURE_REPORT" database_network_client_inventory unknown
NETWORK_MEMBER_INSPECT_FAILURE_REPORT="$(DOCKER_BACKEND_NETWORK_OUTPUT=$'bodycast-db-prod\nbodycast-sidecar' DOCKER_INSPECT_FAIL=bodycast-sidecar run_inspector "$TEST_REPO")"
assert_field "$NETWORK_MEMBER_INSPECT_FAILURE_REPORT" database_network_client_inventory unknown
NETWORK_MALFORMED_DETAILS_REPORT="$(DOCKER_BACKEND_NETWORK_OUTPUT=$'bodycast-db-prod\nbodycast-sidecar' DOCKER_BACKEND_CLIENT_MALFORMED=1 run_inspector "$TEST_REPO")"
assert_field "$NETWORK_MALFORMED_DETAILS_REPORT" database_network_client_inventory unknown
if [[ "$NETWORK_MALFORMED_DETAILS_REPORT" == *'secret-raw-state'* ]]; then
  echo 'Database network inventory leaked malformed container state.' >&2
  exit 1
fi
NETWORK_INVALID_REPORT="$(DOCKER_BACKEND_NETWORK_OUTPUT=$'bodycast-db-prod\ninvalid/name' run_inspector "$TEST_REPO")"
assert_field "$NETWORK_INVALID_REPORT" database_network_client_inventory unknown
if [[ "$NETWORK_INVALID_REPORT" == *'invalid/name'* ]]; then
  echo 'Database network inventory leaked an unvalidated container name.' >&2
  exit 1
fi
if [[ "$IS_LINUX" == 1 ]]; then
  assert_field "$CLEAN_REPORT" route_diagnostic_status available
  assert_field "$CLEAN_REPORT" route_live_file_upstream bodycast-app-prod
  assert_field "$CLEAN_REPORT" route_loaded_upstream unavailable
  assert_field "$CLEAN_REPORT" route_caddy_config_validation valid
  assert_field "$CLEAN_REPORT" route_unknown_marker_status absent
  assert_field "$CLEAN_REPORT" route_stage_count 0
  assert_field "$CLEAN_REPORT" route_stage_prod_count 0
  assert_field "$CLEAN_REPORT" route_stage_candidate_count 0
  assert_field "$CLEAN_REPORT" route_stage_unclassified_count 0
  CADDY_FAILED_REPORT="$(INCLUDE_ROUTE_DIAGNOSTIC=1 DOCKER_CADDY_CONFIG_VALIDATE_FAIL=1 run_inspector "$TEST_REPO")"
  assert_field "$CADDY_FAILED_REPORT" route_live_file_upstream bodycast-app-prod
  assert_field "$CADDY_FAILED_REPORT" route_loaded_upstream unavailable
  assert_field "$CADDY_FAILED_REPORT" route_caddy_config_validation failed
  CADDY_STOPPED_REPORT="$(INCLUDE_ROUTE_DIAGNOSTIC=1 DOCKER_CADDY_STATE=exited run_inspector "$TEST_REPO")"
  assert_field "$CADDY_STOPPED_REPORT" route_caddy_config_validation unavailable
  CADDY_INSPECT_UNAVAILABLE_REPORT="$(INCLUDE_ROUTE_DIAGNOSTIC=1 DOCKER_INSPECT_FAIL=gymbeam-caddy run_inspector "$TEST_REPO")"
  assert_field "$CADDY_INSPECT_UNAVAILABLE_REPORT" route_caddy_config_validation unavailable
  CADDY_TIMEOUT_REPORT="$(INCLUDE_ROUTE_DIAGNOSTIC=1 CADDY_TIMEOUT_TEST=1 run_inspector "$TEST_REPO")"
  assert_field "$CADDY_TIMEOUT_REPORT" route_caddy_config_validation timeout
else
  assert_field "$CLEAN_REPORT" route_diagnostic_status unavailable
fi
if grep -Fq 'logs ' "$FIXTURE_ROOT/docker-events"; then
  echo 'Checkout scope unexpectedly read production app logs.' >&2
  exit 1
fi

if [[ "$IS_LINUX" == 1 ]]; then
  {
    bodycast_render_route_header
    printf '%s\n' '    reverse_proxy bodycast-app-candidate:3000' '}'
  } > "$ROUTE_FIXTURE_PARENT/.bodycast-route-stage.fixture"
  STAGED_ROUTE_REPORT="$(INCLUDE_ROUTE_DIAGNOSTIC=1 run_inspector "$TEST_REPO")"
  assert_field "$STAGED_ROUTE_REPORT" route_live_file_upstream bodycast-app-prod
  assert_field "$STAGED_ROUTE_REPORT" route_unknown_marker_status absent
  assert_field "$STAGED_ROUTE_REPORT" route_stage_count 1
  assert_field "$STAGED_ROUTE_REPORT" route_stage_candidate_count 1
  assert_field "$STAGED_ROUTE_REPORT" route_stage_unclassified_count 0
  rm -f -- "$ROUTE_FIXTURE_PARENT/.bodycast-route-stage.fixture"
  printf 'malformed=1\n' > "$ROUTE_FIXTURE_PARENT/.bodycast-route-unknown"
  MALFORMED_ROUTE_MARKER_REPORT="$(INCLUDE_ROUTE_DIAGNOSTIC=1 run_inspector "$TEST_REPO")"
  assert_field "$MALFORMED_ROUTE_MARKER_REPORT" route_unknown_marker_status malformed
  rm -f -- "$ROUTE_FIXTURE_PARENT/.bodycast-route-unknown"
fi

: > "$FIXTURE_ROOT/curl-events"
: > "$FIXTURE_ROOT/docker-events"
M1_LOG_FIXTURE="$(printf '%s\n' \
  '{"timestamp":"2026-11-27T12:00:00.000Z","level":"info","event":"training_refresh_worker_started","profileId":1,"generation":777,"attempt":2,"sourceChangeCount":1}' \
  '{"timestamp":"2026-11-27T12:00:04.000Z","level":"error","event":"training_refresh_worker_failed","profileId":1,"generation":777,"failedStage":"private-stage","errorType":"PrivateError","message":"private-health-value-89.4","stack":"private-stack"}')"
M1_WORKER_LOG_FIXTURE="$(printf '%s\n' \
  '{"timestamp":"2026-12-07T20:00:00.000Z","level":"error","event":"health_sync_refresh_worker_failed","profileId":1,"errorType":"Error","errorFrame":"src/modules/health/private-frame.ts:10:2","message":"private-health-value-89.4"}' \
  '{"timestamp":"2026-12-07T20:00:04.000Z","level":"info","event":"training_refresh_worker_completed","profileId":1,"generation":777,"attempt":2}')"
M1_CANDIDATE_LOG_FIXTURE="$(printf '%s\n' \
  '{"timestamp":"2026-12-07T20:00:06.000Z","level":"error","event":"health_sync_refresh_worker_failed","profileId":1,"errorType":"Error","errorFrame":"src/modules/health/legacy-candidate-frame.ts:10:2","message":"private-health-value-89.4"}')"
M1_SCOPE_REPORT="$(DOCKER_LOG_OUTPUT="$M1_LOG_FIXTURE" DOCKER_WORKER_LOG_OUTPUT="$M1_WORKER_LOG_FIXTURE" DOCKER_CANDIDATE_LOG_OUTPUT="$M1_CANDIDATE_LOG_FIXTURE" DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_SCOPE_REPORT" diagnostic_status complete
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_inventory_status available
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_refresh_queue_summary 'health_pending=1,health_generation_gap=4,health_runnable=0,health_live_lease=1,health_backoff=0,health_not_due=0,health_last_error=1,health_last_error_type=PhysiologyV7ConcurrentSourceChangeError,health_last_error_age_seconds=38,health_fence_error=1,health_max_cumulative_attempts=74,health_requested_generation=119,health_completed_generation=115,health_manual_recalculation_generation=0,health_progress_stage=none,health_progress_age_seconds=none,training_pending=1,training_generation_gap=2,training_runnable=1,training_live_lease=0,training_backoff=0,training_not_due=0,training_last_error=0,training_last_error_type=none,training_last_error_age_seconds=none,training_fence_error=0,training_max_cumulative_attempts=2,training_requested_generation=27,training_completed_generation=25,training_manual_recalculation_generation=0,training_progress_stage=active-energy-production-convergence,training_progress_age_seconds=642,convergence_fence_present=1,convergence_fence_live_owner=0,training_pending_generations_with_unacknowledged_source=2,training_pending_generations_missing_unacknowledged_source=0,recent_training_source_changes_top7_plus_other=health-linked-workout-reconciled=2,health-strength-input-refresh=3,manual_model_recalculation=1,other=3,stepper_workout_delete=1,stepper_workout_set_upsert=2,training_manual_workout_update=1,training_program_update=1'
assert_field "$M1_SCOPE_REPORT" bodycast_db_prod_found yes
assert_field "$M1_SCOPE_REPORT" bodycast_db_prod_health healthy
assert_field "$M1_SCOPE_REPORT" database_network_client_inventory bodycast-db-prod:running:healthy:unless-stopped:unknown
M1_NETWORK_CLIENT_REPORT="$(DOCKER_BACKEND_NETWORK_OUTPUT=$'bodycast-db-prod\nbodycast-app-prod\nbodycast-app-worker-prod\nbodycast-app-candidate' DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_NETWORK_CLIENT_REPORT" database_network_client_inventory 'bodycast-db-prod:running:healthy:unless-stopped:unknown,bodycast-app-prod:running:healthy:unless-stopped:1111111111111111111111111111111111111111,bodycast-app-worker-prod:running:healthy:unless-stopped:1111111111111111111111111111111111111111,bodycast-app-candidate:running:healthy:unless-stopped:2222222222222222222222222222222222222222'
assert_field "$M1_SCOPE_REPORT" bodycast_app_prod_found yes
assert_field "$M1_SCOPE_REPORT" bodycast_app_prod_state running
assert_field "$M1_SCOPE_REPORT" bodycast_app_prod_health healthy
assert_field "$M1_SCOPE_REPORT" bodycast_app_prod_release_sha 1111111111111111111111111111111111111111
assert_field "$M1_SCOPE_REPORT" bodycast_app_prod_image_release_label_status available
assert_field "$M1_SCOPE_REPORT" bodycast_app_prod_release_matches_current_main yes
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_found yes
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_image_status available
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_state running
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_health healthy
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_restart_policy unless-stopped
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_release_sha 1111111111111111111111111111111111111111
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_image_release_label_status available
assert_field "$M1_SCOPE_REPORT" bodycast_app_worker_prod_release_matches_current_main yes
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_target_matched_workouts 1
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_target_matched_workout_alias_events 1
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_target_current_valid_events 1
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_target_strength_identity_events 1
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_target_local_day_events 1
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_target_current_valid_local_day_events 1
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_incident_training_source_changes 9
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_incident_source_changes_touching_target_model_date 4
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_incident_target_date_changes_acknowledged_in_window 2
assert_field "$M1_SCOPE_REPORT" energy_diagnostic_incident_target_date_changes_unacknowledged_now 1
M1_APP_LOG_PAYLOAD="$(awk -F= '$1 == "m1_production_app_log_summary_b64" { sub(/^[^=]*=/, ""); print; exit }' <<<"$M1_SCOPE_REPORT")"
[[ "$M1_APP_LOG_PAYLOAD" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] || {
  echo 'M1 app-log aggregate payload was missing or malformed.' >&2
  exit 1
}
M1_APP_LOG_SUMMARY="$(printf '%s' "$M1_APP_LOG_PAYLOAD" | base64 --decode)"
M1_APP_LOG_STATUS="$(M1_APP_LOG_SUMMARY="$M1_APP_LOG_SUMMARY" node --input-type=module -e '
const summary = JSON.parse(process.env.M1_APP_LOG_SUMMARY ?? "null");
if (summary?.eventCounts?.training_refresh_worker_started !== 1
  || summary?.eventCounts?.training_refresh_worker_failed !== 1
  || summary?.acceptedRecords !== 2) process.exit(1);
if (JSON.stringify(summary).includes("private-health-value-89.4")
  || JSON.stringify(summary).includes("private-stack") || Object.keys(summary).includes("profileId")) process.exit(2);
process.stdout.write(summary.status);
')"
[[ "$M1_APP_LOG_STATUS" == complete ]] || { echo 'M1 app-log aggregate did not preserve safe worker counts.' >&2; exit 1; }
grep -Fq 'logs --since=4h --tail=10002 bodycast-app-prod' "$FIXTURE_ROOT/docker-events" || {
  echo 'M1-only diagnostic did not read app logs with the fixed UTC window and truncation sentinel.' >&2
  exit 1
}
grep -Fq 'logs --since=4h --tail=10002 bodycast-app-worker-prod' "$FIXTURE_ROOT/docker-events" || {
  echo 'M1-only diagnostic did not read worker logs with the fixed UTC window and truncation sentinel.' >&2
  exit 1
}
grep -Fq 'logs --since=4h --tail=10002 bodycast-app-candidate' "$FIXTURE_ROOT/docker-events" || {
  echo 'M1-only diagnostic did not inspect the inactive candidate log stream.' >&2
  exit 1
}
if [[ "$IS_LINUX" == 1 ]]; then
  # Git Bash on Windows does not propagate SIGPIPE to native cat reliably;
  # exercise the actual bounded producer/consumer pipe on Linux CI.
  head -c 4194305 /dev/zero | tr '\000' x > "$FIXTURE_ROOT/oversized-app-log"
  M1_OVERSIZED_LOG_REPORT="$(DOCKER_LOG_FILE="$FIXTURE_ROOT/oversized-app-log" DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
  M1_OVERSIZED_LOG_PAYLOAD="$(awk -F= '$1 == "m1_production_app_log_summary_b64" { sub(/^[^=]*=/, ""); print; exit }' <<<"$M1_OVERSIZED_LOG_REPORT")"
  M1_OVERSIZED_LOG_STATUS="$(M1_APP_LOG_SUMMARY="$(printf '%s' "$M1_OVERSIZED_LOG_PAYLOAD" | base64 --decode)" node --input-type=module -e '
const summary = JSON.parse(process.env.M1_APP_LOG_SUMMARY ?? "null");
if (summary?.status !== "partial" || summary?.truncated !== true || summary?.inputBytes !== 4194304) process.exit(1);
process.stdout.write(summary.status);
')"
  [[ "$M1_OVERSIZED_LOG_STATUS" == partial ]] || { echo 'M1 app-log byte cap did not report truncation.' >&2; exit 1; }
fi
assert_field "$M1_SCOPE_REPORT" auth_runtime_candidate_compose_match not_checked
assert_field "$M1_SCOPE_REPORT" auth_runtime_diagnostic_status not_checked
assert_field "$M1_SCOPE_REPORT" public_api_health_status not_checked
assert_field "$M1_SCOPE_REPORT" public_ui_status not_checked
if [[ -s "$FIXTURE_ROOT/curl-events" ]]; then
  echo 'M1-only diagnostic invoked public HTTP probes.' >&2
  exit 1
fi
if grep -Fq 'compose ' "$FIXTURE_ROOT/docker-events" || grep -Fq 'image ls ' "$FIXTURE_ROOT/docker-events"; then
  echo 'M1-only diagnostic invoked Compose or rollback-image checks.' >&2
  exit 1
fi
if grep -Fq 'exec --interactive --env BODYCAST_AUTH_DIAGNOSTIC_APP_HOST=' "$FIXTURE_ROOT/docker-events"; then
  echo 'M1-only diagnostic invoked Auth/Brevo runtime checks.' >&2
  exit 1
fi
if grep -Fq 'gymbeam-caddy' "$FIXTURE_ROOT/docker-events"; then
  echo 'M1-only diagnostic inspected Caddy.' >&2
  exit 1
fi
grep -Fq 'org.bodycast.release-sha' "$FIXTURE_ROOT/docker-events" || {
  echo 'M1-only diagnostic did not inspect the app release label.' >&2
  exit 1
}
if grep -Fq 'json .Config.Env' "$FIXTURE_ROOT/docker-events" || grep -Fq 'compose ' "$FIXTURE_ROOT/docker-events"; then
  echo 'M1-only diagnostic inspected app environment or Compose configuration.' >&2
  exit 1
fi
M1_RELEASE_MISMATCH_REPORT="$(DOCKER_APP_IMAGE_RELEASE_SHA=2222222222222222222222222222222222222222 DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_RELEASE_MISMATCH_REPORT" bodycast_app_prod_release_matches_current_main no
M1_MALFORMED_RELEASE_REPORT="$(DOCKER_APP_IMAGE_RELEASE_SHA=$'1111111111111111111111111111111111111111\nmalformed' DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_MALFORMED_RELEASE_REPORT" bodycast_app_prod_release_sha unknown
assert_field "$M1_MALFORMED_RELEASE_REPORT" bodycast_app_prod_image_release_label_status malformed
assert_field "$M1_MALFORMED_RELEASE_REPORT" bodycast_app_prod_release_matches_current_main unknown
M1_MISSING_RELEASE_REPORT="$(DOCKER_APP_IMAGE_RELEASE_LABEL_PRESENT=0 DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_MISSING_RELEASE_REPORT" bodycast_app_prod_image_release_label_status not-present
M1_EMPTY_RELEASE_REPORT="$(DOCKER_APP_IMAGE_RELEASE_SHA='' DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_EMPTY_RELEASE_REPORT" bodycast_app_prod_image_release_label_status malformed
M1_SENTINEL_COLLISION_REPORT="$(DOCKER_APP_IMAGE_RELEASE_SHA=__BODYCAST_SHA_MISSING__ DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_SENTINEL_COLLISION_REPORT" bodycast_app_prod_image_release_label_status malformed
M1_IMAGE_INSPECT_FAILURE_REPORT="$(DOCKER_APP_IMAGE_INSPECT_FAIL=1 DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_IMAGE_INSPECT_FAILURE_REPORT" bodycast_app_prod_found yes
assert_field "$M1_IMAGE_INSPECT_FAILURE_REPORT" bodycast_app_prod_release_sha unknown
assert_field "$M1_IMAGE_INSPECT_FAILURE_REPORT" bodycast_app_prod_image_release_label_status inspection-unavailable
M1_APP_INSPECT_FAILURE_REPORT="$(DOCKER_INSPECT_FAIL=bodycast-app-prod DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_APP_INSPECT_FAILURE_REPORT" bodycast_app_prod_found unknown
assert_field "$M1_APP_INSPECT_FAILURE_REPORT" bodycast_app_prod_release_sha unknown
M1_WORKER_INSPECT_FAILURE_REPORT="$(DOCKER_INSPECT_FAIL=bodycast-app-worker-prod DOCKER_PS_PRESENT=bodycast-app-worker-prod DIAGNOSTIC_SCOPE=m1-active-energy OMIT_CHECKOUT_INPUTS=1 run_inspector "$TEST_REPO")"
assert_field "$M1_WORKER_INSPECT_FAILURE_REPORT" bodycast_app_worker_prod_found unknown
assert_field "$M1_WORKER_INSPECT_FAILURE_REPORT" bodycast_app_worker_prod_state unknown
assert_field "$M1_WORKER_INSPECT_FAILURE_REPORT" bodycast_app_worker_prod_release_sha unknown
grep -Fq 'ActiveEnergyCanonicalEvent' "$FIXTURE_ROOT/docker-exec-input" || {
  echo 'M1-only diagnostic did not run the read-only Active Energy query.' >&2
  exit 1
}
if BODYCAST_CHECKOUT_DIAGNOSTIC_SCOPE=unrecognized DEPLOY_PATH_B64="$(printf '%s' "$TEST_REPO" | base64 -w0)" bash "$INSPECTOR" > "$FIXTURE_ROOT/invalid-scope-output" 2>&1; then
  echo 'Diagnostic scope must fail closed for an unknown value.' >&2
  exit 1
fi
: > "$FIXTURE_ROOT/curl-events"
CLEAN_REPORT="$(run_inspector "$TEST_REPO")"
assert_field "$CLEAN_REPORT" bodycast_app_prod_found yes
assert_field "$CLEAN_REPORT" bodycast_app_prod_state running
assert_field "$CLEAN_REPORT" bodycast_app_prod_health healthy
assert_field "$CLEAN_REPORT" bodycast_app_prod_release_sha 1111111111111111111111111111111111111111
assert_field "$CLEAN_REPORT" auth_runtime_diagnostic_status available
assert_field "$CLEAN_REPORT" auth_runtime_candidate_compose_match yes
assert_field "$CLEAN_REPORT" auth_runtime_secret_valid yes
assert_field "$CLEAN_REPORT" auth_runtime_url_matches yes
assert_field "$CLEAN_REPORT" auth_runtime_origins_valid yes
assert_field "$CLEAN_REPORT" auth_runtime_proxies_valid yes
assert_field "$CLEAN_REPORT" auth_runtime_owner_email_valid yes
assert_field "$CLEAN_REPORT" auth_runtime_owner_email_matches yes
assert_field "$CLEAN_REPORT" auth_runtime_profile_one_bootstrap_enabled yes
assert_field "$CLEAN_REPORT" auth_runtime_public_registration_disabled yes
assert_field "$CLEAN_REPORT" auth_runtime_brevo_api verified
assert_field "$CLEAN_REPORT" auth_runtime_brevo_sender_active yes
assert_field "$CLEAN_REPORT" auth_runtime_legacy_shortcut_enabled yes
assert_field "$CLEAN_REPORT" auth_runtime_shortcut_key_valid yes
assert_field "$CLEAN_REPORT" auth_runtime_ready yes
assert_field "$CLEAN_REPORT" bodycast_db_prod_health healthy
assert_field "$CLEAN_REPORT" gymbeam_caddy_state running
assert_field "$CLEAN_REPORT" deploy_rollback_pin_state present
assert_field "$CLEAN_REPORT" deploy_rollback_pin_image_id sha256:1111111111111111111111111111111111111111111111111111111111111111
assert_field "$CLEAN_REPORT" energy_diagnostic_inventory_status available
assert_field "$CLEAN_REPORT" energy_diagnostic_refresh_queue_summary 'health_pending=1,health_generation_gap=4,health_runnable=0,health_live_lease=1,health_backoff=0,health_not_due=0,health_last_error=1,health_last_error_type=PhysiologyV7ConcurrentSourceChangeError,health_last_error_age_seconds=38,health_fence_error=1,health_max_cumulative_attempts=74,health_requested_generation=119,health_completed_generation=115,health_manual_recalculation_generation=0,health_progress_stage=none,health_progress_age_seconds=none,training_pending=1,training_generation_gap=2,training_runnable=1,training_live_lease=0,training_backoff=0,training_not_due=0,training_last_error=0,training_last_error_type=none,training_last_error_age_seconds=none,training_fence_error=0,training_max_cumulative_attempts=2,training_requested_generation=27,training_completed_generation=25,training_manual_recalculation_generation=0,training_progress_stage=active-energy-production-convergence,training_progress_age_seconds=642,convergence_fence_present=1,convergence_fence_live_owner=0,training_pending_generations_with_unacknowledged_source=2,training_pending_generations_missing_unacknowledged_source=0,recent_training_source_changes_top7_plus_other=health-linked-workout-reconciled=2,health-strength-input-refresh=3,manual_model_recalculation=1,other=3,stepper_workout_delete=1,stepper_workout_set_upsert=2,training_manual_workout_update=1,training_program_update=1'
assert_field "$CLEAN_REPORT" energy_diagnostic_available_events_with_visible_workout_alias 7
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_superseded_workout_alias 2
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_current_workout_alias 5
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_both_workout_alias_kinds 0
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_stair_climbing_workout_type 2
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_strength_training_workout_type 1
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_workout_alias_source_type 6
assert_field "$CLEAN_REPORT" energy_diagnostic_events_with_strength_session_alias_source_type 1
assert_field "$CLEAN_REPORT" energy_diagnostic_distinct_workout_ids_with_available_energy 6
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_utc_window_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_utc_window_missing_timezone 0
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_completed_in_utc_window 1
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_live_in_utc_window 1
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_unmatched_candidates_in_utc_window 1
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_target_local_minute_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_effective_at_target_local_minute_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_strength_session_web_start_target_local_minute_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_target_strength_session_scope_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_canonical_events_before_target_strength_local_date 5
assert_field "$CLEAN_REPORT" energy_diagnostic_canonical_events_on_or_after_target_strength_local_date 2
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_visible 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_aliases 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_canonical_events 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_event_kind_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_identity_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_current_resolution 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_resolution_revision_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_selected_candidate_matches 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_raw_energy_inputs 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_available_candidates 1
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_selected_source_code 3
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_workout_classification_code 2
assert_field "$CLEAN_REPORT" energy_diagnostic_workout_56_selected_identity_code 1
assert_field "$CLEAN_REPORT" energy_diagnostic_postgres_other_client_activity none
assert_field "$CLEAN_REPORT" public_https_status 503
assert_field "$CLEAN_REPORT" maintenance_header_present yes
assert_field "$CLEAN_REPORT" maintenance_body_matches yes
assert_field "$CLEAN_REPORT" maintenance_cache_control_no_store yes
assert_field "$CLEAN_REPORT" public_https_probe_exit_code 0
assert_field "$CLEAN_REPORT" public_api_health_status 200
assert_field "$CLEAN_REPORT" public_api_health_body_matches yes
assert_field "$CLEAN_REPORT" public_api_health_probe_exit_code 0
assert_field "$CLEAN_REPORT" public_ui_status 200
assert_field "$CLEAN_REPORT" public_ui_html_response yes
assert_field "$CLEAN_REPORT" public_ui_origin_matches_app_host yes
assert_field "$CLEAN_REPORT" public_ui_redirect_blocked no
assert_field "$CLEAN_REPORT" public_ui_probe_exit_code 0
UI_CURL_EVENT="$(grep -F -- '--dump-header -' "$FIXTURE_ROOT/curl-events" || true)"
[[ -n "$UI_CURL_EVENT" && "$UI_CURL_EVENT" != *'--location'* && "$UI_CURL_EVENT" != *'--location-trusted'* ]] || {
  echo 'UI probe must validate each redirect before following it.' >&2
  exit 1
}
if [[ "$CLEAN_REPORT" == *'bodycast.example.test'* || "$CLEAN_REPORT" == *'fixture-marker-secret'* || "$CLEAN_REPORT" == *'BodyCast is temporarily unavailable'* ]]; then
  echo 'Runtime diagnostic exposed the hostname, marker value, or raw HTTP body.' >&2
  exit 1
fi
if [[ "$CLEAN_REPORT" == *'rawBody'* || "$CLEAN_REPORT" == *'sourceId'* || "$CLEAN_REPORT" == *'POSTGRES_PASSWORD='* ]]; then
  echo 'Energy acceptance diagnostic exposed row-level or credential data.' >&2
  exit 1
fi
if [[ "$CLEAN_REPORT" == *"$AUTH_TEST_BETTER_AUTH_SECRET"* || "$CLEAN_REPORT" == *"$AUTH_TEST_SHORTCUT_KEY"* \
  || "$CLEAN_REPORT" == *'fixture-brevo-api-secret'* \
  || "$CLEAN_REPORT" == *'fixture-ios-shortcut-secret'* || "$CLEAN_REPORT" == *'owner@example.test'* \
  || "$CLEAN_REPORT" == *'sender@example.test'* ]]; then
  echo 'Auth runtime diagnostic exposed a secret or email value.' >&2
  exit 1
fi

ACTIVITY_REPORT="$(DOCKER_ACTIVITY_RESULT='prisma_ddl_guard_idle=1,other_active=2' run_inspector "$TEST_REPO")"
assert_field "$ACTIVITY_REPORT" energy_diagnostic_postgres_other_client_activity 'prisma_ddl_guard_idle=1,other_active=2'
ACTIVITY_REDACTION_REPORT="$(DOCKER_ACTIVITY_RESULT='external-secret-client=1' run_inspector "$TEST_REPO")"
assert_field "$ACTIVITY_REDACTION_REPORT" energy_diagnostic_inventory_status unavailable
if [[ "$ACTIVITY_REDACTION_REPORT" == *'external-secret-client'* ]]; then
  echo 'Unknown PostgreSQL application metadata was emitted.' >&2
  exit 1
fi

AUTH_SECRET_MISSING_REPORT="$(AUTH_RUNTIME_FIXTURE=missing_secret run_inspector "$TEST_REPO")"
assert_field "$AUTH_SECRET_MISSING_REPORT" auth_runtime_secret_valid no
assert_field "$AUTH_SECRET_MISSING_REPORT" auth_runtime_brevo_api not_checked
assert_field "$AUTH_SECRET_MISSING_REPORT" auth_runtime_ready no
AUTH_DEVELOPMENT_SECRET_REPORT="$(AUTH_RUNTIME_FIXTURE=development_secret run_inspector "$TEST_REPO")"
assert_field "$AUTH_DEVELOPMENT_SECRET_REPORT" auth_runtime_secret_valid no
assert_field "$AUTH_DEVELOPMENT_SECRET_REPORT" auth_runtime_ready no
AUTH_CI_SECRET_REPORT="$(AUTH_RUNTIME_FIXTURE=ci_auth_secret run_inspector "$TEST_REPO")"
assert_field "$AUTH_CI_SECRET_REPORT" auth_runtime_secret_valid no
assert_field "$AUTH_CI_SECRET_REPORT" auth_runtime_ready no
AUTH_CI_SHORTCUT_KEY_REPORT="$(AUTH_RUNTIME_FIXTURE=ci_shortcut_key run_inspector "$TEST_REPO")"
assert_field "$AUTH_CI_SHORTCUT_KEY_REPORT" auth_runtime_shortcut_key_valid no
assert_field "$AUTH_CI_SHORTCUT_KEY_REPORT" auth_runtime_ready no
for placeholder_case in committed_fixture_secret committed_fixture_shortcut isolated_auth_secret isolated_work_secret isolated_shortcut_key short_test_shortcut_key model_test_shortcut_key; do
  placeholder_report="$(AUTH_RUNTIME_FIXTURE="$placeholder_case" run_inspector "$TEST_REPO")"
  if [[ "$placeholder_case" == *_secret ]]; then
    assert_field "$placeholder_report" auth_runtime_secret_valid no
  else
    assert_field "$placeholder_report" auth_runtime_shortcut_key_valid no
  fi
  assert_field "$placeholder_report" auth_runtime_brevo_api not_checked
  assert_field "$placeholder_report" auth_runtime_ready no
done
AUTH_PROXY_INVALID_REPORT="$(AUTH_RUNTIME_FIXTURE=bad_proxy run_inspector "$TEST_REPO")"
assert_field "$AUTH_PROXY_INVALID_REPORT" auth_runtime_proxies_valid no
assert_field "$AUTH_PROXY_INVALID_REPORT" auth_runtime_ready no
AUTH_PUBLIC_SIGNUP_REPORT="$(AUTH_RUNTIME_FIXTURE=signup_enabled run_inspector "$TEST_REPO")"
assert_field "$AUTH_PUBLIC_SIGNUP_REPORT" auth_runtime_public_registration_disabled no
assert_field "$AUTH_PUBLIC_SIGNUP_REPORT" auth_runtime_ready no
AUTH_INVALID_SIGNUP_FLAG_REPORT="$(AUTH_RUNTIME_FIXTURE=signup_invalid run_inspector "$TEST_REPO")"
assert_field "$AUTH_INVALID_SIGNUP_FLAG_REPORT" auth_runtime_public_registration_disabled no
assert_field "$AUTH_INVALID_SIGNUP_FLAG_REPORT" auth_runtime_ready no
AUTH_LEGACY_SHORTCUT_REPORT="$(AUTH_RUNTIME_FIXTURE=legacy_disabled run_inspector "$TEST_REPO")"
assert_field "$AUTH_LEGACY_SHORTCUT_REPORT" auth_runtime_legacy_shortcut_enabled no
assert_field "$AUTH_LEGACY_SHORTCUT_REPORT" auth_runtime_ready no
AUTH_OWNER_EMAIL_MISMATCH_REPORT="$(AUTH_RUNTIME_FIXTURE=owner_mismatch run_inspector "$TEST_REPO")"
assert_field "$AUTH_OWNER_EMAIL_MISMATCH_REPORT" auth_runtime_owner_email_matches no
assert_field "$AUTH_OWNER_EMAIL_MISMATCH_REPORT" auth_runtime_ready no
AUTH_OWNER_DOUBLE_DOT_REPORT="$(AUTH_RUNTIME_FIXTURE=owner_double_dot run_inspector "$TEST_REPO")"
assert_field "$AUTH_OWNER_DOUBLE_DOT_REPORT" auth_runtime_owner_email_valid no
assert_field "$AUTH_OWNER_DOUBLE_DOT_REPORT" auth_runtime_ready no
AUTH_OWNER_ONE_LETTER_TLD_REPORT="$(AUTH_RUNTIME_FIXTURE=owner_one_letter_tld run_inspector "$TEST_REPO")"
assert_field "$AUTH_OWNER_ONE_LETTER_TLD_REPORT" auth_runtime_owner_email_valid no
assert_field "$AUTH_OWNER_ONE_LETTER_TLD_REPORT" auth_runtime_ready no
AUTH_BREVO_REJECTED_REPORT="$(AUTH_RUNTIME_FIXTURE=brevo_rejected run_inspector "$TEST_REPO")"
assert_field "$AUTH_BREVO_REJECTED_REPORT" auth_runtime_brevo_api rejected
assert_field "$AUTH_BREVO_REJECTED_REPORT" auth_runtime_ready no
AUTH_BREVO_INACTIVE_SENDER_REPORT="$(AUTH_RUNTIME_FIXTURE=sender_inactive run_inspector "$TEST_REPO")"
assert_field "$AUTH_BREVO_INACTIVE_SENDER_REPORT" auth_runtime_brevo_sender_active no
assert_field "$AUTH_BREVO_INACTIVE_SENDER_REPORT" auth_runtime_ready no
AUTH_SENDER_EMAIL_MALFORMED_REPORT="$(AUTH_RUNTIME_FIXTURE=sender_double_dot run_inspector "$TEST_REPO")"
assert_field "$AUTH_SENDER_EMAIL_MALFORMED_REPORT" auth_runtime_brevo_configured no
assert_field "$AUTH_SENDER_EMAIL_MALFORMED_REPORT" auth_runtime_brevo_api not_checked
assert_field "$AUTH_SENDER_EMAIL_MALFORMED_REPORT" auth_runtime_ready no
AUTH_CANDIDATE_COMPOSE_MISMATCH_REPORT="$(COMPOSE_FILE_SHA256="$(printf '0%.0s' {1..64})" run_inspector "$TEST_REPO")"
assert_field "$AUTH_CANDIDATE_COMPOSE_MISMATCH_REPORT" auth_runtime_candidate_compose_match no
assert_field "$AUTH_CANDIDATE_COMPOSE_MISMATCH_REPORT" auth_runtime_diagnostic_status unavailable
assert_field "$AUTH_CANDIDATE_COMPOSE_MISMATCH_REPORT" auth_runtime_ready no
AUTH_RUNTIME_ENV_MISMATCH_REPORT="$(DOCKER_COMPOSE_ENV_MISMATCH=1 run_inspector "$TEST_REPO")"
assert_field "$AUTH_RUNTIME_ENV_MISMATCH_REPORT" auth_runtime_candidate_compose_match no
assert_field "$AUTH_RUNTIME_ENV_MISMATCH_REPORT" auth_runtime_ready no

ENERGY_DIAGNOSTIC_FAILURE_REPORT="$(DOCKER_EXEC_FAIL=1 run_inspector "$TEST_REPO")"
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_inventory_status unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_available_events_with_visible_workout_alias unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_workout_56_visible unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_workout_56_selected_source_code unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_workout_56_selected_identity_code unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_target_matched_workouts unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_target_matched_workout_alias_events unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_target_current_valid_events unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_target_strength_identity_events unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_target_local_day_events unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_target_current_valid_local_day_events unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_incident_training_source_changes unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_incident_source_changes_touching_target_model_date unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_incident_target_date_changes_acknowledged_in_window unavailable
assert_field "$ENERGY_DIAGNOSTIC_FAILURE_REPORT" energy_diagnostic_incident_target_date_changes_unacknowledged_now unavailable

PIN_ABSENT_REPORT="$(DOCKER_IMAGE_LIST_OUTPUT= run_inspector "$TEST_REPO")"
assert_field "$PIN_ABSENT_REPORT" deploy_rollback_pin_state absent
assert_field "$PIN_ABSENT_REPORT" deploy_rollback_pin_image_id unavailable

PIN_LIST_ERROR_REPORT="$(DOCKER_IMAGE_LS_FAIL=1 run_inspector "$TEST_REPO")"
assert_field "$PIN_LIST_ERROR_REPORT" deploy_rollback_pin_state unknown

PIN_MULTIPLE_ROWS_REPORT="$(DOCKER_IMAGE_LIST_OUTPUT=$'sha256:1111111111111111111111111111111111111111111111111111111111111111\nsha256:2222222222222222222222222222222222222222222222222222222222222222' run_inspector "$TEST_REPO")"
assert_field "$PIN_MULTIPLE_ROWS_REPORT" deploy_rollback_pin_state unknown
assert_field "$PIN_MULTIPLE_ROWS_REPORT" deploy_rollback_pin_image_id unavailable

PIN_INSPECT_ERROR_REPORT="$(DOCKER_IMAGE_INSPECT_FAIL=1 run_inspector "$TEST_REPO")"
assert_field "$PIN_INSPECT_ERROR_REPORT" deploy_rollback_pin_state unknown

PIN_ID_MISMATCH_REPORT="$(DOCKER_IMAGE_INSPECT_OUTPUT='sha256:2222222222222222222222222222222222222222222222222222222222222222' run_inspector "$TEST_REPO")"
assert_field "$PIN_ID_MISMATCH_REPORT" deploy_rollback_pin_state unknown
assert_field "$PIN_ID_MISMATCH_REPORT" deploy_rollback_pin_image_id unavailable

PIN_MALFORMED_REPORT="$(DOCKER_IMAGE_INSPECT_OUTPUT='secret-raw-docker-error' run_inspector "$TEST_REPO")"
assert_field "$PIN_MALFORMED_REPORT" deploy_rollback_pin_state unknown
assert_field "$PIN_MALFORMED_REPORT" deploy_rollback_pin_image_id unavailable
if [[ "$PIN_MALFORMED_REPORT" == *'secret-raw-docker-error'* ]]; then
  echo 'Malformed Docker output leaked into the diagnostic.' >&2
  exit 1
fi

DOCKER_UNAVAILABLE_REPORT="$(DOCKER_INFO_FAIL=1 run_inspector "$TEST_REPO")"
assert_field "$DOCKER_UNAVAILABLE_REPORT" docker_daemon_available no
assert_field "$DOCKER_UNAVAILABLE_REPORT" docker_default_bridge_network_status unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" docker0_interface_status unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" bodycast_app_prod_found unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" bodycast_app_prod_release_matches_current_main unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" bodycast_app_prod_image_release_label_status unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_target_matched_workouts unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_target_matched_workout_alias_events unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_target_current_valid_events unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_target_strength_identity_events unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_target_local_day_events unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_target_current_valid_local_day_events unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_incident_training_source_changes unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_incident_source_changes_touching_target_model_date unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_incident_target_date_changes_acknowledged_in_window unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" energy_diagnostic_incident_target_date_changes_unacknowledged_now unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" caddy_named_container_inventory unknown
assert_field "$DOCKER_UNAVAILABLE_REPORT" database_network_client_inventory unavailable
assert_field "$DOCKER_UNAVAILABLE_REPORT" deploy_rollback_pin_state unknown

DOCKER_BRIDGE_UNAVAILABLE_REPORT="$(DOCKER_BRIDGE_NETWORK_FAIL=1 IP_DOCKER0_STATUS=absent run_inspector "$TEST_REPO")"
assert_field "$DOCKER_BRIDGE_UNAVAILABLE_REPORT" docker_default_bridge_network_status unavailable
assert_field "$DOCKER_BRIDGE_UNAVAILABLE_REPORT" docker0_interface_status absent

CADDY_VARIANT_REPORT="$(DOCKER_CADDY_NAMES=gymbeam-caddy-1 run_inspector "$TEST_REPO")"
assert_field "$CADDY_VARIANT_REPORT" caddy_named_container_inventory gymbeam-caddy-1
CADDY_TOO_MANY_REPORT="$(DOCKER_CADDY_NAMES=$'caddy-1\ncaddy-2\ncaddy-3\ncaddy-4\ncaddy-5\ncaddy-6\ncaddy-7\ncaddy-8\ncaddy-9\ncaddy-10\ncaddy-11' run_inspector "$TEST_REPO")"
assert_field "$CADDY_TOO_MANY_REPORT" caddy_named_container_inventory unknown

API_FAILURE_REPORT="$(FIXTURE_API_HEALTH_STATUS=503 FIXTURE_API_HEALTH_BODY='{"status":"error","private":"do-not-print"}' run_inspector "$TEST_REPO")"
assert_field "$API_FAILURE_REPORT" public_api_health_status 503
assert_field "$API_FAILURE_REPORT" public_api_health_body_matches no
if [[ "$API_FAILURE_REPORT" == *'do-not-print'* ]]; then
  echo 'API diagnostic leaked response body content.' >&2
  exit 1
fi

: > "$FIXTURE_ROOT/curl-events"
UI_EXTERNAL_REDIRECT_REPORT="$(FIXTURE_UI_REDIRECT_LOCATION='https://other.example.test/login' run_inspector "$TEST_REPO")"
EXTERNAL_REDIRECT_CURL_EVENTS="$(cat "$FIXTURE_ROOT/curl-events")"
assert_field "$UI_EXTERNAL_REDIRECT_REPORT" public_ui_status 307
assert_field "$UI_EXTERNAL_REDIRECT_REPORT" public_ui_html_response no
assert_field "$UI_EXTERNAL_REDIRECT_REPORT" public_ui_origin_matches_app_host no
assert_field "$UI_EXTERNAL_REDIRECT_REPORT" public_ui_redirect_blocked yes
assert_field "$UI_EXTERNAL_REDIRECT_REPORT" public_ui_probe_exit_code 47
if [[ "$UI_EXTERNAL_REDIRECT_REPORT" == *'other.example.test'* ]]; then
  echo 'UI diagnostic leaked an effective redirect host.' >&2
  exit 1
fi
if [[ "$EXTERNAL_REDIRECT_CURL_EVENTS" == *'https://other.example.test'* ]]; then
  echo 'UI diagnostic followed a redirect to another host.' >&2
  exit 1
fi

UI_UNHEALTHY_REPORT="$(FIXTURE_UI_FINAL_STATUS=503 run_inspector "$TEST_REPO")"
assert_field "$UI_UNHEALTHY_REPORT" public_ui_status 503
assert_field "$UI_UNHEALTHY_REPORT" public_ui_html_response yes

INSPECT_ERROR_PRESENT_REPORT="$(DOCKER_INSPECT_FAIL=bodycast-db-prod DOCKER_PS_PRESENT=bodycast-db-prod run_inspector "$TEST_REPO")"
assert_field "$INSPECT_ERROR_PRESENT_REPORT" bodycast_db_prod_found unknown
assert_field "$INSPECT_ERROR_PRESENT_REPORT" bodycast_db_prod_state unknown

INSPECT_ERROR_ABSENT_REPORT="$(DOCKER_INSPECT_FAIL=bodycast-db-prod run_inspector "$TEST_REPO")"
assert_field "$INSPECT_ERROR_ABSENT_REPORT" bodycast_db_prod_found no

INSPECT_AND_LIST_ERROR_REPORT="$(DOCKER_INSPECT_FAIL=bodycast-db-prod DOCKER_PS_FAIL=1 run_inspector "$TEST_REPO")"
assert_field "$INSPECT_AND_LIST_ERROR_REPORT" bodycast_db_prod_found unknown

SQLSTATE_REPORT="$(DOCKER_EXEC_RESULT='__diagnostic_query_error__|sqlstate-42P01|object-relation-target_workout_72_events' run_inspector "$TEST_REPO")"
assert_field "$SQLSTATE_REPORT" energy_diagnostic_inventory_status query-error-sqlstate-42P01-object-relation-target_workout_72_events
if [[ "$SQLSTATE_REPORT" == *'__diagnostic_query_error__'* || "$SQLSTATE_REPORT" == *'42P01: '* ]]; then
  echo 'Production diagnostic exposed an internal query error marker or message.' >&2
  exit 1
fi

TRAILING_REPORT="$(run_inspector "$TEST_REPO/")"
assert_field "$TRAILING_REPORT" deploy_path_has_trailing_slash yes
if [[ "$IS_LINUX" == 1 ]]; then
  assert_field "$TRAILING_REPORT" deploy_path_literal_matches_git_root no
  assert_field "$TRAILING_REPORT" deploy_path_canonical_matches_git_root yes
fi
assert_field "$TRAILING_REPORT" checkout_clean_as_existing_guard yes

if [[ "$IS_LINUX" == 1 ]] && ln -s "$TEST_REPO" "$FIXTURE_ROOT/repo-link" 2>/dev/null; then
  SYMLINK_REPORT="$(run_inspector "$FIXTURE_ROOT/repo-link")"
  assert_field "$SYMLINK_REPORT" deploy_path_is_symlink yes
  assert_field "$SYMLINK_REPORT" deploy_path_has_symlink_component yes
  assert_field "$SYMLINK_REPORT" deploy_path_canonical_matches_git_root yes
fi

printf 'tracked changed\n' > "$TEST_REPO/tracked.txt"
printf 'untracked\n' > "$TEST_REPO/untracked.txt"
INDEX_BEFORE_DIRTY="$(sha256sum "$TEST_REPO/.git/index" | awk '{print $1}')"
DIRTY_REPORT="$(run_inspector "$TEST_REPO")"
INDEX_AFTER_DIRTY="$(sha256sum "$TEST_REPO/.git/index" | awk '{print $1}')"
[[ "$INDEX_BEFORE_DIRTY" == "$INDEX_AFTER_DIRTY" ]] || { echo 'Dirty status inspection changed the Git index.' >&2; exit 1; }
assert_field "$DIRTY_REPORT" checkout_clean_as_existing_guard no
assert_field "$DIRTY_REPORT" tracked_unstaged_path_count 1
assert_field "$DIRTY_REPORT" tracked_staged_path_count 0
assert_field "$DIRTY_REPORT" untracked_path_count 1
assert_field "$DIRTY_REPORT" tracked_unstaged_path_sample tracked.txt
assert_field "$DIRTY_REPORT" untracked_path_sample untracked.txt

git -C "$TEST_REPO" add tracked.txt
printf 'secret-like name\n' > "$TEST_REPO/.env.production"
INDEX_BEFORE_STAGED="$(sha256sum "$TEST_REPO/.git/index" | awk '{print $1}')"
STAGED_REPORT="$(run_inspector "$TEST_REPO")"
INDEX_AFTER_STAGED="$(sha256sum "$TEST_REPO/.git/index" | awk '{print $1}')"
[[ "$INDEX_BEFORE_STAGED" == "$INDEX_AFTER_STAGED" ]] || { echo 'Staged status inspection changed the Git index.' >&2; exit 1; }
assert_field "$STAGED_REPORT" checkout_clean_as_existing_guard no
assert_field "$STAGED_REPORT" tracked_staged_path_count 1
assert_field "$STAGED_REPORT" untracked_path_count 2
assert_field "$STAGED_REPORT" tracked_staged_path_sample tracked.txt
UNTRACKED_SAMPLE="$(awk -F= '$1 == "untracked_path_sample" { sub(/^[^=]*=/, ""); print; exit }' <<<"$STAGED_REPORT")"
[[ "$UNTRACKED_SAMPLE" == *'untracked.txt'* && "$UNTRACKED_SAMPLE" == *'[redacted]'* ]] || {
  echo 'Expected safe untracked path and redaction marker in diagnostic sample.' >&2; exit 1;
}
if [[ "$STAGED_REPORT" == *'.env.production'* ]]; then
  echo 'Sensitive-looking filename was not redacted from diagnostic output.' >&2
  exit 1
fi

echo 'Production checkout diagnostic fixture passed.'
