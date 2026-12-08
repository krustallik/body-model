#!/usr/bin/env bash

# Read-only inspector for checkout state or the scoped Active Energy inventory.
# Inputs are provided by the fixed GitHub workflow over SSH
# stdin; secret values, arbitrary paths, and response bodies are never emitted.
set -uo pipefail
export LC_ALL=C
export GIT_OPTIONAL_LOCKS=0
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR \
  GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_PARAMETERS

DIAGNOSTIC_SCOPE="${BODYCAST_CHECKOUT_DIAGNOSTIC_SCOPE:-checkout}"
if [[ "$DIAGNOSTIC_SCOPE" != checkout && "$DIAGNOSTIC_SCOPE" != m1-active-energy ]]; then
  printf 'diagnostic_status=invalid_scope\n'
  exit 2
fi

emit() {
  printf '%s=%s\n' "$1" "$2"
}

MARKER_DIAGNOSTIC_TEMP_DIR=''
cleanup_marker_diagnostic_temp() {
  if [[ -n "$MARKER_DIAGNOSTIC_TEMP_DIR" && "$MARKER_DIAGNOSTIC_TEMP_DIR" == /tmp/bodycast-release-marker.* ]]; then
    local canonical_temp
    canonical_temp="$(realpath -e -- "$MARKER_DIAGNOSTIC_TEMP_DIR" 2>/dev/null || true)"
    if [[ -n "$canonical_temp" && "$canonical_temp" == /tmp/bodycast-release-marker.* \
      && "$canonical_temp" == "$MARKER_DIAGNOSTIC_TEMP_DIR" && -d "$canonical_temp" && ! -L "$canonical_temp" ]]; then
      rm -rf -- "$canonical_temp"
    fi
  fi
}
trap cleanup_marker_diagnostic_temp EXIT

bool() {
  if [[ "$1" == 1 ]]; then printf 'yes'; else printf 'no'; fi
}

candidate_compose_matches_running_app() {
  local compose_sha compose_output runtime_output compose_b64 runtime_b64 runtime_environment_match
  compose_sha="$(sha256sum "$DEPLOY_PATH/docker-compose.prod.yml" 2>/dev/null | awk '{print $1}')" || return 1
  [[ "$compose_sha" == "$COMPOSE_FILE_SHA256" ]] || return 1
  compose_output="$(cd -- "$DEPLOY_PATH" && docker compose -f docker-compose.prod.yml config --format json 2>/dev/null)" || return 1
  runtime_output="$(docker inspect --format '{{json .Config.Env}}' bodycast-app-prod 2>/dev/null)" || return 1
  compose_b64="$(printf '%s' "$compose_output" | base64 -w0)" || return 1
  runtime_b64="$(printf '%s' "$runtime_output" | base64 -w0)" || return 1
  runtime_environment_match="$(
    printf '%s\n%s\n' "$compose_b64" "$runtime_b64" | node --input-type=module -e '
let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const [composeB64, runtimeB64, ...extra] = input.trim().split(/\r?\n/);
  if (!composeB64 || !runtimeB64 || extra.length) throw new Error("malformed");
  const composeEnvironment = JSON.parse(Buffer.from(composeB64, "base64").toString("utf8"))?.services?.app?.environment;
  const runtimeEnvironment = JSON.parse(Buffer.from(runtimeB64, "base64").toString("utf8"));
  if (!composeEnvironment || typeof composeEnvironment !== "object" || Array.isArray(composeEnvironment) || !Array.isArray(runtimeEnvironment)) {
    throw new Error("malformed");
  }
  const runtime = new Map(runtimeEnvironment.map((item) => {
    if (typeof item !== "string" || !item.includes("=")) throw new Error("malformed");
    const separator = item.indexOf("=");
    return [item.slice(0, separator), item.slice(separator + 1)];
  }));
  const keys = ["DATABASE_URL", "NODE_ENV", "IOS_SHORTCUT_API_KEY", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL",
    "AUTH_TRUSTED_ORIGINS", "AUTH_TRUSTED_PROXIES", "AUTH_PROFILE_ONE_OWNER_EMAIL", "AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED",
    "AUTH_PUBLIC_REGISTRATION_ENABLED", "BREVO_API_KEY", "BREVO_SENDER_EMAIL", "BREVO_SENDER_NAME", "LEGACY_IOS_SHORTCUT_ENABLED"];
  const matches = keys.every((key) => {
    const candidate = composeEnvironment[key] == null ? undefined : String(composeEnvironment[key]);
    return candidate === runtime.get(key);
  });
  process.stdout.write(matches ? "yes" : "no");
} catch {
  process.stdout.write("no");
}
    '
  )" || return 1
  [[ "$runtime_environment_match" == yes ]]
}

read_only_auth_runtime_diagnostic() {
  local expected_owner_email_b64
  expected_owner_email_b64="$(printf '%s' "$EXPECTED_OWNER_EMAIL_B64" | base64 --decode 2>/dev/null | base64 -w0)" || return 1
  {
    printf 'const expectedOwnerEmail = Buffer.from("%s", "base64").toString("utf8");\n' "$expected_owner_email_b64"
    cat <<'NODE'
try {
  const { isIP } = await import("node:net");
  const env = process.env;
  const expectedOrigin = `https://${env.BODYCAST_AUTH_DIAGNOSTIC_APP_HOST}`;
  const placeholders = ["change_me", "replace_with_long_random_secret", "replace_with_strong_database_password", "replace_with_at_least_32_random_characters", "bodycast-local-development-only-secret-change-me", "bodycast-ci-only-auth-secret-not-for-deployment", "integration-test-secret", "fixture-better-auth-secret-0123456789", "fixture-ios-shortcut-secret", "isolated-test-shortcut-key-000000", "isolated-auth-test-secret-with-32-characters", "isolated-work-interval-auth-secret-with-32-characters", "a-long-test-secret", "a-long-model-test-secret"];
  // Mirrors the practical email pattern used by Zod in src/lib/env.ts.
  const emailPattern = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
  const emailValid = (value) => typeof value === "string" && value === value.trim() && emailPattern.test(value);
  const proxyValid = (entry) => {
    const slash = entry.lastIndexOf("/");
    const address = slash === -1 ? entry : entry.slice(0, slash);
    const family = isIP(address);
    if (!family) return false;
    if (slash === -1) return true;
    const prefixText = entry.slice(slash + 1);
    if (entry.indexOf("/") !== slash || !/^\d+$/.test(prefixText)) return false;
    const prefix = Number(prefixText);
    return prefix > 0 && prefix <= (family === 4 ? 32 : 128);
  };
  const validOrigin = (value) => {
    try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password; }
    catch { return false; }
  };
  const origin = (() => { try { return new URL(env.BETTER_AUTH_URL ?? ""); } catch { return null; } })();
  const origins = (env.AUTH_TRUSTED_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  const proxies = (env.AUTH_TRUSTED_PROXIES ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  const checks = {
    node_env_production: env.NODE_ENV === "production",
    secret_valid: typeof env.BETTER_AUTH_SECRET === "string" && env.BETTER_AUTH_SECRET.length >= 32 && !placeholders.includes(env.BETTER_AUTH_SECRET),
    url_matches: origin?.origin === expectedOrigin && origin.pathname === "/" && !origin.username && !origin.password,
    origins_valid: origins.every(validOrigin) && origins.every((item) => { try { return new URL(item).origin === expectedOrigin; } catch { return false; } }),
    proxies_valid: proxies.length > 0 && proxies.every(proxyValid),
    owner_email_valid: emailValid(env.AUTH_PROFILE_ONE_OWNER_EMAIL),
    owner_email_matches: emailValid(env.AUTH_PROFILE_ONE_OWNER_EMAIL)
      && emailValid(expectedOwnerEmail) && env.AUTH_PROFILE_ONE_OWNER_EMAIL.trim().toLowerCase() === expectedOwnerEmail.trim().toLowerCase(),
    profile_one_bootstrap_enabled: env.AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED === "true",
    public_registration_disabled: env.AUTH_PUBLIC_REGISTRATION_ENABLED === undefined || env.AUTH_PUBLIC_REGISTRATION_ENABLED === "false",
    brevo_configured: typeof env.BREVO_API_KEY === "string" && env.BREVO_API_KEY.length > 0
      && emailValid(env.BREVO_SENDER_EMAIL) && typeof env.BREVO_SENDER_NAME === "string"
      && env.BREVO_SENDER_NAME.trim().length > 0 && env.BREVO_SENDER_NAME.length <= 100,
    legacy_shortcut_enabled: env.LEGACY_IOS_SHORTCUT_ENABLED === "true",
    shortcut_key_valid: typeof env.IOS_SHORTCUT_API_KEY === "string" && env.IOS_SHORTCUT_API_KEY.length >= 16 && !placeholders.includes(env.IOS_SHORTCUT_API_KEY),
  };
  const staticReady = Object.values(checks).every(Boolean);
  let brevoApi = "not_checked";
  let senderActive = false;
  if (staticReady) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const headers = { "api-key": env.BREVO_API_KEY, accept: "application/json" };
      const [accountResponse, sendersResponse] = await Promise.all(["account", "senders"].map((path) => fetch(`https://api.brevo.com/v3/${path}`, {
        method: "GET", headers, redirect: "error", cache: "no-store", signal: controller.signal,
      })));
      if (accountResponse.ok && sendersResponse.ok) {
        const senders = await sendersResponse.json();
        senderActive = Array.isArray(senders?.senders) && senders.senders.some((sender) => typeof sender?.email === "string"
          && sender.email.toLowerCase() === env.BREVO_SENDER_EMAIL.toLowerCase() && sender.name === env.BREVO_SENDER_NAME && sender.active === true);
        brevoApi = "verified";
      } else {
        brevoApi = [accountResponse.status, sendersResponse.status].some((status) => status === 401 || status === 403) ? "rejected" : "unavailable";
      }
    } catch {
      brevoApi = "unavailable";
    } finally {
      clearTimeout(timeout);
    }
  }
  for (const [key, value] of Object.entries(checks)) process.stdout.write(`auth_runtime_${key}=${value ? "yes" : "no"}\n`);
  process.stdout.write(`auth_runtime_brevo_api=${brevoApi}\nauth_runtime_brevo_sender_active=${senderActive ? "yes" : "no"}\n`);
  process.stdout.write(`auth_runtime_ready=${staticReady && brevoApi === "verified" && senderActive ? "yes" : "no"}\n`);
} catch {
  process.stdout.write("auth_runtime_ready=no\n");
}
NODE
  } | docker exec --interactive --env "BODYCAST_AUTH_DIAGNOSTIC_APP_HOST=$APP_HOST" \
    bodycast-app-prod node --input-type=module 2>/dev/null
}

count_nul_records() {
  local count=0 record
  while IFS= read -r -d '' record; do
    count=$((count + 1))
  done
  printf '%s' "$count"
}

safe_path_sample() {
  local count=0 path='' lower_path='' safe_path=''
  while IFS= read -r -d '' path; do
    if (( count < 20 )); then
      if (( count > 0 )); then printf ';'; fi
      lower_path="${path,,}"
      case "$lower_path" in
        .*|*/.*|*secret*|*credential*|*password*|*token*|*private*|*config*|*runtime*|*backup*|*.pem|*.key|*.crt|*.p12|*.pfx|*.sql|*.dump|*.db|*.sqlite|*.env|*.env.*)
          safe_path='[redacted]'
          ;;
        *)
          safe_path="${path//[^A-Za-z0-9._\/+@-]/?}"
          ;;
      esac
      printf '%s' "$safe_path"
    fi
    count=$((count + 1))
  done
  if (( count == 0 )); then printf 'none'; elif (( count > 20 )); then printf ';[additional paths omitted]'; fi
}

read_only_energy_diagnostic_inventory() {
  local server_ip inventory shadow_payload_b64
  server_ip="$(docker inspect --format '{{ with index .NetworkSettings.Networks "bodycast-backend-prod" }}{{.IPAddress}}{{end}}' bodycast-db-prod 2>/dev/null)" || return 1
  [[ "$server_ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  inventory="$(docker exec --interactive bodycast-db-prod bash -s -- "$server_ip" 2>/dev/null <<'BASH'
set -Eeuo pipefail
server_ip="$1"
[[ "${POSTGRES_USER:-}" == "bodycast" && -n "${POSTGRES_PASSWORD:-}" ]] || exit 1
[[ "$POSTGRES_PASSWORD" != *$'\n'* && "$POSTGRES_PASSWORD" != *$'\r'* ]] || exit 1
umask 077
passfile="$(mktemp /tmp/bodycast-checkout-diagnostic.XXXXXX)"
error_file="$(mktemp /tmp/bodycast-checkout-diagnostic-error.XXXXXX)"
trap 'rm -f -- "$passfile" "$error_file"' EXIT
chmod 600 "$passfile"
escaped_password="${POSTGRES_PASSWORD//\\/\\\\}"
escaped_password="${escaped_password//:/\\:}"
printf '%s:%s:%s:%s:%s\n' "$server_ip" 5432 bodycast "$POSTGRES_USER" "$escaped_password" > "$passfile"
query="$(cat <<'SQL'
WITH other_client_backends AS (
  SELECT
    CASE
      WHEN application_name = 'bodycast-prisma-ddl-guard' THEN 'prisma_ddl_guard'
      WHEN application_name = 'bodycast-production-preflight' THEN 'production_preflight'
      WHEN application_name = 'bodycast-production-checkout-diagnostic' THEN 'checkout_diagnostic'
      WHEN lower(application_name) LIKE '%prisma%' THEN 'other_prisma'
      WHEN lower(application_name) LIKE 'bodycast%' THEN 'other_bodycast'
      WHEN lower(application_name) LIKE '%psql%' THEN 'psql'
      WHEN application_name = '' THEN 'unnamed'
      ELSE 'other'
    END || '_' || CASE state
      WHEN 'active' THEN 'active'
      WHEN 'idle' THEN 'idle'
      WHEN 'idle in transaction' THEN 'idle_in_transaction'
      ELSE 'other_state'
    END AS category
  FROM pg_stat_activity
  WHERE datname = current_database()
    AND backend_type = 'client backend'
    AND pid <> pg_backend_pid()
), activity_counts AS (
  SELECT category, count(*) AS backend_count
  FROM other_client_backends
  GROUP BY category
), refresh_queue_rows AS (
  SELECT 'health' AS queue_name, "requestedGeneration" > "completedGeneration" AS pending,
    "requestedGeneration" - "completedGeneration" AS generation_gap,
    "nextAttemptAt" <= now() AS attempt_due,
    ("nextAttemptAt" > now() AND "lastErrorAt" IS NOT NULL) AS in_backoff,
    false AS not_due,
    COALESCE("leaseUntil" > now(), false) AS lease_active,
    "lastErrorAt" IS NOT NULL AS has_error,
    "lastErrorType" = 'PhysiologyV7ConcurrentSourceChangeError' AS has_source_fence_error,
    "attemptCount" AS attempt_count,
    "requestedGeneration" AS requested_generation,
    "completedGeneration" AS completed_generation,
    0::bigint AS manual_recalculation_generation,
    CASE "lastErrorType"
      WHEN 'PhysiologyV7ConcurrentSourceChangeError' THEN 'PhysiologyV7ConcurrentSourceChangeError'
      WHEN 'NoActiveModelEpisodeError' THEN 'NoActiveModelEpisodeError'
      WHEN 'PrismaClientKnownRequestError' THEN 'PrismaClientKnownRequestError'
      WHEN 'PrismaClientInitializationError' THEN 'PrismaClientInitializationError'
      WHEN 'StalledWorkerProgress' THEN 'StalledWorkerProgress'
      WHEN 'TrainingRefreshWorkerLeaseLostError' THEN 'TrainingRefreshWorkerLeaseLostError'
      WHEN 'TypeError' THEN 'TypeError'
      WHEN 'RangeError' THEN 'RangeError'
      WHEN 'Error' THEN 'Error'
      ELSE CASE WHEN "lastErrorType" IS NULL THEN 'none' ELSE 'other' END
    END AS last_error_type,
    CASE WHEN "lastErrorAt" IS NULL THEN NULL::bigint
      ELSE GREATEST(0, floor(EXTRACT(EPOCH FROM (clock_timestamp() - "lastErrorAt")))::bigint)
    END AS last_error_age_seconds,
    'none'::text AS progress_stage,
    NULL::bigint AS progress_age_seconds
  FROM "HealthSyncRefreshJob"
  WHERE "profileId" = 1
  UNION ALL
  SELECT 'training' AS queue_name, "requestedGeneration" > "completedGeneration" AS pending,
    "requestedGeneration" - "completedGeneration" AS generation_gap,
    "dueAt" <= now() AND "nextAttemptAt" <= now() AS attempt_due,
    ("nextAttemptAt" > now() AND "lastErrorAt" IS NOT NULL) AS in_backoff,
    ("dueAt" IS NULL OR "dueAt" > now()) AS not_due,
    COALESCE("leaseUntil" > now(), false) AS lease_active,
    "lastErrorAt" IS NOT NULL AS has_error,
    "lastErrorType" = 'PhysiologyV7ConcurrentSourceChangeError' AS has_source_fence_error,
    "attemptCount" AS attempt_count,
    "requestedGeneration" AS requested_generation,
    "completedGeneration" AS completed_generation,
    "manualRecalculationGeneration" AS manual_recalculation_generation,
    CASE "lastErrorType"
      WHEN 'PhysiologyV7ConcurrentSourceChangeError' THEN 'PhysiologyV7ConcurrentSourceChangeError'
      WHEN 'NoActiveModelEpisodeError' THEN 'NoActiveModelEpisodeError'
      WHEN 'PrismaClientKnownRequestError' THEN 'PrismaClientKnownRequestError'
      WHEN 'PrismaClientInitializationError' THEN 'PrismaClientInitializationError'
      WHEN 'StalledWorkerProgress' THEN 'StalledWorkerProgress'
      WHEN 'TrainingRefreshWorkerLeaseLostError' THEN 'TrainingRefreshWorkerLeaseLostError'
      WHEN 'TypeError' THEN 'TypeError'
      WHEN 'RangeError' THEN 'RangeError'
      WHEN 'Error' THEN 'Error'
      ELSE CASE WHEN "lastErrorType" IS NULL THEN 'none' ELSE 'other' END
    END AS last_error_type,
    CASE WHEN "lastErrorAt" IS NULL THEN NULL::bigint
      ELSE GREATEST(0, floor(EXTRACT(EPOCH FROM (clock_timestamp() - "lastErrorAt")))::bigint)
    END AS last_error_age_seconds,
    CASE "lastProgressStage"
      WHEN 'claimed' THEN 'claimed'
      WHEN 'invalidate-replay-suffix' THEN 'invalidate-replay-suffix'
      WHEN 'active-energy-production-convergence' THEN 'active-energy-production-convergence'
      WHEN 'active-energy-candidate-refresh' THEN 'active-energy-candidate-refresh'
      WHEN 'training-glycogen-demand' THEN 'training-glycogen-demand'
      WHEN 'stepper-glycogen-demand' THEN 'stepper-glycogen-demand'
      WHEN 'glycogen-state-suffix' THEN 'glycogen-state-suffix'
      WHEN 'glycogen-state-replay' THEN 'glycogen-state-replay'
      WHEN 'relative-muscle-suffix' THEN 'relative-muscle-suffix'
      WHEN 'relative-muscle-suffix-replay' THEN 'relative-muscle-suffix-replay'
      WHEN 'relative-muscle-suffix-published' THEN 'relative-muscle-suffix-published'
      WHEN 'ffm-hypertrophy-suffix' THEN 'ffm-hypertrophy-suffix'
      WHEN 'clear-exact-training-blocks' THEN 'clear-exact-training-blocks'
      WHEN 'model-recovery' THEN 'model-recovery'
      WHEN 'unified-publication' THEN 'unified-publication'
      WHEN 'unified-publication-candidate-computation' THEN 'unified-publication-candidate-computation'
      WHEN 'acknowledge-generation' THEN 'acknowledge-generation'
      WHEN 'completed' THEN 'completed'
      WHEN 'retry-wait' THEN 'retry-wait'
      WHEN 'recovered-null-due-at' THEN 'recovered-null-due-at'
      WHEN 'stalled-lease-revoked' THEN 'stalled-lease-revoked'
      WHEN 'queued' THEN 'queued'
      ELSE CASE WHEN "lastProgressStage" IS NULL THEN 'none' ELSE 'other' END
    END AS progress_stage,
    CASE WHEN "lastProgressAt" IS NULL THEN NULL::bigint
      ELSE GREATEST(0, floor(EXTRACT(EPOCH FROM (clock_timestamp() - "lastProgressAt")))::bigint)
    END AS progress_age_seconds
  FROM "TrainingRefreshJob"
  WHERE "profileId" = 1
), refresh_queue_names(queue_name) AS (
  VALUES ('health'::text), ('training'::text)
), convergence_fence_summary AS (
  SELECT
    EXISTS (SELECT 1 FROM "UnifiedPublicationBlock"
      WHERE "profileId" = 1 AND "source" = 'active_energy' AND "sourceKey" = 'convergence') AS present,
    EXISTS (SELECT 1 FROM "UnifiedPublicationBlock"
      WHERE "profileId" = 1 AND "source" = 'active_energy' AND "sourceKey" = 'convergence'
        AND "ownerToken" IS NOT NULL AND "ownerLeaseUntil" > now()) AS live_owner
), recent_training_source_change_summary AS (
  SELECT COALESCE(string_agg(operation_kind || '=' || change_count::text, ',' ORDER BY operation_kind), 'none') AS summary
  FROM (
    SELECT CASE WHEN kind_rank <= 7 THEN source_kind ELSE 'other' END AS operation_kind,
      sum(change_count) AS change_count
    FROM (
      SELECT source_kind, change_count,
        row_number() OVER (ORDER BY change_count DESC, source_kind) AS kind_rank
      FROM (
        SELECT CASE WHEN "operationKind" ~ '^[a-z0-9_-]{1,64}$' THEN "operationKind" ELSE 'other' END AS source_kind,
          count(*) AS change_count
        FROM "TrainingSourceChange"
        WHERE "profileId" = 1 AND "createdAt" >= clock_timestamp() - INTERVAL '30 minutes'
        GROUP BY 1
      ) AS source_kinds
    ) AS ranked_source_kinds
    GROUP BY 1
  ) AS bounded_source_kinds
), training_pending_source_generation_summary AS (
  SELECT
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM "TrainingSourceChange" change
      WHERE change."profileId" = job."profileId"
        AND change."generation" = pending."generation"
        AND change."acknowledgedAt" IS NULL
    )) AS generations_with_unacknowledged_source,
    count(*) FILTER (WHERE pending."generation" <> job."manualRecalculationGeneration"
      AND NOT EXISTS (
        SELECT 1 FROM "TrainingSourceChange" change
        WHERE change."profileId" = job."profileId"
          AND change."generation" = pending."generation"
          AND change."acknowledgedAt" IS NULL
      )) AS missing_unacknowledged_source_generations
  FROM "TrainingRefreshJob" job
  CROSS JOIN LATERAL generate_series(job."completedGeneration" + 1, job."requestedGeneration") AS pending("generation")
  WHERE job."profileId" = 1
), refresh_queue_summary AS (
  SELECT string_agg(
    queue_name || '_pending=' || pending_count::text
      || ',' || queue_name || '_generation_gap=' || generation_gap::text
      || ',' || queue_name || '_runnable=' || runnable_count::text
      || ',' || queue_name || '_live_lease=' || live_lease_count::text
      || ',' || queue_name || '_backoff=' || backoff_count::text
      || ',' || queue_name || '_not_due=' || not_due_count::text
      || ',' || queue_name || '_last_error=' || last_error_count::text
      || ',' || queue_name || '_last_error_type=' || last_error_type
      || ',' || queue_name || '_last_error_age_seconds=' || COALESCE(last_error_age_seconds::text, 'none')
      || ',' || queue_name || '_fence_error=' || fence_error_count::text
      || ',' || queue_name || '_max_cumulative_attempts=' || max_cumulative_attempts::text
      || ',' || queue_name || '_requested_generation=' || requested_generation::text
      || ',' || queue_name || '_completed_generation=' || completed_generation::text
      || ',' || queue_name || '_manual_recalculation_generation=' || manual_recalculation_generation::text
      || ',' || queue_name || '_progress_stage=' || progress_stage
      || ',' || queue_name || '_progress_age_seconds=' || COALESCE(progress_age_seconds::text, 'none'),
    ',' ORDER BY queue_name)
      || ',convergence_fence_present=' || CASE WHEN (SELECT present FROM convergence_fence_summary) THEN '1' ELSE '0' END
      || ',convergence_fence_live_owner=' || CASE WHEN (SELECT live_owner FROM convergence_fence_summary) THEN '1' ELSE '0' END
      || ',training_pending_generations_with_unacknowledged_source=' || COALESCE((SELECT generations_with_unacknowledged_source::text FROM training_pending_source_generation_summary), '0')
      || ',training_pending_generations_missing_unacknowledged_source=' || COALESCE((SELECT missing_unacknowledged_source_generations::text FROM training_pending_source_generation_summary), '0')
      || ',recent_training_source_changes_top7_plus_other=' || (SELECT summary FROM recent_training_source_change_summary) AS summary
  FROM (
    SELECT queue_names.queue_name,
      count(*) FILTER (WHERE refresh_rows.pending) AS pending_count,
      COALESCE(sum(refresh_rows.generation_gap) FILTER (WHERE refresh_rows.pending), 0) AS generation_gap,
      count(*) FILTER (WHERE refresh_rows.pending AND refresh_rows.attempt_due AND NOT refresh_rows.lease_active) AS runnable_count,
      count(*) FILTER (WHERE refresh_rows.pending AND refresh_rows.lease_active) AS live_lease_count,
      count(*) FILTER (WHERE refresh_rows.pending AND refresh_rows.in_backoff) AS backoff_count,
      count(*) FILTER (WHERE refresh_rows.pending AND refresh_rows.not_due) AS not_due_count,
      count(*) FILTER (WHERE refresh_rows.pending AND refresh_rows.has_error) AS last_error_count,
      COALESCE(max(refresh_rows.last_error_type) FILTER (WHERE refresh_rows.pending AND refresh_rows.has_error), 'none') AS last_error_type,
      max(refresh_rows.last_error_age_seconds) FILTER (WHERE refresh_rows.pending AND refresh_rows.has_error) AS last_error_age_seconds,
      count(*) FILTER (WHERE refresh_rows.pending AND refresh_rows.has_source_fence_error) AS fence_error_count,
      COALESCE(max(refresh_rows.attempt_count) FILTER (WHERE refresh_rows.pending), 0) AS max_cumulative_attempts,
      COALESCE(max(refresh_rows.requested_generation) FILTER (WHERE refresh_rows.pending), 0) AS requested_generation,
      COALESCE(max(refresh_rows.completed_generation) FILTER (WHERE refresh_rows.pending), 0) AS completed_generation,
      COALESCE(max(refresh_rows.manual_recalculation_generation), 0) AS manual_recalculation_generation,
      COALESCE(max(refresh_rows.progress_stage) FILTER (WHERE refresh_rows.pending), 'none') AS progress_stage,
      max(refresh_rows.progress_age_seconds) FILTER (WHERE refresh_rows.pending) AS progress_age_seconds
    FROM refresh_queue_names AS queue_names
    LEFT JOIN refresh_queue_rows AS refresh_rows USING (queue_name)
    GROUP BY queue_names.queue_name
  ) AS per_queue
), incident_training_source_changes AS (
  SELECT "oldModelDates", "newModelDates", "acknowledgedAt"
  FROM "TrainingSourceChange"
  WHERE "profileId" = 1
    AND "createdAt" >= TIMESTAMPTZ '2026-11-25 00:00:00+00'
    AND "createdAt" < TIMESTAMPTZ '2026-12-01 00:00:00+00'
), incident_training_source_change_summary AS (
  SELECT
    count(*) AS source_changes,
    count(*) FILTER (WHERE "oldModelDates" @> ARRAY['2026-10-22']::varchar[]
      OR "newModelDates" @> ARRAY['2026-10-22']::varchar[]) AS source_changes_touching_target_model_date,
    count(*) FILTER (WHERE ("oldModelDates" @> ARRAY['2026-10-22']::varchar[]
      OR "newModelDates" @> ARRAY['2026-10-22']::varchar[])
      AND "acknowledgedAt" >= TIMESTAMPTZ '2026-11-25 00:00:00+00'
      AND "acknowledgedAt" < TIMESTAMPTZ '2026-12-01 00:00:00+00') AS target_date_changes_acknowledged_in_window,
    count(*) FILTER (WHERE ("oldModelDates" @> ARRAY['2026-10-22']::varchar[]
      OR "newModelDates" @> ARRAY['2026-10-22']::varchar[])
      AND "acknowledgedAt" IS NULL) AS target_date_changes_unacknowledged_now
  FROM incident_training_source_changes
), eligible_aliases AS (
  SELECT e."id" AS event_id, e."occurrenceAt" AS event_occurrence_at,
    a."sourceType", w."id" AS workout_id, w."supersededByWorkoutId", w."type"
  FROM "ActiveEnergyEventAlias" AS a
  JOIN "ActiveEnergyCanonicalEvent" AS e ON e."id" = a."eventId"
  JOIN "Workout" AS w ON w."id" = a."workoutId"
  WHERE a."profileId" = 1
    AND a."sourceType" IN ('workout', 'strength-session')
    AND a."workoutId" IS NOT NULL
    AND w."hiddenFromHistory" = false
    AND e."isStale" = false
    AND e."supersededByEventId" IS NULL
    AND e."currentSource" IS NOT NULL
    AND e."currentSource" <> 'unavailable'
    AND e."currentKcal" IS NOT NULL
    AND e."currentKcal" >= 0
    AND e."currentKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')
    AND e."currentResolutionFingerprint" ~ '^[a-f0-9]{64}$'
), current_events AS (
  SELECT event_id, min(event_occurrence_at) AS event_occurrence_at,
    bool_or("supersededByWorkoutId" IS NOT NULL) AS has_superseded_workout,
    bool_or("supersededByWorkoutId" IS NULL) AS has_current_workout,
    bool_or(lower(btrim("type")) = 'stair climbing') AS has_stair_climbing_workout,
    bool_or(lower(btrim("type")) = 'traditional strength training') AS has_strength_training_workout,
    bool_or("sourceType" = 'workout') AS has_workout_source_alias,
    bool_or("sourceType" = 'strength-session') AS has_strength_session_source_alias
  FROM eligible_aliases
  GROUP BY event_id
), target_strength_session_candidates AS (
  SELECT "id", "status", "entryMode", "matchedWorkoutId", "accountingTimeZone",
    "effectiveAccountingAt", "webStartedAt",
    COALESCE("effectiveAccountingAt", "webStartedAt") AS session_instant,
    (
      ("effectiveAccountingAt" >= TIMESTAMPTZ '2026-10-21 00:00:00+00'
        AND "effectiveAccountingAt" < TIMESTAMPTZ '2026-10-24 00:00:00+00')
      OR ("effectiveAccountingAt" IS NULL
        AND "webStartedAt" >= TIMESTAMPTZ '2026-10-21 00:00:00+00'
        AND "webStartedAt" < TIMESTAMPTZ '2026-10-24 00:00:00+00')
    ) AS is_in_acceptance_utc_window
  FROM "StrengthDiarySession"
  WHERE "profileId" = 1
), target_strength_session_localized AS (
  SELECT *,
    CASE WHEN is_in_acceptance_utc_window AND "accountingTimeZone" IS NOT NULL AND session_instant IS NOT NULL THEN
      to_char(session_instant AT TIME ZONE "accountingTimeZone", 'YYYY-MM-DD HH24:MI') = '2026-10-22 14:40'
    ELSE false END AS is_target_local_minute,
    CASE WHEN is_in_acceptance_utc_window AND "accountingTimeZone" IS NOT NULL AND "effectiveAccountingAt" IS NOT NULL THEN
      to_char("effectiveAccountingAt" AT TIME ZONE "accountingTimeZone", 'YYYY-MM-DD HH24:MI') = '2026-10-22 14:40'
    ELSE false END AS is_effective_target_local_minute,
    CASE WHEN is_in_acceptance_utc_window AND "accountingTimeZone" IS NOT NULL AND "webStartedAt" IS NOT NULL THEN
      to_char("webStartedAt" AT TIME ZONE "accountingTimeZone", 'YYYY-MM-DD HH24:MI') = '2026-10-22 14:40'
    ELSE false END AS is_web_started_target_local_minute,
    CASE WHEN is_in_acceptance_utc_window AND "accountingTimeZone" IS NOT NULL THEN
      TIMESTAMP '2026-10-22 00:00:00' AT TIME ZONE "accountingTimeZone"
    ELSE NULL END AS local_day_start
  FROM target_strength_session_candidates
), target_strength_session_day AS (
  SELECT
    count(*) FILTER (WHERE is_in_acceptance_utc_window) AS target_utc_window_matches,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND "accountingTimeZone" IS NULL) AS target_utc_window_missing_timezone,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND "status" = 'COMPLETED') AS target_completed_matches,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND "status" = 'COMPLETED'
      AND "entryMode" = 'LIVE') AS target_live_matches,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND "status" = 'COMPLETED'
      AND "entryMode" = 'LIVE' AND "matchedWorkoutId" IS NULL) AS target_unmatched_candidates,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND is_target_local_minute) AS target_local_minute_matches,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND is_effective_target_local_minute) AS target_effective_local_minute_matches,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND is_web_started_target_local_minute) AS target_web_started_local_minute_matches,
    count(*) FILTER (WHERE is_in_acceptance_utc_window AND is_target_local_minute
      AND "status" = 'COMPLETED' AND "entryMode" = 'LIVE' AND "matchedWorkoutId" IS NULL) AS target_session_matches,
    min(local_day_start) FILTER (WHERE is_in_acceptance_utc_window AND is_target_local_minute
      AND "status" = 'COMPLETED' AND "entryMode" = 'LIVE' AND "matchedWorkoutId" IS NULL) AS local_day_start
  FROM target_strength_session_localized
), target_web_started_live_sessions AS (
  SELECT "id", "matchedWorkoutId", local_day_start
  FROM target_strength_session_localized
  WHERE is_web_started_target_local_minute AND "status" = 'COMPLETED' AND "entryMode" = 'LIVE'
), target_web_started_session_energy AS (
  SELECT s."id" AS session_id, s."matchedWorkoutId" AS matched_workout_id,
    s.local_day_start, e."id" AS event_id, e."occurrenceAt" AS occurrence_at,
    e."isStale", e."supersededByEventId", e."currentSource", e."currentKcal",
    e."currentResolutionFingerprint", e."currentProvenance"
  FROM target_web_started_live_sessions AS s
  LEFT JOIN "ActiveEnergyEventAlias" AS a ON a."profileId" = 1
    AND a."workoutId" = s."matchedWorkoutId" AND a."sourceType" = 'workout'
  LEFT JOIN "ActiveEnergyCanonicalEvent" AS e ON e."id" = a."eventId"
), target_web_started_session_energy_counts AS (
  SELECT
    count(DISTINCT session_id) FILTER (WHERE matched_workout_id IS NOT NULL) AS matched_workouts,
    count(DISTINCT event_id) FILTER (WHERE event_id IS NOT NULL) AS matched_workout_alias_events,
    count(DISTINCT event_id) FILTER (WHERE event_id IS NOT NULL AND NOT "isStale"
      AND "supersededByEventId" IS NULL AND "currentSource" IS NOT NULL
      AND "currentSource" <> 'unavailable' AND "currentKcal" IS NOT NULL AND "currentKcal" >= 0
      AND "currentKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')
      AND "currentResolutionFingerprint" ~ '^[a-f0-9]{64}$') AS current_valid_events,
    count(DISTINCT event_id) FILTER (WHERE event_id IS NOT NULL
      AND "currentProvenance"->>'sourceIdentity' = 'strength-session:' || session_id::text) AS strength_identity_events,
    count(DISTINCT event_id) FILTER (WHERE event_id IS NOT NULL AND local_day_start IS NOT NULL
      AND occurrence_at >= local_day_start AND occurrence_at < local_day_start + INTERVAL '1 day') AS local_day_events,
    count(DISTINCT event_id) FILTER (WHERE event_id IS NOT NULL AND local_day_start IS NOT NULL
      AND occurrence_at >= local_day_start AND occurrence_at < local_day_start + INTERVAL '1 day'
      AND NOT "isStale" AND "supersededByEventId" IS NULL AND "currentSource" IS NOT NULL
      AND "currentSource" <> 'unavailable' AND "currentKcal" IS NOT NULL AND "currentKcal" >= 0
      AND "currentKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')
      AND "currentResolutionFingerprint" ~ '^[a-f0-9]{64}$') AS current_valid_local_day_events
  FROM target_web_started_session_energy
), target_workout_56 AS (
  SELECT w."id", w."type", w."hiddenFromHistory", w."activeEnergyKcal",
    w."manualActiveEnergyKcal",
    CASE WHEN lower(btrim(w."type")) = 'traditional strength training' THEN 'strength'
      WHEN lower(btrim(w."type")) = 'stair climbing' THEN 'stepper' ELSE 'other' END AS expected_kind
  FROM "Workout" AS w
  WHERE w."id" = 56
), target_workout_56_reconciliation AS (
  SELECT c."id" AS candidate_id, c."groupId", c."manualWorkoutId", c."garminWorkoutId",
    g."status", g."provisionalWorkoutId"
  FROM "StepperReconciliationCandidate" AS c
  JOIN "StepperReconciliationGroup" AS g ON g."id" = c."groupId"
  WHERE (c."manualWorkoutId" = 56 OR c."garminWorkoutId" = 56)
    AND g."status" IN ('pending', 'ambiguous', 'confirmed')
  ORDER BY c."groupId", c."id"
  LIMIT 1
), target_workout_56_reconciliation_pairs AS (
  SELECT c."manualWorkoutId", c."garminWorkoutId", c."candidateStatus"
  FROM "StepperReconciliationCandidate" AS c
  JOIN target_workout_56_reconciliation AS r ON r."groupId" = c."groupId"
  WHERE r."status" = 'ambiguous'
    OR (r."status" = 'confirmed' AND c."candidateStatus" = 'confirmed')
    OR (r."status" = 'pending' AND c."candidateStatus" = 'pending')
), target_workout_56_reconciliation_member_ids AS (
  SELECT "manualWorkoutId" AS "id" FROM target_workout_56_reconciliation_pairs
  UNION
  SELECT "garminWorkoutId" AS "id" FROM target_workout_56_reconciliation_pairs
), target_workout_56_representative AS (
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM target_workout_56_reconciliation) THEN 56
    WHEN (SELECT "status" FROM target_workout_56_reconciliation) = 'confirmed' THEN COALESCE(
      (SELECT "garminWorkoutId" FROM target_workout_56_reconciliation_pairs
        WHERE "candidateStatus" = 'confirmed' ORDER BY "manualWorkoutId", "garminWorkoutId" LIMIT 1),
      (SELECT "garminWorkoutId" FROM target_workout_56_reconciliation), 56)
    WHEN (SELECT "status" FROM target_workout_56_reconciliation) = 'pending' THEN COALESCE(
      (SELECT "provisionalWorkoutId" FROM target_workout_56_reconciliation),
      (SELECT "manualWorkoutId" FROM target_workout_56_reconciliation), 56)
    ELSE COALESCE((SELECT min("id") FROM target_workout_56_reconciliation_member_ids), 56)
  END AS "id"
), target_workout_56_events AS (
  SELECT DISTINCT e.*
  FROM target_workout_56 AS w
  JOIN "ActiveEnergyEventAlias" AS a ON a."profileId" = 1 AND a."workoutId" = w."id"
  JOIN "ActiveEnergyCanonicalEvent" AS e ON e."id" = a."eventId"
), target_workout_72 AS (
  SELECT w."id", w."type", w."hiddenFromHistory", w."createdAt", w."activeEnergyKcal",
    w."manualActiveEnergyKcal",
    CASE WHEN lower(btrim(w."type")) = 'traditional strength training' THEN 'strength'
      WHEN lower(btrim(w."type")) = 'stair climbing' THEN 'stepper' ELSE 'other' END AS expected_kind
  FROM "Workout" AS w
  WHERE w."id" = 72
), target_workout_72_events AS (
  SELECT DISTINCT e.*
  FROM target_workout_72 AS w
  JOIN "ActiveEnergyEventAlias" AS a ON a."profileId" = 1 AND a."workoutId" = w."id"
    AND a."sourceType" = 'workout'
  JOIN "ActiveEnergyCanonicalEvent" AS e ON e."id" = a."eventId"
), target_workout_72_selected_event AS (
  SELECT e.* FROM target_workout_72_events AS e ORDER BY e."id" LIMIT 1
), target_workout_72_selected_strength_session AS (
  SELECT e."id" AS event_id,
    CASE WHEN e."currentProvenance"->>'sourceIdentity' ~ '^strength-session:[0-9]+$'
      THEN substring(e."currentProvenance"->>'sourceIdentity' FROM '^strength-session:([0-9]+)$')::integer
      ELSE NULL END AS session_id
  FROM target_workout_72_selected_event AS e
), target_workout_56_canonical_event AS (
  SELECT e."inputFingerprint"
  FROM "ActiveEnergyEventAlias" AS a
  JOIN "ActiveEnergyCanonicalEvent" AS e ON e."id" = a."eventId"
  WHERE a."profileId" = 1 AND a."sourceType" = 'workout' AND a."sourceId" = '56'
)
SELECT count(*),
  count(*) FILTER (WHERE has_superseded_workout),
  count(*) FILTER (WHERE has_current_workout),
  count(*) FILTER (WHERE has_superseded_workout AND has_current_workout),
  count(*) FILTER (WHERE has_stair_climbing_workout),
  count(*) FILTER (WHERE has_strength_training_workout),
  count(*) FILTER (WHERE has_workout_source_alias),
  count(*) FILTER (WHERE has_strength_session_source_alias),
  (SELECT count(DISTINCT workout_id) FROM eligible_aliases),
  (SELECT target_utc_window_matches FROM target_strength_session_day),
  (SELECT target_utc_window_missing_timezone FROM target_strength_session_day),
  (SELECT target_completed_matches FROM target_strength_session_day),
  (SELECT target_live_matches FROM target_strength_session_day),
  (SELECT target_unmatched_candidates FROM target_strength_session_day),
  (SELECT target_local_minute_matches FROM target_strength_session_day),
  (SELECT target_effective_local_minute_matches FROM target_strength_session_day),
  (SELECT target_web_started_local_minute_matches FROM target_strength_session_day),
  (SELECT target_session_matches FROM target_strength_session_day),
  (SELECT count(*) FROM current_events CROSS JOIN target_strength_session_day
    WHERE target_session_matches = 1 AND event_occurrence_at < local_day_start),
  (SELECT count(*) FROM current_events CROSS JOIN target_strength_session_day
    WHERE target_session_matches = 1 AND event_occurrence_at >= local_day_start),
  (SELECT count(*) FROM target_workout_56 WHERE NOT "hiddenFromHistory"),
  (SELECT count(*) FROM target_workout_56 AS w
    JOIN "ActiveEnergyEventAlias" AS a ON a."profileId" = 1 AND a."workoutId" = w."id"),
  (SELECT count(DISTINCT e."id") FROM target_workout_56 AS w
    JOIN "ActiveEnergyEventAlias" AS a ON a."profileId" = 1 AND a."workoutId" = w."id"
    JOIN "ActiveEnergyCanonicalEvent" AS e ON e."id" = a."eventId"),
  (SELECT count(*) FROM target_workout_56 AS w CROSS JOIN target_workout_56_events AS e
    WHERE e."eventKind" = w.expected_kind),
  (SELECT count(*) FROM target_workout_56 AS w CROSS JOIN target_workout_56_events AS e
    WHERE e."logicalEventKey" = 'workout:56'
      OR (w.expected_kind = 'stepper' AND e."logicalEventKey" LIKE 'stepper-reconciliation:%')),
  (SELECT count(*) FROM target_workout_56_events AS e
    WHERE NOT e."isStale" AND e."supersededByEventId" IS NULL
      AND e."currentSource" IS NOT NULL AND e."currentSource" <> 'unavailable'
      AND e."currentKcal" IS NOT NULL AND e."currentKcal" >= 0
      AND e."currentKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')
      AND e."currentResolutionFingerprint" ~ '^[a-f0-9]{64}$'),
  (SELECT count(*) FROM target_workout_56_events AS e
    JOIN "ActiveEnergyResolutionRevision" AS r ON r."eventId" = e."id"
      AND r."revision" = e."resolutionRevision"
      AND r."resolutionFingerprint" = e."currentResolutionFingerprint"
      AND r."source" = e."currentSource"
      AND r."valueKcal" IS NOT DISTINCT FROM e."currentKcal"
      AND r."provenance" = e."currentProvenance"),
  (SELECT count(*) FROM target_workout_56_events AS e
    JOIN "ActiveEnergyCandidate" AS c ON c."eventId" = e."id"
      AND c."source" = e."currentSource"
      AND c."sourceIdentity" = e."currentProvenance"->>'sourceIdentity'
      AND c."sourceFingerprint" = e."currentProvenance"->>'sourceFingerprint'
      AND c."availability" = 'available'
      AND c."valueKcal" IS NOT DISTINCT FROM e."currentKcal"),
  (SELECT count(*) FROM target_workout_56 AS w
    WHERE w."activeEnergyKcal" IS NOT NULL OR w."manualActiveEnergyKcal" IS NOT NULL),
  (SELECT count(*) FROM target_workout_56_events AS e
    JOIN "ActiveEnergyCandidate" AS c ON c."eventId" = e."id"
    WHERE c."availability" = 'available' AND c."valueKcal" IS NOT NULL
      AND c."valueKcal" >= 0 AND c."valueKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')),
  (SELECT COALESCE(max(CASE e."currentSource"
      WHEN 'manual-kcal' THEN 1 WHEN 'device-kcal' THEN 2
      WHEN 'bodycast-stepper-mechanical' THEN 3
      WHEN 'bodycast-strength-estimate' THEN 4
      WHEN 'bodycast-strength-met-fallback' THEN 5
      WHEN 'unavailable' THEN 0 ELSE 6 END), -1)
    FROM target_workout_56_events AS e),
  (SELECT COALESCE(max(CASE w.expected_kind WHEN 'strength' THEN 1 WHEN 'stepper' THEN 2 ELSE 3 END), -1)
    FROM target_workout_56 AS w),
  (SELECT COALESCE(max(CASE
      WHEN e."currentProvenance"->>'sourceIdentity' = 'stepper-shadow:56' THEN 1
      WHEN e."currentProvenance"->>'sourceIdentity' = 'stepper-manual-steps:56' THEN 2
      WHEN e."currentProvenance"->>'sourceIdentity' LIKE 'stepper-shadow:%' THEN 3
      WHEN e."currentProvenance"->>'sourceIdentity' LIKE 'stepper-manual-steps:%' THEN 4
      WHEN e."currentProvenance"->>'sourceIdentity' LIKE 'strength-session:%' THEN 5
      WHEN e."currentProvenance"->>'sourceIdentity' = 'workout:56:manual' THEN 6
      WHEN e."currentProvenance"->>'sourceIdentity' = 'workout:56:device' THEN 7
      ELSE 8 END), 0)
    FROM target_workout_56_events AS e),
  (SELECT matched_workouts FROM target_web_started_session_energy_counts),
  (SELECT matched_workout_alias_events FROM target_web_started_session_energy_counts),
  (SELECT current_valid_events FROM target_web_started_session_energy_counts),
  (SELECT strength_identity_events FROM target_web_started_session_energy_counts),
  (SELECT local_day_events FROM target_web_started_session_energy_counts),
  (SELECT current_valid_local_day_events FROM target_web_started_session_energy_counts),
  (SELECT source_changes FROM incident_training_source_change_summary),
  (SELECT source_changes_touching_target_model_date FROM incident_training_source_change_summary),
  (SELECT target_date_changes_acknowledged_in_window FROM incident_training_source_change_summary),
  (SELECT target_date_changes_unacknowledged_now FROM incident_training_source_change_summary),
  COALESCE((SELECT summary FROM refresh_queue_summary), 'none'),
  COALESCE((SELECT string_agg(category || '=' || backend_count::text, ',' ORDER BY category)
    FROM activity_counts), 'none'),
  COALESCE((SELECT replace(replace(encode(convert_to(jsonb_build_object(
      'modelRevision', s."modelRevision",
      'sourceFingerprint', s."sourceFingerprint",
      'result', s."result",
      'canonicalEventInputFingerprint', (SELECT e."inputFingerprint" FROM target_workout_56_canonical_event AS e),
      'reconciliationStatus', COALESCE((SELECT r."status" FROM target_workout_56_reconciliation AS r), 'none'),
      'reconciliationRepresentativeIsWorkout56', ((SELECT "id" FROM target_workout_56_representative) = 56),
      'reconciliationRepresentativeVisible', EXISTS (SELECT 1 FROM "Workout" AS w
        JOIN target_workout_56_representative AS r ON r."id" = w."id" WHERE NOT w."hiddenFromHistory"),
      'reconciliationRepresentativeShadowExists', EXISTS (SELECT 1 FROM "ExperimentalStepperActiveEnergyShadow" AS target
        JOIN target_workout_56_representative AS r ON r."id" = target."workoutId" AND target."profileId" = 1),
      'shadowPresent', s."workoutId" IS NOT NULL,
      'targetWorkout72', COALESCE((SELECT jsonb_build_object(
        'visible', NOT "hiddenFromHistory",
        'expectedKind', expected_kind,
        'createdOnOrAfterAcceptanceCutoff', "createdAt" >= TIMESTAMPTZ '2026-10-22 00:00:00+00',
        'rawEnergyNonNull', "activeEnergyKcal" IS NOT NULL OR "manualActiveEnergyKcal" IS NOT NULL,
        'workoutAliasCount', (SELECT count(*) FROM "ActiveEnergyEventAlias" AS a
          WHERE a."profileId" = 1 AND a."sourceType" = 'workout' AND a."workoutId" = 72),
        'canonicalEventCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e),
        'eventKindMatchCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e
          WHERE e."eventKind" = (SELECT expected_kind FROM target_workout_72)),
        'logicalIdentityMatchCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e
          WHERE e."logicalEventKey" = 'workout:72'
            OR ((SELECT expected_kind FROM target_workout_72) = 'stepper'
              AND e."logicalEventKey" LIKE 'stepper-reconciliation:%')),
        'currentValidCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e
          WHERE NOT e."isStale" AND e."supersededByEventId" IS NULL
            AND e."currentSource" IS NOT NULL AND e."currentSource" <> 'unavailable'
            AND e."currentKcal" IS NOT NULL AND e."currentKcal" >= 0
            AND e."currentKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')
            AND e."currentResolutionFingerprint" ~ '^[a-f0-9]{64}$'),
        'resolutionRevisionMatchCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e
          JOIN "ActiveEnergyResolutionRevision" AS r ON r."eventId" = e."id"
            AND r."revision" = e."resolutionRevision"
            AND r."resolutionFingerprint" = e."currentResolutionFingerprint"
            AND r."source" = e."currentSource"
            AND r."valueKcal" IS NOT DISTINCT FROM e."currentKcal"
            AND r."provenance" = e."currentProvenance"),
        'selectedCandidateMatchCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e
          JOIN "ActiveEnergyCandidate" AS c ON c."eventId" = e."id"
            AND c."source" = e."currentSource"
            AND c."sourceIdentity" = e."currentProvenance"->>'sourceIdentity'
            AND c."sourceFingerprint" = e."currentProvenance"->>'sourceFingerprint'
            AND c."availability" = 'available'
            AND c."valueKcal" IS NOT DISTINCT FROM e."currentKcal"),
        'selectedCandidateEvidenceMatchCount', (SELECT count(DISTINCT e."id") FROM target_workout_72_events AS e
          JOIN "ActiveEnergyCandidate" AS c ON c."eventId" = e."id"
            AND c."source" = e."currentSource"
            AND c."sourceIdentity" = e."currentProvenance"->>'sourceIdentity'
            AND c."sourceFingerprint" = e."currentProvenance"->>'sourceFingerprint'
            AND c."availability" = 'available'
            AND c."valueKcal" IS NOT DISTINCT FROM e."currentKcal"
            AND c."provenance" = e."currentProvenance"->'evidence'),
        'availableCandidateCount', (SELECT count(*) FROM target_workout_72_events AS e
          JOIN "ActiveEnergyCandidate" AS c ON c."eventId" = e."id"
          WHERE c."availability" = 'available' AND c."valueKcal" IS NOT NULL
            AND c."valueKcal" >= 0 AND c."valueKcal"::text NOT IN ('NaN', 'Infinity', '-Infinity')),
        'selectedSourceCodeFirstEvent', (SELECT CASE e."currentSource"
          WHEN 'manual-kcal' THEN 1 WHEN 'device-kcal' THEN 2
          WHEN 'bodycast-stepper-mechanical' THEN 3 WHEN 'bodycast-strength-estimate' THEN 4
          WHEN 'bodycast-strength-met-fallback' THEN 5 WHEN 'unavailable' THEN 0 ELSE 6 END
          FROM target_workout_72_events AS e ORDER BY e."id" LIMIT 1),
        'selectedIdentityCodeFirstEvent', (SELECT CASE
          WHEN e."currentProvenance"->>'sourceIdentity' = 'stepper-shadow:72' THEN 1
          WHEN e."currentProvenance"->>'sourceIdentity' LIKE 'stepper-shadow:%' THEN 2
          WHEN e."currentProvenance"->>'sourceIdentity' LIKE 'stepper-manual-steps:%' THEN 3
          WHEN e."currentProvenance"->>'sourceIdentity' LIKE 'strength-session:%' THEN 4
          WHEN e."currentProvenance"->>'sourceIdentity' = 'workout:72:manual' THEN 5
          WHEN e."currentProvenance"->>'sourceIdentity' = 'workout:72:device' THEN 6
          ELSE 7 END FROM target_workout_72_events AS e ORDER BY e."id" LIMIT 1),
        'stepperShadowPresent', EXISTS (SELECT 1 FROM "ExperimentalStepperActiveEnergyShadow" AS s
          WHERE s."profileId" = 1 AND s."workoutId" = 72),
        'strengthBinding', COALESCE((SELECT jsonb_build_object(
          'selectedSourceIsStrengthEstimate', e."currentSource" = 'bodycast-strength-estimate',
          'selectedIdentityIsStrengthSession', selected.session_id IS NOT NULL,
          'sessionExists', session."id" IS NOT NULL,
          'sessionCompleted', session."status" = 'COMPLETED',
          'sessionMatchedToWorkout72', session."matchStatus" = 'MATCHED' AND session."matchedWorkoutId" = 72,
          'strengthSessionAliasCount', (SELECT count(*) FROM "ActiveEnergyEventAlias" AS alias
            WHERE alias."profileId" = 1 AND alias."sourceType" = 'strength-session'
              AND alias."sourceId" = selected.session_id::text),
          'strengthSessionAliasSameEventCount', (SELECT count(*) FROM "ActiveEnergyEventAlias" AS alias
            WHERE alias."profileId" = 1 AND alias."sourceType" = 'strength-session'
              AND alias."sourceId" = selected.session_id::text AND alias."eventId" = e."id"),
          'snapshotExists', snapshot."id" IS NOT NULL,
          'snapshotRevisionMatchesSession', snapshot."snapshotRevision" = session."currentSnapshotRevision",
          'snapshotAccountingRevisionMatchesSession', snapshot."accountingInputRevision" = session."accountingInputRevision",
          'snapshotPayloadIdentityMatches', snapshot."payload"->>'sessionId' = session."id"::text
            AND snapshot."payload"->>'snapshotRevision' = snapshot."snapshotRevision"::text
            AND snapshot."payload"->>'accountingInputRevision' = session."accountingInputRevision"::text,
          'snapshotFingerprintMatchesPayload', snapshot."inputFingerprint" = snapshot."payload"->>'inputFingerprint',
          'snapshotMassReferenceMatchesPayload', snapshot."payload"->'massReference' IS NOT NULL,
          'shadowExists', shadow."sessionId" IS NOT NULL,
          'shadowModelRevisionMatches', shadow."modelRevision" = 'experimental-strength-active-energy-v1',
          'shadowInputFingerprintMatchesSelected', shadow."result"->>'inputFingerprint' = e."currentProvenance"->>'sourceFingerprint',
          'shadowAvailable', shadow."result"->>'availability' = 'available',
          'selectedCandidateKcal', candidate."valueKcal",
          'shadowSourceFingerprint', shadow."sourceFingerprint",
          'shadowResult', shadow."result",
          'selectedCandidateProvenanceMatchesShadow', candidate."provenance" = jsonb_build_object(
            'estimator', 'experimental-strength-active-energy-v1',
            'stage02MassReference', COALESCE(shadow."result"->'stage02MassReference', 'null'::jsonb),
            'stage02SnapshotRevision', COALESCE(shadow."result"->'stage02SnapshotRevision', 'null'::jsonb),
            'energyMassReference', COALESCE(shadow."result"->'energyMassReference', 'null'::jsonb),
            'energyMassResolutionIdentity', COALESCE(shadow."result"->'energyMassResolutionIdentity', 'null'::jsonb),
            'energyMassResolutionMethodVersion', COALESCE(shadow."result"->'energyMassResolutionMethodVersion', 'null'::jsonb)),
          'shadowStage02MassMatchesSnapshot', shadow."result"->'stage02MassReference' = snapshot."payload"->'massReference',
          'shadowStage02RevisionMatchesSnapshot', shadow."result"->>'stage02SnapshotRevision' = snapshot."payload"->>'snapshotRevision',
          'shadowStage02IdentityMatchesSnapshot', shadow."result"->>'stage02MassResolutionIdentity' = snapshot."payload"->>'massResolutionIdentity',
          'stage02MassStatus', snapshot."payload"->'massReference'->>'status',
          'energyMassMatchesAvailableStage02', CASE
            WHEN snapshot."payload"->'massReference'->>'status' IS NOT NULL
              AND snapshot."payload"->'massReference'->>'status' <> 'unavailable'
            THEN shadow."result"->'energyMassReference' = snapshot."payload"->'massReference'
              AND shadow."result"->>'energyMassResolutionIdentity' = snapshot."payload"->>'massResolutionIdentity'
              AND shadow."result"->'energyMassResolutionMethodVersion' = 'null'::jsonb
            ELSE NULL END,
          'shadowStage02RevisionIsCurrent', shadow."result"->>'stage02SnapshotRevision' = session."currentSnapshotRevision"::text
        ) FROM target_workout_72_selected_strength_session AS selected
          LEFT JOIN target_workout_72_selected_event AS e ON e."id" = selected.event_id
          LEFT JOIN "StrengthDiarySession" AS session ON session."id" = selected.session_id
          LEFT JOIN "StrengthSessionAccountingSnapshot" AS snapshot
            ON snapshot."sessionId" = session."id" AND snapshot."snapshotRevision" = session."currentSnapshotRevision"
          LEFT JOIN "ExperimentalStrengthEnergyShadow" AS shadow ON shadow."sessionId" = session."id"
          LEFT JOIN "ActiveEnergyCandidate" AS candidate ON candidate."eventId" = e."id"
            AND candidate."source" = e."currentSource"
            AND candidate."sourceIdentity" = e."currentProvenance"->>'sourceIdentity'
            AND candidate."sourceFingerprint" = e."currentProvenance"->>'sourceFingerprint'
            AND candidate."availability" = 'available'
            AND candidate."valueKcal" IS NOT DISTINCT FROM e."currentKcal"
        ), jsonb_build_object('selectedSourceIsStrengthEstimate', false))
      ) FROM target_workout_72), jsonb_build_object('visible', false, 'expectedKind', 'missing'))
    )::text, 'UTF8'), 'base64'), E'\n', ''), E'\r', '')
    FROM (SELECT 1) AS diagnostic_anchor
    LEFT JOIN "ExperimentalStepperActiveEnergyShadow" AS s
      ON s."profileId" = 1 AND s."workoutId" = 56), 'none')
FROM current_events
SQL
)"
if ! query_result="$(PGPASSFILE="$passfile" \
  PGAPPNAME=bodycast-production-checkout-diagnostic \
  PGCONNECT_TIMEOUT=5 \
  PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15000 -c lock_timeout=5000' \
  psql --no-psqlrc --quiet --tuples-only --no-align --field-separator='|' --no-password \
    --set=ON_ERROR_STOP=1 --set=VERBOSITY=verbose \
    --host "$server_ip" --username="$POSTGRES_USER" --dbname=bodycast \
    --command "BEGIN READ ONLY; $query; ROLLBACK" 2>"$error_file")"; then
  sqlstate="$(sed -nE 's/^[A-Z]+:[[:space:]]+([0-9A-Z]{5})(:|$).*/\1/p' "$error_file" | head -n 1)"
  if [[ "$sqlstate" =~ ^[0-9A-Z]{5}$ ]]; then
    safe_object="$(sed -nE \
      -e 's/^[A-Z]+:[[:space:]]+[0-9A-Z]{5}:[[:space:]]+relation "([A-Za-z0-9_]+)" does not exist.*/relation-\1/p' \
      -e 's/^[A-Z]+:[[:space:]]+[0-9A-Z]{5}:[[:space:]]+missing FROM-clause entry for table "([A-Za-z0-9_]+)".*/table-reference-\1/p' \
      "$error_file" | head -n 1)"
    case "$safe_object" in
      relation-Workout|relation-ActiveEnergyEventAlias|relation-ActiveEnergyCanonicalEvent|relation-ActiveEnergyResolutionRevision|relation-ActiveEnergyCandidate|relation-ExperimentalStepperActiveEnergyShadow|relation-ExperimentalStrengthEnergyShadow|relation-StrengthSessionAccountingSnapshot|relation-StepperReconciliationCandidate|relation-StepperReconciliationGroup|relation-StrengthDiarySession|relation-HealthSyncRefreshJob|relation-TrainingRefreshJob|relation-UnifiedPublicationBlock|relation-eligible_aliases|relation-current_events|relation-target_strength_session_candidates|relation-target_strength_session_localized|relation-target_strength_session_day|relation-target_workout_56|relation-target_workout_56_reconciliation|relation-target_workout_56_reconciliation_pairs|relation-target_workout_56_reconciliation_member_ids|relation-target_workout_56_representative|relation-target_workout_56_events|relation-target_workout_72|relation-target_workout_72_events|relation-target_workout_72_selected_event|relation-target_workout_72_selected_strength_session|relation-target_workout_56_canonical_event|table-reference-w|table-reference-e|table-reference-a|table-reference-c|table-reference-r|table-reference-s|table-reference-session|table-reference-snapshot|table-reference-shadow|table-reference-candidate)
        printf '__diagnostic_query_error__|sqlstate-%s|object-%s\n' "$sqlstate" "$safe_object"
        ;;
      *) printf '__diagnostic_query_error__|sqlstate-%s\n' "$sqlstate" ;;
    esac
  else
    printf '__diagnostic_query_error__|connection-or-client\n'
  fi
  exit 0
fi
printf '%s\n' "$query_result"
BASH
)" || return 1
  if [[ "$inventory" =~ ^__diagnostic_query_error__\|sqlstate-([0-9A-Z]{5})\|object-([A-Za-z0-9_-]+)$ ]]; then
    printf '__diagnostic_query_error__|sqlstate-%s|object-%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
    return 1
  fi
  if [[ "$inventory" =~ ^__diagnostic_query_error__\|(sqlstate-[0-9A-Z]{5}|connection-or-client)$ ]]; then
    printf '%s\n' "$inventory"
    return 1
  fi
  shadow_payload_b64="${inventory##*|}"
  inventory="${inventory%|*}"
  activity_summary="${inventory##*|}"
  inventory="${inventory%|*}"
  refresh_queue_summary="${inventory##*|}"
  inventory="${inventory%|*}"
  [[ "$activity_summary" =~ ^(none|[a-z_]+=[0-9]+(,[a-z_]+=[0-9]+)*)$ ]] || {
    printf '__diagnostic_query_error__|invalid-activity-result-shape\n'
    return 1
  }
  [[ "$refresh_queue_summary" =~ ^health_pending=[0-9]+,health_generation_gap=[0-9]+,health_runnable=[0-9]+,health_live_lease=[0-9]+,health_backoff=[0-9]+,health_not_due=[0-9]+,health_last_error=[0-9]+,health_last_error_type=(none|other|[A-Za-z][A-Za-z0-9_$]{0,63}),health_last_error_age_seconds=(none|[0-9]+),health_fence_error=[0-9]+,health_max_cumulative_attempts=[0-9]+,health_requested_generation=[0-9]+,health_completed_generation=[0-9]+,health_manual_recalculation_generation=[0-9]+,health_progress_stage=none,health_progress_age_seconds=none,training_pending=[0-9]+,training_generation_gap=[0-9]+,training_runnable=[0-9]+,training_live_lease=[0-9]+,training_backoff=[0-9]+,training_not_due=[0-9]+,training_last_error=[0-9]+,training_last_error_type=(none|other|[A-Za-z][A-Za-z0-9_$]{0,63}),training_last_error_age_seconds=(none|[0-9]+),training_fence_error=[0-9]+,training_max_cumulative_attempts=[0-9]+,training_requested_generation=[0-9]+,training_completed_generation=[0-9]+,training_manual_recalculation_generation=[0-9]+,training_progress_stage=[a-z0-9_-]+,training_progress_age_seconds=(none|[0-9]+),convergence_fence_present=[01],convergence_fence_live_owner=[01],training_pending_generations_with_unacknowledged_source=[0-9]+,training_pending_generations_missing_unacknowledged_source=[0-9]+,recent_training_source_changes_top7_plus_other=(none|[a-z0-9_=-]+(,[a-z0-9_=-]+)*)$ ]] || {
    printf '__diagnostic_query_error__|invalid-queue-result-shape\n'
    return 1
  }
  [[ "$inventory" =~ ^([0-9]+\|){42}[0-9]+$ ]] || { printf '__diagnostic_query_error__|invalid-result-shape\n'; return 1; }
  [[ "$shadow_payload_b64" == none || "$shadow_payload_b64" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] || return 1
  printf '%s\n%s\n%s\n%s\n' "$inventory" "$shadow_payload_b64" "$activity_summary" "$refresh_queue_summary"
}

read_only_m1_production_container_log_summary() {
  local container="${1:-bodycast-app-prod}" parser_source output summary status_line docker_status head_status parser_status
  [[ "$container" == bodycast-app-prod || "$container" == bodycast-app-worker-prod \
    || "$container" == bodycast-app-candidate ]] || {
    printf 'unavailable'
    return 0
  }
  if [[ ! "${BODYCAST_APP_LOG_PARSER_B64:-}" =~ ^[A-Za-z0-9+/]+={0,2}$ || ${#BODYCAST_APP_LOG_PARSER_B64} -gt 65536 ]] \
    || ! command -v node >/dev/null 2>&1; then
    printf 'unavailable'
    return 0
  fi
  parser_source="$(printf '%s' "$BODYCAST_APP_LOG_PARSER_B64" | base64 --decode 2>/dev/null)" || {
    printf 'unavailable'
    return 0
  }
  if [[ ${#parser_source} -lt 1000 || ${#parser_source} -gt 49152 ]]; then
    printf 'unavailable'
    return 0
  fi

  # Keep raw production records on the VPS and in a bounded pipe only. Docker
  # Bounds are enforced at both points: Docker returns at most one record
  # beyond the parser's 10,001-line cap, and head closes the stream after one
  # byte beyond the parser's 4 MiB cap. That sentinel lets the parser report
  # partial rather than complete when either input limit is reached.
  output="$(
    docker logs --since=4h --tail=10002 "$container" 2>/dev/null \
      | head -c 4194305 \
      | BODYCAST_PRODUCTION_LOG_SUMMARY=1 node --input-type=module -e "$parser_source" 2>/dev/null
    pipeline_status=("${PIPESTATUS[@]}")
    printf '\n__BODYCAST_LOG_PIPE_STATUS__%s,%s,%s' \
      "${pipeline_status[0]:-1}" "${pipeline_status[1]:-1}" "${pipeline_status[2]:-1}"
  )"
  status_line="${output##*$'\n'}"
  summary="${output%$'\n'__BODYCAST_LOG_PIPE_STATUS__*}"
  summary="${summary%$'\n'}"
  if [[ "$status_line" =~ ^__BODYCAST_LOG_PIPE_STATUS__([0-9]+),([0-9]+),([0-9]+)$ ]]; then
    docker_status="${BASH_REMATCH[1]}"
    head_status="${BASH_REMATCH[2]}"
    parser_status="${BASH_REMATCH[3]}"
  else
    printf 'unavailable'
    return 0
  fi
  if [[ "$head_status" != 0 || "$parser_status" != 0 || ( "$docker_status" != 0 && "$docker_status" != 141 ) \
    || ${#summary} -gt 16000 || "$summary" != \{*\} ]]; then
    printf 'unavailable'
    return 0
  fi
  if [[ "$docker_status" == 141 && "$summary" != *'"truncated":true'* ]]; then
    printf 'unavailable'
    return 0
  fi
  printf '%s' "$summary" | base64 -w0 || printf 'unavailable'
}

git_ro() {
  GIT_OPTIONAL_LOCKS=0 git -c core.fsmonitor=false -c core.untrackedCache=false "$@"
}

stat_fields() {
  stat -Lc '%u %g %a' -- "$1" 2>/dev/null || printf 'unavailable unavailable unavailable'
}

if [[ ! "${DEPLOY_PATH_B64:-}" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]; then
  emit diagnostic_status invalid_path_input
  exit 2
fi

DEPLOY_PATH="$(printf '%s' "$DEPLOY_PATH_B64" | base64 --decode 2>/dev/null)" || {
  emit diagnostic_status invalid_path_input
  exit 2
}
if [[ "$DEPLOY_PATH" != /* || "$DEPLOY_PATH" == *$'\n'* || "$DEPLOY_PATH" == *$'\r'* ]]; then
  emit diagnostic_status invalid_path_input
  exit 2
fi

if [[ "$DIAGNOSTIC_SCOPE" == checkout ]]; then
  if [[ ! "${APP_HOST_B64:-}" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]; then
    emit diagnostic_status invalid_app_host_input
    exit 2
  fi
  APP_HOST="$(printf '%s' "$APP_HOST_B64" | base64 --decode 2>/dev/null)" || {
    emit diagnostic_status invalid_app_host_input
    exit 2
  }
  if [[ ! "$APP_HOST" =~ ^[A-Za-z0-9.-]+$ ]]; then
    emit diagnostic_status invalid_app_host_input
    exit 2
  fi
  COMPOSE_FILE_SHA256="${COMPOSE_FILE_SHA256:-}"
  if [[ ! "$COMPOSE_FILE_SHA256" =~ ^[a-f0-9]{64}$ ]]; then
    emit diagnostic_status invalid_compose_file_hash_input
    exit 2
  fi
  if [[ ! "${EXPECTED_OWNER_EMAIL_B64:-}" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]; then
    emit diagnostic_status invalid_owner_email_expectation_input
    exit 2
  fi
  if [[ -n "${CADDY_ROUTES_PATH_B64:-}" ]]; then
    if [[ ! "$CADDY_ROUTES_PATH_B64" =~ ^[A-Za-z0-9+/]+={0,2}$ ]]; then
      emit diagnostic_status invalid_route_path_input
      exit 2
    fi
    CADDY_ROUTES_PATH="$(printf '%s' "$CADDY_ROUTES_PATH_B64" | base64 --decode 2>/dev/null)" || {
      emit diagnostic_status invalid_route_path_input
      exit 2
    }
    if [[ "$CADDY_ROUTES_PATH" != /* || "$CADDY_ROUTES_PATH" == *$'\n'* || "$CADDY_ROUTES_PATH" == *$'\r'* ]]; then
      emit diagnostic_status invalid_route_path_input
      exit 2
    fi
    for helper_variable in BODYCAST_ROUTE_PATH_HELPER_B64 BODYCAST_ROUTE_PRIMITIVES_B64 BODYCAST_CADDY_UPSTREAM_HELPER_B64; do
      helper_payload="${!helper_variable:-}"
      if [[ ! "$helper_payload" =~ ^[A-Za-z0-9+/]+={0,2}$ || ${#helper_payload} -gt 131072 ]]; then
        emit diagnostic_status invalid_route_helper_payload
        exit 2
      fi
    done
  else
    CADDY_ROUTES_PATH=""
  fi
fi

DEPLOY_EXISTS=0
DEPLOY_IS_DIR=0
DEPLOY_IS_SYMLINK=0
DEPLOY_HAS_TRAILING_SLASH=0
DEPLOY_NORMALIZED=""
if [[ -e "$DEPLOY_PATH" || -L "$DEPLOY_PATH" ]]; then DEPLOY_EXISTS=1; fi
if [[ -d "$DEPLOY_PATH" ]]; then DEPLOY_IS_DIR=1; fi
if [[ -L "$DEPLOY_PATH" ]]; then DEPLOY_IS_SYMLINK=1; fi
if [[ "$DEPLOY_PATH" == */ ]]; then DEPLOY_HAS_TRAILING_SLASH=1; fi
DEPLOY_NORMALIZED="$(realpath -m -- "$DEPLOY_PATH" 2>/dev/null || true)"
DEPLOY_NORMALIZED_DIFFERS=0
if [[ -n "$DEPLOY_NORMALIZED" && "$DEPLOY_NORMALIZED" != "$DEPLOY_PATH" ]]; then DEPLOY_NORMALIZED_DIFFERS=1; fi

DEPLOY_HAS_SYMLINK_COMPONENT=0
path_parts=()
IFS='/' read -r -a path_parts <<< "$DEPLOY_PATH"
path_prefix=''
path_component=''
for path_component in "${path_parts[@]}"; do
  [[ -n "$path_component" ]] || continue
  if [[ "$path_component" == . || "$path_component" == .. ]]; then continue; fi
  if [[ "$path_prefix" == '' ]]; then path_prefix="/$path_component"; else path_prefix="$path_prefix/$path_component"; fi
  if [[ -L "$path_prefix" ]]; then DEPLOY_HAS_SYMLINK_COMPONENT=1; fi
done

GIT_ROOT="$(git_ro -C "$DEPLOY_PATH" rev-parse --show-toplevel 2>/dev/null || true)"
if [[ -z "$GIT_ROOT" ]]; then
  emit diagnostic_status no_git_worktree_at_configured_path
  emit deploy_path_exists "$(bool "$DEPLOY_EXISTS")"
  emit deploy_path_is_directory "$(bool "$DEPLOY_IS_DIR")"
  emit deploy_path_is_symlink "$(bool "$DEPLOY_IS_SYMLINK")"
  emit deploy_path_has_symlink_component "$(bool "$DEPLOY_HAS_SYMLINK_COMPONENT")"
  emit deploy_path_has_trailing_slash "$(bool "$DEPLOY_HAS_TRAILING_SLASH")"
  emit deploy_path_normalization_changes_value "$(bool "$DEPLOY_NORMALIZED_DIFFERS")"
  emit effective_uid "$(id -u 2>/dev/null || printf unavailable)"
  read -r DEPLOY_UID DEPLOY_GID DEPLOY_MODE <<< "$(stat_fields "$DEPLOY_PATH")"
  emit deploy_path_uid "$DEPLOY_UID"
  emit deploy_path_gid "$DEPLOY_GID"
  emit deploy_path_mode "$DEPLOY_MODE"
  emit deploy_path_readable "$(bool "$([[ -r "$DEPLOY_PATH" ]] && echo 1 || echo 0)")"
  emit deploy_path_writable "$(bool "$([[ -w "$DEPLOY_PATH" ]] && echo 1 || echo 0)")"
  exit 0
fi

GIT_ROOT_CANONICAL="$(realpath -e -- "$GIT_ROOT" 2>/dev/null || true)"
DEPLOY_CANONICAL="$(realpath -e -- "$DEPLOY_PATH" 2>/dev/null || true)"
LITERAL_MATCH=0
CANONICAL_MATCH=0
if [[ "$DEPLOY_PATH" == "$GIT_ROOT" ]]; then LITERAL_MATCH=1; fi
if [[ -n "$DEPLOY_CANONICAL" && -n "$GIT_ROOT_CANONICAL" && "$DEPLOY_CANONICAL" == "$GIT_ROOT_CANONICAL" ]]; then
  CANONICAL_MATCH=1
fi

HEAD_SHA="$(git_ro -C "$GIT_ROOT" rev-parse --verify HEAD 2>/dev/null || printf unavailable)"
BRANCH="$(git_ro -C "$GIT_ROOT" symbolic-ref -q --short HEAD 2>/dev/null || printf DETACHED)"
ORIGIN_MAIN_SHA="$(git_ro -C "$GIT_ROOT" rev-parse --verify refs/remotes/origin/main 2>/dev/null || printf unavailable)"
STATUS_RC=0
STATUS_OUTPUT="$(git_ro -C "$GIT_ROOT" status --porcelain=v1 --untracked-files=all 2>/dev/null)" || STATUS_RC=$?
STATUS_DIRTY=0
if [[ -n "$STATUS_OUTPUT" ]]; then STATUS_DIRTY=1; fi

UNSTAGED_TRACKED_COUNT="$(git_ro -C "$GIT_ROOT" diff --name-only --no-renames -z 2>/dev/null | count_nul_records)"
STAGED_TRACKED_COUNT="$(git_ro -C "$GIT_ROOT" diff --cached --name-only --no-renames -z 2>/dev/null | count_nul_records)"
UNTRACKED_COUNT="$(git_ro -C "$GIT_ROOT" ls-files --others --exclude-standard -z 2>/dev/null | count_nul_records)"
UNMERGED_RECORD_COUNT="$(git_ro -C "$GIT_ROOT" ls-files -u -z 2>/dev/null | count_nul_records)"

GIT_DIR="$(git_ro -C "$GIT_ROOT" rev-parse --absolute-git-dir 2>/dev/null || true)"
COMMON_DIR="$(git_ro -C "$GIT_ROOT" rev-parse --git-common-dir 2>/dev/null || true)"
if [[ -n "$COMMON_DIR" && "$COMMON_DIR" != /* ]]; then COMMON_DIR="$GIT_ROOT/$COMMON_DIR"; fi
COMMON_DIR="$(realpath -e -- "$COMMON_DIR" 2>/dev/null || true)"
INDEX_PATH="$(git_ro -C "$GIT_ROOT" rev-parse --git-path index 2>/dev/null || true)"
if [[ -n "$INDEX_PATH" && "$INDEX_PATH" != /* ]]; then INDEX_PATH="$GIT_ROOT/$INDEX_PATH"; fi

WORKTREE_COUNT="$(git_ro -C "$GIT_ROOT" worktree list --porcelain 2>/dev/null | awk '$1 == "worktree" { count++ } END { print count + 0 }')"
IS_LINKED_WORKTREE=0
if [[ -n "$GIT_DIR" && -n "$COMMON_DIR" ]]; then
  GIT_DIR_CANONICAL="$(realpath -e -- "$GIT_DIR" 2>/dev/null || true)"
  if [[ -n "$GIT_DIR_CANONICAL" && "$GIT_DIR_CANONICAL" != "$COMMON_DIR" ]]; then IS_LINKED_WORKTREE=1; fi
fi

EUID_VALUE="$(id -u 2>/dev/null || printf unavailable)"
read -r DEPLOY_UID DEPLOY_GID DEPLOY_MODE <<< "$(stat_fields "$DEPLOY_PATH")"
read -r ROOT_UID ROOT_GID ROOT_MODE <<< "$(stat_fields "$GIT_ROOT")"
read -r GIT_DIR_UID GIT_DIR_GID GIT_DIR_MODE <<< "$(stat_fields "$GIT_DIR")"
read -r COMMON_UID COMMON_GID COMMON_MODE <<< "$(stat_fields "$COMMON_DIR")"
read -r INDEX_UID INDEX_GID INDEX_MODE <<< "$(stat_fields "$INDEX_PATH")"
CHECKOUT_CLEAN=0
if [[ "$STATUS_RC" == 0 && "$STATUS_DIRTY" == 0 ]]; then CHECKOUT_CLEAN=1; fi

if [[ "$DIAGNOSTIC_SCOPE" == checkout ]]; then
  release_marker_summary=''
  if [[ "${BODYCAST_MARKER_HELPER_ARCHIVE_B64:-}" =~ ^[A-Za-z0-9+/]+={0,2}$ \
    && ${#BODYCAST_MARKER_HELPER_ARCHIVE_B64} -le 4000000 \
    && "$DEPLOY_PATH" == "$DEPLOY_CANONICAL" \
    && "$GIT_ROOT_CANONICAL" == "$DEPLOY_CANONICAL" \
    && "$DEPLOY_HAS_SYMLINK_COMPONENT" == 0 \
    && "$HEAD_SHA" =~ ^[a-f0-9]{40}$ \
    && "$ORIGIN_MAIN_SHA" == "$HEAD_SHA" \
    && "$CHECKOUT_CLEAN" == 1 ]]; then
    MARKER_DIAGNOSTIC_TEMP_DIR="$(mktemp -d /tmp/bodycast-release-marker.XXXXXXXX 2>/dev/null)" || MARKER_DIAGNOSTIC_TEMP_DIR=''
    if [[ -n "$MARKER_DIAGNOSTIC_TEMP_DIR" && "$MARKER_DIAGNOSTIC_TEMP_DIR" == /tmp/bodycast-release-marker.* \
      && -d "$MARKER_DIAGNOSTIC_TEMP_DIR" && ! -L "$MARKER_DIAGNOSTIC_TEMP_DIR" ]]; then
      marker_archive="$MARKER_DIAGNOSTIC_TEMP_DIR/helpers.tar.gz"
      marker_entries="$MARKER_DIAGNOSTIC_TEMP_DIR/entries.txt"
      printf '%s' "$BODYCAST_MARKER_HELPER_ARCHIVE_B64" | base64 --decode > "$marker_archive" 2>/dev/null || :
      chmod 600 "$marker_archive" 2>/dev/null || :
      if [[ -s "$marker_archive" ]] \
        && tar -tzf "$marker_archive" > "$marker_entries" 2>/dev/null \
        && tar -tvzf "$marker_archive" 2>/dev/null | awk 'substr($0, 1, 1) != "-" && substr($0, 1, 1) != "d" { exit 1 }'; then
        archive_valid=1
        while IFS= read -r entry; do
          case "$entry" in
            scripts/|scripts/github-owner-identity.mjs|scripts/postgres-database-identity.mjs|scripts/production-app-capabilities.mjs|scripts/production-app-runtime-digest.mjs|scripts/production-db-preflight.mjs|scripts/production-empty-install-ledger.mjs|scripts/production-migration-authorization.mjs|scripts/production-migration-integrity.mjs|scripts/production-migration-manifests.mjs|scripts/production-migration-preflight.mjs|scripts/production-previous-app-provenance.mjs|scripts/production-release-marker-diagnostic.mjs|scripts/production-schema-deploy-handoff.mjs|scripts/production-writer-drain.mjs) ;;
            *) archive_valid=0; break ;;
          esac
        done < "$marker_entries"
        if [[ "$archive_valid" == 1 ]]; then
          tar -xzf "$marker_archive" --no-same-owner --no-same-permissions -C "$MARKER_DIAGNOSTIC_TEMP_DIR" 2>/dev/null || archive_valid=0
        fi
      else
        archive_valid=0
      fi
      for marker_helper in github-owner-identity.mjs postgres-database-identity.mjs production-app-capabilities.mjs production-app-runtime-digest.mjs production-db-preflight.mjs production-empty-install-ledger.mjs production-migration-authorization.mjs production-migration-integrity.mjs production-migration-manifests.mjs production-migration-preflight.mjs production-previous-app-provenance.mjs production-release-marker-diagnostic.mjs production-schema-deploy-handoff.mjs production-writer-drain.mjs; do
        if [[ ! -f "$MARKER_DIAGNOSTIC_TEMP_DIR/scripts/$marker_helper" || -L "$MARKER_DIAGNOSTIC_TEMP_DIR/scripts/$marker_helper" ]]; then archive_valid=0; fi
      done
      if [[ "${archive_valid:-0}" == 1 ]]; then
        chmod -R a-w "$MARKER_DIAGNOSTIC_TEMP_DIR/scripts" 2>/dev/null || :
        if release_marker_summary="$(BODYCAST_DIAGNOSTIC_REPO_ROOT="$GIT_ROOT" node "$MARKER_DIAGNOSTIC_TEMP_DIR/scripts/production-release-marker-diagnostic.mjs" 2>/dev/null)"; then
          while IFS= read -r line; do
            if [[ "$line" =~ ^[a-z][a-z0-9_]*=[A-Za-z0-9._-]+$ ]]; then printf '%s\n' "$line"; fi
          done <<< "$release_marker_summary"
        else
          emit release_marker_diagnostic_status unavailable
        fi
      else
        emit release_marker_diagnostic_status unavailable
      fi
    else
      emit release_marker_diagnostic_status unavailable
    fi
  else
    emit release_marker_diagnostic_status checkout_not_verified
  fi
fi

emit diagnostic_status complete
emit deploy_path_exists "$(bool "$DEPLOY_EXISTS")"
emit deploy_path_is_directory "$(bool "$DEPLOY_IS_DIR")"
emit deploy_path_is_symlink "$(bool "$DEPLOY_IS_SYMLINK")"
emit deploy_path_has_symlink_component "$(bool "$DEPLOY_HAS_SYMLINK_COMPONENT")"
emit deploy_path_has_trailing_slash "$(bool "$DEPLOY_HAS_TRAILING_SLASH")"
emit deploy_path_normalization_changes_value "$(bool "$DEPLOY_NORMALIZED_DIFFERS")"
emit deploy_path_literal_matches_git_root "$(bool "$LITERAL_MATCH")"
emit deploy_path_canonical_matches_git_root "$(bool "$CANONICAL_MATCH")"
emit head_sha "$HEAD_SHA"
emit branch "$BRANCH"
emit origin_main_sha "$ORIGIN_MAIN_SHA"
emit worktree_count "$WORKTREE_COUNT"
emit is_linked_worktree "$(bool "$IS_LINKED_WORKTREE")"
emit status_exit_code "$STATUS_RC"
emit git_status_dirty "$(bool "$STATUS_DIRTY")"
emit checkout_clean_as_existing_guard "$(bool "$CHECKOUT_CLEAN")"
emit tracked_unstaged_path_count "$UNSTAGED_TRACKED_COUNT"
emit tracked_staged_path_count "$STAGED_TRACKED_COUNT"
emit untracked_path_count "$UNTRACKED_COUNT"
emit unmerged_index_record_count "$UNMERGED_RECORD_COUNT"
emit tracked_unstaged_path_sample "$(git_ro -C "$GIT_ROOT" diff --name-only --no-renames -z 2>/dev/null | safe_path_sample)"
emit tracked_staged_path_sample "$(git_ro -C "$GIT_ROOT" diff --cached --name-only --no-renames -z 2>/dev/null | safe_path_sample)"
emit untracked_path_sample "$(git_ro -C "$GIT_ROOT" ls-files --others --exclude-standard -z 2>/dev/null | safe_path_sample)"
emit effective_uid "$EUID_VALUE"
emit deploy_path_uid "$DEPLOY_UID"
emit deploy_path_gid "$DEPLOY_GID"
emit deploy_path_mode "$DEPLOY_MODE"
emit deploy_path_readable "$(bool "$([[ -r "$DEPLOY_PATH" ]] && echo 1 || echo 0)")"
emit deploy_path_searchable "$(bool "$([[ -x "$DEPLOY_PATH" ]] && echo 1 || echo 0)")"
emit deploy_path_writable "$(bool "$([[ -w "$DEPLOY_PATH" ]] && echo 1 || echo 0)")"
emit git_root_uid "$ROOT_UID"
emit git_root_gid "$ROOT_GID"
emit git_root_mode "$ROOT_MODE"
emit git_dir_uid "$GIT_DIR_UID"
emit git_dir_gid "$GIT_DIR_GID"
emit git_dir_mode "$GIT_DIR_MODE"
emit git_dir_writable "$(bool "$([[ -w "$GIT_DIR" ]] && echo 1 || echo 0)")"
emit git_common_dir_uid "$COMMON_UID"
emit git_common_dir_gid "$COMMON_GID"
emit git_common_dir_mode "$COMMON_MODE"
emit git_common_dir_writable "$(bool "$([[ -w "$COMMON_DIR" ]] && echo 1 || echo 0)")"
emit git_index_uid "$INDEX_UID"
emit git_index_gid "$INDEX_GID"
emit git_index_mode "$INDEX_MODE"
emit git_index_readable "$(bool "$([[ -r "$INDEX_PATH" ]] && echo 1 || echo 0)")"
emit git_index_writable "$(bool "$([[ -w "$INDEX_PATH" ]] && echo 1 || echo 0)")"
emit deploy_path_owner_matches_effective_user "$(bool "$([[ "$DEPLOY_UID" == "$EUID_VALUE" ]] && echo 1 || echo 0)")"
emit git_root_owner_matches_effective_user "$(bool "$([[ "$ROOT_UID" == "$EUID_VALUE" ]] && echo 1 || echo 0)")"
emit git_common_dir_owner_matches_effective_user "$(bool "$([[ "$COMMON_UID" == "$EUID_VALUE" ]] && echo 1 || echo 0)")"
emit git_index_owner_matches_effective_user "$(bool "$([[ "$INDEX_UID" == "$EUID_VALUE" ]] && echo 1 || echo 0)")"

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  emit docker_daemon_available yes
  docker_default_bridge_network_status=not_checked
  docker0_interface_status=not_checked
  if [[ "$DIAGNOSTIC_SCOPE" == checkout ]]; then
    docker_default_bridge_network_status=unavailable
    bridge_identity=""
    if bridge_identity="$(docker network inspect --format '{{.Name}}|{{.Driver}}|{{.Scope}}' bridge 2>/dev/null)"; then
      if [[ "$bridge_identity" == "bridge|bridge|local" ]]; then
        docker_default_bridge_network_status=available
      else
        docker_default_bridge_network_status=mismatch
      fi
    fi
    docker0_interface_status=unavailable
    if command -v ip >/dev/null 2>&1; then
      if ip link show dev docker0 >/dev/null 2>&1; then
        docker0_interface_status=present
      else
        docker0_interface_status=absent
      fi
    fi
  fi
  emit docker_default_bridge_network_status "$docker_default_bridge_network_status"
  emit docker0_interface_status "$docker0_interface_status"
  db_network_client_inventory=unavailable
  if [[ "$DIAGNOSTIC_SCOPE" == checkout || "$DIAGNOSTIC_SCOPE" == m1-active-energy ]]; then
    db_network_client_inventory=unknown
    if backend_names="$(docker network inspect --format '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' bodycast-backend-prod 2>/dev/null)"; then
      db_network_client_inventory=empty
      backend_members=()
      invalid_backend_inventory=false
      while IFS= read -r backend_name; do
        [[ -n "$backend_name" ]] || continue
        if [[ ! "$backend_name" =~ ^[A-Za-z0-9_.-]{1,128}$ || ${#backend_members[@]} -ge 8 ]]; then
          invalid_backend_inventory=true
          break
        fi
        backend_fields="$(docker inspect --format '{{.Name}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}|{{index .Config.Labels "org.bodycast.release-sha"}}' "$backend_name" 2>/dev/null)" || {
          invalid_backend_inventory=true
          break
        }
        IFS='|' read -r observed_name backend_state backend_health backend_restart backend_release_sha <<< "$backend_fields"
        [[ "$observed_name" == "/$backend_name" \
          && "$backend_state" =~ ^(running|created|restarting|paused|exited|dead|removing)$ \
          && "$backend_health" =~ ^(healthy|unhealthy|starting|none)$ \
          && "$backend_restart" =~ ^(no|always|unless-stopped|on-failure)$ \
          && ( "$backend_release_sha" =~ ^[a-f0-9]{40}$ || -z "$backend_release_sha" || "$backend_release_sha" == "<no value>" ) ]] || {
          invalid_backend_inventory=true
          break
        }
        [[ -n "$backend_release_sha" && "$backend_release_sha" != "<no value>" ]] || backend_release_sha=unknown
        backend_members+=("$backend_name:$backend_state:$backend_health:$backend_restart:$backend_release_sha")
      done <<< "$backend_names"
      if [[ "$invalid_backend_inventory" == true ]]; then
        db_network_client_inventory=unknown
      elif [[ ${#backend_members[@]} -gt 0 ]]; then
        db_network_client_inventory="$(IFS=,; printf '%s' "${backend_members[*]}")"
      fi
    fi
  fi
  emit database_network_client_inventory "$db_network_client_inventory"
  production_db_ready=false
  if [[ "$DIAGNOSTIC_SCOPE" == checkout ]]; then
  caddy_named_inventory="unknown"
  if caddy_names="$(docker ps -a --filter "name=caddy" --format '{{.Names}}' 2>/dev/null)"; then
    caddy_named_inventory="none"
    safe_caddy_names=()
    invalid_caddy_name=false
    while IFS= read -r caddy_name; do
      [[ -n "$caddy_name" ]] || continue
      if [[ ! "$caddy_name" =~ ^[A-Za-z0-9_.-]{1,128}$ || "${caddy_name,,}" != *caddy* ]]; then
        invalid_caddy_name=true
        continue
      fi
      safe_caddy_names+=("$caddy_name")
      (( ${#safe_caddy_names[@]} <= 10 )) || break
    done <<< "$caddy_names"
    if [[ "$invalid_caddy_name" == "true" || ${#safe_caddy_names[@]} -gt 10 ]]; then
      caddy_named_inventory="unknown"
    elif [[ ${#safe_caddy_names[@]} -gt 0 ]]; then
      caddy_named_inventory="$(IFS=,; printf '%s' "${safe_caddy_names[*]}")"
    fi
  fi
  emit caddy_named_container_inventory "$caddy_named_inventory"
  if [[ "$DIAGNOSTIC_SCOPE" == checkout ]]; then
    route_diagnostic_status=unavailable
    route_live_file_upstream=unknown
    route_loaded_upstream=unknown
    route_caddy_config_validation=unavailable
    route_unknown_marker_status=unknown
    route_stage_count=unknown
    route_stage_prod_count=unknown
    route_stage_candidate_count=unknown
    route_stage_unclassified_count=unknown
    if [[ -n "$CADDY_ROUTES_PATH" && -n "${BODYCAST_ROUTE_PATH_HELPER_B64:-}" \
      && -n "${BODYCAST_ROUTE_PRIMITIVES_B64:-}" && -n "${BODYCAST_CADDY_UPSTREAM_HELPER_B64:-}" ]]; then
      export APP_HOST CADDY_ROUTES_PATH
      source <(printf '%s' "$BODYCAST_ROUTE_PATH_HELPER_B64" | base64 --decode) 2>/dev/null || true
      source <(printf '%s' "$BODYCAST_ROUTE_PRIMITIVES_B64" | base64 --decode) 2>/dev/null || true
      if bodycast_canonicalize_routes_path >/dev/null 2>&1 && bodycast_assert_safe_routes_location >/dev/null 2>&1; then
        route_live_file_upstream=unavailable
        if route_live_file_upstream="$(bodycast_serving_upstream_from_route_file 2>/dev/null)"; then :; else route_live_file_upstream=unavailable; fi
        route_loaded_upstream=unavailable
        if route_admin_source="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/run/caddy-admin"}}{{.Source}}{{end}}{{end}}' gymbeam-caddy 2>/dev/null)" \
          && [[ "$route_admin_source" == /* && "$route_admin_source" != *$'\n'* && "$route_admin_source" != *$'\r'* ]]; then
          route_loaded_upstream="$(BODYCAST_CADDY_UPSTREAM_HELPER_B64="$BODYCAST_CADDY_UPSTREAM_HELPER_B64" \
            CADDY_ADMIN_SOCKET="${route_admin_source%/}/admin.sock" APP_HOST="$APP_HOST" \
            node --input-type=module -e '
              const source = Buffer.from(process.env.BODYCAST_CADDY_UPSTREAM_HELPER_B64, "base64").toString("utf8");
              const helper = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
              process.stdout.write(`${await helper.readLoadedBodyCastUpstream(process.env.CADDY_ADMIN_SOCKET, process.env.APP_HOST)}\n`);
            ' 2>/dev/null
          )" || route_loaded_upstream=unavailable
        fi
        caddy_container_state="$(docker inspect --format '{{.State.Status}}' gymbeam-caddy 2>/dev/null || true)"
        if [[ "$caddy_container_state" == running ]]; then
          if timeout 8s docker exec gymbeam-caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
            route_caddy_config_validation=valid
          else
            caddy_validation_status=$?
            if [[ "$caddy_validation_status" == 124 ]]; then
              route_caddy_config_validation=timeout
            else
              route_caddy_config_validation=failed
            fi
          fi
        else
          route_caddy_config_validation=unavailable
        fi
        route_marker="$(dirname "$CADDY_ROUTES_PATH")/.bodycast-route-unknown"
        if [[ -L "$route_marker" || ( -e "$route_marker" && ! -f "$route_marker" ) ]]; then
          route_unknown_marker_status=malformed
        elif [[ -f "$route_marker" ]]; then
          if cmp -s <(printf 'state=unknown\nreason=blue-green-route-rollback\n') "$route_marker"; then
            route_unknown_marker_status=valid
          else
            route_unknown_marker_status=malformed
          fi
        else
          route_unknown_marker_status=absent
        fi
        shopt -s nullglob
        route_stages=("$(dirname "$CADDY_ROUTES_PATH")"/.bodycast-route-stage.*)
        shopt -u nullglob
        route_stage_count=0
        route_stage_prod_count=0
        route_stage_candidate_count=0
        route_stage_unclassified_count=0
        for route_stage in "${route_stages[@]}"; do
          route_stage_count=$((route_stage_count + 1))
          if [[ ! -f "$route_stage" || -L "$route_stage" ]]; then
            route_stage_unclassified_count=$((route_stage_unclassified_count + 1))
          else
            staged_upstream=unclassified
            if staged_upstream="$(bodycast_serving_upstream_from_route_file "$route_stage" 2>/dev/null)"; then
              case "$staged_upstream" in
                bodycast-app-prod) route_stage_prod_count=$((route_stage_prod_count + 1)) ;;
                bodycast-app-candidate) route_stage_candidate_count=$((route_stage_candidate_count + 1)) ;;
                *) route_stage_unclassified_count=$((route_stage_unclassified_count + 1)) ;;
              esac
            else
              route_stage_unclassified_count=$((route_stage_unclassified_count + 1))
            fi
          fi
        done
        route_diagnostic_status=available
      fi
    fi
    emit route_diagnostic_status "$route_diagnostic_status"
    emit route_live_file_upstream "$route_live_file_upstream"
    emit route_loaded_upstream "$route_loaded_upstream"
    emit route_caddy_config_validation "$route_caddy_config_validation"
    emit route_unknown_marker_status "$route_unknown_marker_status"
    emit route_stage_count "$route_stage_count"
    emit route_stage_prod_count "$route_stage_prod_count"
    emit route_stage_candidate_count "$route_stage_candidate_count"
    emit route_stage_unclassified_count "$route_stage_unclassified_count"
  fi
  for container in bodycast-app-prod bodycast-db-prod gymbeam-caddy; do
    key="${container//-/_}"
    fields="$(docker inspect --format '{{.Id}}|{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}|{{index .Config.Labels "org.bodycast.release-sha"}}' "$container" 2>/dev/null)"
    inspect_status=$?
    if [[ "$inspect_status" -ne 0 || -z "$fields" ]]; then
      if container_names="$(docker ps -a --filter "name=^/${container}$" --format '{{.Names}}' 2>/dev/null)"; then
        if [[ -z "$container_names" ]]; then
          emit "${key}_found" no
        else
          emit "${key}_found" unknown
        fi
      else
        emit "${key}_found" unknown
      fi
      emit "${key}_state" unknown
      continue
    fi
    IFS='|' read -r container_id image_id container_state container_health restart_policy release_sha <<< "$fields"
    [[ "$container_id" =~ ^[a-f0-9]{64}$ ]] || container_id=unknown
    [[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]] || image_id=unknown
    case "$container_state" in running|created|restarting|paused|exited|dead|removing) ;; *) container_state=unknown ;; esac
    case "$container_health" in healthy|unhealthy|starting|none) ;; *) container_health=unknown ;; esac
    case "$restart_policy" in no|always|unless-stopped|on-failure) ;; *) restart_policy=unknown ;; esac
    [[ "$release_sha" =~ ^[0-9a-f]{40}$ ]] || release_sha=unknown
    emit "${key}_found" yes
    emit "${key}_container_id" "$container_id"
    emit "${key}_image_id" "$image_id"
    emit "${key}_state" "$container_state"
    emit "${key}_health" "$container_health"
    emit "${key}_restart_policy" "$restart_policy"
    emit "${key}_release_sha" "$release_sha"
    if [[ "$container" == "bodycast-db-prod" && "$container_state" == "running" && "$container_health" == "healthy" ]]; then
      production_db_ready=true
    fi
  done
  else
    db_state="unknown"
    db_health="unknown"
    db_inspect_status=0
    db_fields="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' bodycast-db-prod 2>/dev/null)" || db_inspect_status=$?
    if [[ "$db_inspect_status" -eq 0 && "$db_fields" =~ ^(running|created|restarting|paused|exited|dead|removing)\|(healthy|unhealthy|starting|none)$ ]]; then
      IFS='|' read -r db_state db_health <<< "$db_fields"
      emit bodycast_db_prod_found yes
      emit bodycast_db_prod_state "$db_state"
      emit bodycast_db_prod_health "$db_health"
      if [[ "$db_state" == running && "$db_health" == healthy ]]; then production_db_ready=true; fi
    else
      emit bodycast_db_prod_found unknown
      emit bodycast_db_prod_state "$db_state"
      emit bodycast_db_prod_health "$db_health"
    fi
    emit caddy_named_container_inventory not_checked
    app_fields=""
    app_inspect_status=0
    app_fields="$(docker inspect --format '{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}__BODYCAST_APP_END__' bodycast-app-prod 2>/dev/null)" || app_inspect_status=$?
    if [[ "$app_fields" == *__BODYCAST_APP_END__ ]]; then
      app_fields="${app_fields%__BODYCAST_APP_END__}"
    else
      app_inspect_status=1
    fi
    app_state=unknown
    app_health=unknown
    app_release_sha=unknown
    app_release_label_status=unavailable
    app_release_matches_main=unknown
    if [[ "$app_inspect_status" -eq 0 && "$app_fields" =~ ^(sha256:[a-f0-9]{64})\|(running|created|restarting|paused|exited|dead|removing)\|(healthy|unhealthy|starting|none)$ ]]; then
      app_image_id="${BASH_REMATCH[1]}"
      app_state="${BASH_REMATCH[2]}"
      app_health="${BASH_REMATCH[3]}"
      emit bodycast_app_prod_found yes
      app_image_release_status=0
      app_image_release_capture="$(docker image inspect --format '{{range $key, $value := .Config.Labels}}{{if eq $key "org.bodycast.release-sha"}}__BODYCAST_SHA_PRESENT__{{$value}}{{end}}{{end}}__BODYCAST_SHA_END__' "$app_image_id" 2>/dev/null)" || app_image_release_status=$?
      if [[ "$app_image_release_status" -eq 0 && "$app_image_release_capture" == *__BODYCAST_SHA_END__ ]]; then
        app_release_capture_value="${app_image_release_capture%__BODYCAST_SHA_END__}"
        if [[ -z "$app_release_capture_value" ]]; then
          app_release_sha=unknown
          app_release_label_status=not-present
        elif [[ "$app_release_capture_value" == __BODYCAST_SHA_PRESENT__* ]]; then
          app_release_sha="${app_release_capture_value#__BODYCAST_SHA_PRESENT__}"
          if [[ "$app_release_sha" =~ ^[0-9a-f]{40}$ ]]; then
            app_release_label_status=available
          else
            app_release_sha=unknown
            app_release_label_status=malformed
          fi
        else
          app_release_sha=unknown
          app_release_label_status=malformed
        fi
      else
        app_release_sha=unknown
        app_release_label_status=inspection-unavailable
      fi
      if [[ "$app_release_sha" =~ ^[0-9a-f]{40}$ && "${BODYCAST_DIAGNOSTIC_EXPECTED_MAIN_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
        if [[ "$app_release_sha" == "$BODYCAST_DIAGNOSTIC_EXPECTED_MAIN_SHA" ]]; then
          app_release_matches_main=yes
        else
          app_release_matches_main=no
        fi
      fi
    else
      app_state=unknown
      app_health=unknown
      app_release_sha=unknown
      emit bodycast_app_prod_found unknown
    fi
    emit bodycast_app_prod_state "$app_state"
    emit bodycast_app_prod_health "$app_health"
    emit bodycast_app_prod_release_sha "$app_release_sha"
    emit bodycast_app_prod_image_release_label_status "$app_release_label_status"
    emit bodycast_app_prod_release_matches_current_main "$app_release_matches_main"
  fi
  if [[ "$DIAGNOSTIC_SCOPE" == checkout ]]; then
    auth_runtime_candidate_compose_match=no
    if candidate_compose_matches_running_app; then auth_runtime_candidate_compose_match=yes; fi
    emit auth_runtime_candidate_compose_match "$auth_runtime_candidate_compose_match"
    if [[ "$auth_runtime_candidate_compose_match" == yes \
    && "$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' bodycast-app-prod 2>/dev/null)" == "running|healthy" ]]; then
      auth_runtime_output="$(read_only_auth_runtime_diagnostic)"
      auth_runtime_status=$?
      auth_runtime_valid=true
      auth_runtime_line_count=0
      while IFS= read -r auth_runtime_line; do
        if [[ ! "$auth_runtime_line" =~ ^auth_runtime_[a-z_]+=(yes|no|verified|not_checked|rejected|unavailable)$ ]]; then
          auth_runtime_valid=false
          break
        fi
        ((auth_runtime_line_count += 1))
      done <<< "$auth_runtime_output"
      if [[ "$auth_runtime_status" -eq 0 && "$auth_runtime_valid" == true && "$auth_runtime_line_count" -eq 15 ]]; then
        emit auth_runtime_diagnostic_status available
        printf '%s\n' "$auth_runtime_output"
      else
        emit auth_runtime_diagnostic_status unavailable
        emit auth_runtime_ready no
      fi
    else
      emit auth_runtime_diagnostic_status unavailable
      emit auth_runtime_ready no
    fi
    deploy_rollback_image="bodycast-app:deploy-rollback"
    if deploy_rollback_rows="$(docker image ls --no-trunc --format '{{.ID}}' "$deploy_rollback_image" 2>/dev/null)"; then
      if [[ -z "$deploy_rollback_rows" ]]; then
        emit deploy_rollback_pin_state absent
        emit deploy_rollback_pin_image_id unavailable
      elif [[ "$deploy_rollback_rows" =~ ^sha256:[a-f0-9]{64}$ ]]; then
        deploy_rollback_image_id="$(docker image inspect --format '{{.Id}}' "$deploy_rollback_image" 2>/dev/null)"
        if [[ "$deploy_rollback_image_id" == "$deploy_rollback_rows" ]]; then
          emit deploy_rollback_pin_state present
          emit deploy_rollback_pin_image_id "$deploy_rollback_image_id"
        else
          emit deploy_rollback_pin_state unknown
          emit deploy_rollback_pin_image_id unavailable
        fi
      else
        emit deploy_rollback_pin_state unknown
        emit deploy_rollback_pin_image_id unavailable
      fi
    else
      emit deploy_rollback_pin_state unknown
      emit deploy_rollback_pin_image_id unavailable
    fi
  else
    emit auth_runtime_candidate_compose_match not_checked
    emit auth_runtime_diagnostic_status not_checked
    emit auth_runtime_ready not_checked
    emit deploy_rollback_pin_state not_checked
    emit deploy_rollback_pin_image_id not_checked
  fi
  if [[ "$DIAGNOSTIC_SCOPE" == m1-active-energy ]]; then
    worker_fields=""
    worker_inspect_status=0
    worker_fields="$(docker inspect --format '{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{.HostConfig.RestartPolicy.Name}}' bodycast-app-worker-prod 2>/dev/null)" || worker_inspect_status=$?
    worker_image_id=unknown
    worker_image_status=unavailable
    worker_state=unknown
    worker_health=unknown
    worker_restart_policy=unknown
    worker_release_sha=unknown
    worker_image_release_label_status=unavailable
    worker_release_matches_main=unknown
    if [[ "$worker_inspect_status" -eq 0 && "$worker_fields" =~ ^(sha256:[a-f0-9]{64})\|(running|created|restarting|paused|exited|dead|removing)\|(healthy|unhealthy|starting|none)\|(no|always|unless-stopped|on-failure)$ ]]; then
      worker_image_id="${BASH_REMATCH[1]}"
      worker_image_status=available
      worker_state="${BASH_REMATCH[2]}"
      worker_health="${BASH_REMATCH[3]}"
      worker_restart_policy="${BASH_REMATCH[4]}"
      worker_found=yes
      worker_image_release_status=0
      worker_image_release_capture="$(docker image inspect --format '{{range $key, $value := .Config.Labels}}{{if eq $key "org.bodycast.release-sha"}}__BODYCAST_SHA_PRESENT__{{$value}}{{end}}{{end}}__BODYCAST_SHA_END__' "$worker_image_id" 2>/dev/null)" || worker_image_release_status=$?
      if [[ "$worker_image_release_status" -eq 0 && "$worker_image_release_capture" == *__BODYCAST_SHA_END__ ]]; then
        worker_release_capture_value="${worker_image_release_capture%__BODYCAST_SHA_END__}"
        if [[ -z "$worker_release_capture_value" ]]; then
          worker_image_release_label_status=not-present
        elif [[ "$worker_release_capture_value" == __BODYCAST_SHA_PRESENT__* ]]; then
          worker_release_sha="${worker_release_capture_value#__BODYCAST_SHA_PRESENT__}"
          if [[ "$worker_release_sha" =~ ^[0-9a-f]{40}$ ]]; then
            worker_image_release_label_status=available
          else
            worker_release_sha=unknown
            worker_image_release_label_status=malformed
          fi
        else
          worker_image_release_label_status=malformed
        fi
      fi
      if [[ "$worker_release_sha" =~ ^[0-9a-f]{40}$ && "${BODYCAST_DIAGNOSTIC_EXPECTED_MAIN_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
        if [[ "$worker_release_sha" == "$BODYCAST_DIAGNOSTIC_EXPECTED_MAIN_SHA" ]]; then
          worker_release_matches_main=yes
        else
          worker_release_matches_main=no
        fi
      fi
    else
      worker_found=unknown
      if [[ "$worker_inspect_status" -eq 0 && -z "$worker_fields" ]]; then
        worker_found=unknown
      elif worker_names="$(docker ps -a --filter 'name=^/bodycast-app-worker-prod$' --format '{{.Names}}' 2>/dev/null)"; then
        if [[ -z "$worker_names" ]]; then worker_found=no; fi
      fi
    fi
    emit bodycast_app_worker_prod_found "$worker_found"
    emit bodycast_app_worker_prod_image_status "$worker_image_status"
    emit bodycast_app_worker_prod_state "$worker_state"
    emit bodycast_app_worker_prod_health "$worker_health"
    emit bodycast_app_worker_prod_restart_policy "$worker_restart_policy"
    emit bodycast_app_worker_prod_release_sha "$worker_release_sha"
    emit bodycast_app_worker_prod_image_release_label_status "$worker_image_release_label_status"
    emit bodycast_app_worker_prod_release_matches_current_main "$worker_release_matches_main"
  fi
  if [[ "$production_db_ready" == true ]] && energy_inventory="$(read_only_energy_diagnostic_inventory)"; then
    energy_refresh_queue_summary="${energy_inventory##*$'\n'}"
    energy_inventory="${energy_inventory%$'\n'*}"
    energy_activity_summary="${energy_inventory##*$'\n'}"
    energy_inventory="${energy_inventory%$'\n'*}"
    energy_shadow_payload_b64="${energy_inventory##*$'\n'}"
    energy_inventory="${energy_inventory%%$'\n'*}"
    IFS='|' read -r energy_total energy_with_superseded energy_with_current energy_with_both_alias_kinds energy_stair_climbing energy_strength_training energy_workout_source energy_strength_session_source energy_workout_ids energy_target_utc_window_matches energy_target_utc_window_missing_timezone energy_target_completed_matches energy_target_live_matches energy_target_unmatched_candidates energy_target_local_minute_matches energy_target_effective_local_minute_matches energy_target_web_started_local_minute_matches energy_target_strength_session_matches energy_before_strength_local_date energy_on_or_after_strength_local_date energy_w56_visible energy_w56_aliases energy_w56_events energy_w56_kind_matches energy_w56_identity_matches energy_w56_current energy_w56_resolution_revision_matches energy_w56_selected_candidate_matches energy_w56_raw_energy_inputs energy_w56_available_candidates energy_w56_selected_source_code energy_w56_workout_classification_code energy_w56_selected_identity_code energy_target_matched_workouts energy_target_matched_workout_alias_events energy_target_current_valid_events energy_target_strength_identity_events energy_target_local_day_events energy_target_current_valid_local_day_events energy_incident_source_changes energy_incident_source_changes_touching_target_date energy_incident_target_date_changes_acknowledged energy_incident_target_date_changes_unacknowledged <<< "$energy_inventory"
    emit energy_diagnostic_inventory_status available
    emit energy_diagnostic_available_events_with_visible_workout_alias "$energy_total"
    emit energy_diagnostic_events_with_superseded_workout_alias "$energy_with_superseded"
    emit energy_diagnostic_events_with_current_workout_alias "$energy_with_current"
    emit energy_diagnostic_events_with_both_workout_alias_kinds "$energy_with_both_alias_kinds"
    emit energy_diagnostic_events_with_stair_climbing_workout_type "$energy_stair_climbing"
    emit energy_diagnostic_events_with_strength_training_workout_type "$energy_strength_training"
    emit energy_diagnostic_events_with_workout_alias_source_type "$energy_workout_source"
    emit energy_diagnostic_events_with_strength_session_alias_source_type "$energy_strength_session_source"
    emit energy_diagnostic_distinct_workout_ids_with_available_energy "$energy_workout_ids"
    emit energy_diagnostic_strength_session_utc_window_matches "$energy_target_utc_window_matches"
    emit energy_diagnostic_strength_session_utc_window_missing_timezone "$energy_target_utc_window_missing_timezone"
    emit energy_diagnostic_strength_session_completed_in_utc_window "$energy_target_completed_matches"
    emit energy_diagnostic_strength_session_live_in_utc_window "$energy_target_live_matches"
    emit energy_diagnostic_strength_session_unmatched_candidates_in_utc_window "$energy_target_unmatched_candidates"
    emit energy_diagnostic_strength_session_target_local_minute_matches "$energy_target_local_minute_matches"
    emit energy_diagnostic_strength_session_effective_at_target_local_minute_matches "$energy_target_effective_local_minute_matches"
    emit energy_diagnostic_strength_session_web_start_target_local_minute_matches "$energy_target_web_started_local_minute_matches"
    emit energy_diagnostic_target_strength_session_scope_matches "$energy_target_strength_session_matches"
    emit energy_diagnostic_canonical_events_before_target_strength_local_date "$energy_before_strength_local_date"
    emit energy_diagnostic_canonical_events_on_or_after_target_strength_local_date "$energy_on_or_after_strength_local_date"
    emit energy_diagnostic_workout_56_visible "$energy_w56_visible"
    emit energy_diagnostic_workout_56_aliases "$energy_w56_aliases"
    emit energy_diagnostic_workout_56_canonical_events "$energy_w56_events"
    emit energy_diagnostic_workout_56_event_kind_matches "$energy_w56_kind_matches"
    emit energy_diagnostic_workout_56_identity_matches "$energy_w56_identity_matches"
    emit energy_diagnostic_workout_56_current_resolution "$energy_w56_current"
    emit energy_diagnostic_workout_56_resolution_revision_matches "$energy_w56_resolution_revision_matches"
    emit energy_diagnostic_workout_56_selected_candidate_matches "$energy_w56_selected_candidate_matches"
    emit energy_diagnostic_workout_56_raw_energy_inputs "$energy_w56_raw_energy_inputs"
    emit energy_diagnostic_workout_56_available_candidates "$energy_w56_available_candidates"
    emit energy_diagnostic_workout_56_selected_source_code "$energy_w56_selected_source_code"
    emit energy_diagnostic_workout_56_workout_classification_code "$energy_w56_workout_classification_code"
    emit energy_diagnostic_workout_56_selected_identity_code "$energy_w56_selected_identity_code"
    emit energy_diagnostic_target_matched_workouts "$energy_target_matched_workouts"
    emit energy_diagnostic_target_matched_workout_alias_events "$energy_target_matched_workout_alias_events"
    emit energy_diagnostic_target_current_valid_events "$energy_target_current_valid_events"
    emit energy_diagnostic_target_strength_identity_events "$energy_target_strength_identity_events"
    emit energy_diagnostic_target_local_day_events "$energy_target_local_day_events"
    emit energy_diagnostic_target_current_valid_local_day_events "$energy_target_current_valid_local_day_events"
    emit energy_diagnostic_incident_training_source_changes "$energy_incident_source_changes"
    emit energy_diagnostic_incident_source_changes_touching_target_model_date "$energy_incident_source_changes_touching_target_date"
    emit energy_diagnostic_incident_target_date_changes_acknowledged_in_window "$energy_incident_target_date_changes_acknowledged"
    emit energy_diagnostic_incident_target_date_changes_unacknowledged_now "$energy_incident_target_date_changes_unacknowledged"
    emit energy_diagnostic_refresh_queue_summary "$energy_refresh_queue_summary"
    emit energy_diagnostic_workout_56_shadow_payload_b64 "$energy_shadow_payload_b64"
    emit energy_diagnostic_postgres_other_client_activity "$energy_activity_summary"
  else
    energy_inventory_status=unavailable
    if [[ "${energy_inventory:-}" =~ ^__diagnostic_query_error__\|sqlstate-([0-9A-Z]{5})\|object-([A-Za-z0-9_-]+)$ ]]; then
      energy_inventory_status="query-error-sqlstate-${BASH_REMATCH[1]}-object-${BASH_REMATCH[2]}"
    elif [[ "${energy_inventory:-}" =~ ^__diagnostic_query_error__\|sqlstate-([0-9A-Z]{5})$ ]]; then
      energy_inventory_status="query-error-sqlstate-${BASH_REMATCH[1]}"
    elif [[ "${energy_inventory:-}" == '__diagnostic_query_error__|connection-or-client' ]]; then
      energy_inventory_status=query-error-connection-or-client
    elif [[ "${energy_inventory:-}" == '__diagnostic_query_error__|invalid-result-shape' ]]; then
      energy_inventory_status=invalid-result-shape
  elif [[ "${energy_inventory:-}" == '__diagnostic_query_error__|invalid-queue-result-shape' ]]; then
    energy_inventory_status=invalid-queue-result-shape
    fi
    emit energy_diagnostic_inventory_status "$energy_inventory_status"
    emit energy_diagnostic_available_events_with_visible_workout_alias unavailable
    emit energy_diagnostic_events_with_superseded_workout_alias unavailable
    emit energy_diagnostic_events_with_current_workout_alias unavailable
    emit energy_diagnostic_events_with_both_workout_alias_kinds unavailable
    emit energy_diagnostic_events_with_stair_climbing_workout_type unavailable
    emit energy_diagnostic_events_with_strength_training_workout_type unavailable
    emit energy_diagnostic_events_with_workout_alias_source_type unavailable
    emit energy_diagnostic_events_with_strength_session_alias_source_type unavailable
    emit energy_diagnostic_distinct_workout_ids_with_available_energy unavailable
    emit energy_diagnostic_strength_session_utc_window_matches unavailable
    emit energy_diagnostic_strength_session_utc_window_missing_timezone unavailable
    emit energy_diagnostic_strength_session_completed_in_utc_window unavailable
    emit energy_diagnostic_strength_session_live_in_utc_window unavailable
    emit energy_diagnostic_strength_session_unmatched_candidates_in_utc_window unavailable
    emit energy_diagnostic_strength_session_target_local_minute_matches unavailable
    emit energy_diagnostic_strength_session_effective_at_target_local_minute_matches unavailable
    emit energy_diagnostic_strength_session_web_start_target_local_minute_matches unavailable
    emit energy_diagnostic_target_strength_session_scope_matches unavailable
    emit energy_diagnostic_canonical_events_before_target_strength_local_date unavailable
    emit energy_diagnostic_canonical_events_on_or_after_target_strength_local_date unavailable
    emit energy_diagnostic_workout_56_visible unavailable
    emit energy_diagnostic_workout_56_aliases unavailable
    emit energy_diagnostic_workout_56_canonical_events unavailable
    emit energy_diagnostic_workout_56_event_kind_matches unavailable
    emit energy_diagnostic_workout_56_identity_matches unavailable
    emit energy_diagnostic_workout_56_current_resolution unavailable
    emit energy_diagnostic_workout_56_resolution_revision_matches unavailable
    emit energy_diagnostic_workout_56_selected_candidate_matches unavailable
    emit energy_diagnostic_workout_56_raw_energy_inputs unavailable
    emit energy_diagnostic_workout_56_available_candidates unavailable
    emit energy_diagnostic_workout_56_selected_source_code unavailable
    emit energy_diagnostic_workout_56_workout_classification_code unavailable
    emit energy_diagnostic_workout_56_selected_identity_code unavailable
    emit energy_diagnostic_target_matched_workouts unavailable
    emit energy_diagnostic_target_matched_workout_alias_events unavailable
    emit energy_diagnostic_target_current_valid_events unavailable
    emit energy_diagnostic_target_strength_identity_events unavailable
    emit energy_diagnostic_target_local_day_events unavailable
    emit energy_diagnostic_target_current_valid_local_day_events unavailable
    emit energy_diagnostic_incident_training_source_changes unavailable
    emit energy_diagnostic_incident_source_changes_touching_target_model_date unavailable
    emit energy_diagnostic_incident_target_date_changes_acknowledged_in_window unavailable
    emit energy_diagnostic_incident_target_date_changes_unacknowledged_now unavailable
    emit energy_diagnostic_refresh_queue_summary unavailable
    emit energy_diagnostic_workout_56_shadow_payload_b64 unavailable
    emit energy_diagnostic_postgres_other_client_activity unavailable
  fi
else
  emit docker_daemon_available no
  emit docker_default_bridge_network_status unavailable
  emit docker0_interface_status unavailable
  emit bodycast_db_prod_found unknown
  emit bodycast_app_prod_found unavailable
  emit bodycast_app_prod_state unavailable
  emit bodycast_app_prod_health unavailable
  emit bodycast_app_prod_release_sha unavailable
  emit bodycast_app_prod_image_release_label_status unavailable
  emit bodycast_app_prod_release_matches_current_main unavailable
  emit bodycast_app_worker_prod_found unavailable
  emit bodycast_app_worker_prod_image_status unavailable
  emit bodycast_app_worker_prod_state unavailable
  emit bodycast_app_worker_prod_health unavailable
  emit bodycast_app_worker_prod_restart_policy unavailable
  emit bodycast_app_worker_prod_release_sha unavailable
  emit bodycast_app_worker_prod_image_release_label_status unavailable
  emit bodycast_app_worker_prod_release_matches_current_main unavailable
  emit gymbeam_caddy_found unknown
  emit caddy_named_container_inventory unknown
  emit database_network_client_inventory unavailable
  emit route_diagnostic_status unavailable
  emit route_live_file_upstream unavailable
  emit route_loaded_upstream unavailable
  emit route_caddy_config_validation unavailable
  emit route_unknown_marker_status unavailable
  emit route_stage_count unavailable
  emit route_stage_prod_count unavailable
  emit route_stage_candidate_count unavailable
  emit route_stage_unclassified_count unavailable
  emit deploy_rollback_pin_state unknown
  emit deploy_rollback_pin_image_id unavailable
  emit energy_diagnostic_inventory_status unavailable
  emit energy_diagnostic_available_events_with_visible_workout_alias unavailable
  emit energy_diagnostic_events_with_superseded_workout_alias unavailable
  emit energy_diagnostic_events_with_current_workout_alias unavailable
  emit energy_diagnostic_events_with_both_workout_alias_kinds unavailable
  emit energy_diagnostic_events_with_stair_climbing_workout_type unavailable
  emit energy_diagnostic_events_with_strength_training_workout_type unavailable
  emit energy_diagnostic_events_with_workout_alias_source_type unavailable
  emit energy_diagnostic_events_with_strength_session_alias_source_type unavailable
  emit energy_diagnostic_distinct_workout_ids_with_available_energy unavailable
  emit energy_diagnostic_strength_session_utc_window_matches unavailable
  emit energy_diagnostic_strength_session_utc_window_missing_timezone unavailable
  emit energy_diagnostic_strength_session_completed_in_utc_window unavailable
  emit energy_diagnostic_strength_session_live_in_utc_window unavailable
  emit energy_diagnostic_strength_session_unmatched_candidates_in_utc_window unavailable
  emit energy_diagnostic_strength_session_target_local_minute_matches unavailable
  emit energy_diagnostic_strength_session_effective_at_target_local_minute_matches unavailable
  emit energy_diagnostic_strength_session_web_start_target_local_minute_matches unavailable
  emit energy_diagnostic_target_strength_session_scope_matches unavailable
  emit energy_diagnostic_canonical_events_before_target_strength_local_date unavailable
  emit energy_diagnostic_canonical_events_on_or_after_target_strength_local_date unavailable
  emit energy_diagnostic_workout_56_visible unavailable
  emit energy_diagnostic_workout_56_aliases unavailable
  emit energy_diagnostic_workout_56_canonical_events unavailable
  emit energy_diagnostic_workout_56_event_kind_matches unavailable
  emit energy_diagnostic_workout_56_identity_matches unavailable
  emit energy_diagnostic_workout_56_current_resolution unavailable
  emit energy_diagnostic_workout_56_resolution_revision_matches unavailable
  emit energy_diagnostic_workout_56_selected_candidate_matches unavailable
  emit energy_diagnostic_workout_56_raw_energy_inputs unavailable
  emit energy_diagnostic_workout_56_available_candidates unavailable
  emit energy_diagnostic_workout_56_selected_source_code unavailable
  emit energy_diagnostic_workout_56_workout_classification_code unavailable
  emit energy_diagnostic_workout_56_selected_identity_code unavailable
  emit energy_diagnostic_target_matched_workouts unavailable
  emit energy_diagnostic_target_matched_workout_alias_events unavailable
  emit energy_diagnostic_target_current_valid_events unavailable
  emit energy_diagnostic_target_strength_identity_events unavailable
  emit energy_diagnostic_target_local_day_events unavailable
  emit energy_diagnostic_target_current_valid_local_day_events unavailable
  emit energy_diagnostic_incident_training_source_changes unavailable
  emit energy_diagnostic_incident_source_changes_touching_target_model_date unavailable
  emit energy_diagnostic_incident_target_date_changes_acknowledged_in_window unavailable
  emit energy_diagnostic_incident_target_date_changes_unacknowledged_now unavailable
  emit energy_diagnostic_refresh_queue_summary unavailable
  emit energy_diagnostic_workout_56_shadow_payload_b64 unavailable
fi

if [[ "$DIAGNOSTIC_SCOPE" == checkout ]] && command -v curl >/dev/null 2>&1; then
  curl --silent --show-error --max-time 10 --dump-header - "https://${APP_HOST}/" 2>/dev/null \
    | awk '
      BEGIN { in_headers = 1; status = "unavailable"; body_match = 0; maintenance_header = 0; no_store = 0 }
      /^HTTP\/[0-9.]+[[:space:]]+[0-9][0-9][0-9]/ { status = $2; in_headers = 1; next }
      in_headers && /^\r?$/ { in_headers = 0; next }
      in_headers && tolower($0) ~ /^x-bodycast-deploy-maintenance:/ { maintenance_header = 1; next }
      in_headers && tolower($0) ~ /^cache-control:/ && tolower($0) ~ /(^|[,:[:space:]])no-store([,;[:space:]]|$)/ { no_store = 1; next }
      !in_headers && $0 == "BodyCast is temporarily unavailable while the model is updated." { body_match = 1 }
      END {
        printf "public_https_status=%s\n", status
        printf "maintenance_header_present=%s\n", maintenance_header ? "yes" : "no"
        printf "maintenance_body_matches=%s\n", body_match ? "yes" : "no"
        printf "maintenance_cache_control_no_store=%s\n", no_store ? "yes" : "no"
      }
    '
  CURL_EXIT="${PIPESTATUS[0]}"
  emit public_https_probe_exit_code "$CURL_EXIT"

  API_HEALTH_OUTPUT="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 10 --output - --write-out $'\n%{http_code}' "https://${APP_HOST}/api/health" 2>/dev/null)"
  API_HEALTH_EXIT="$?"
  API_HEALTH_RESPONSE="${API_HEALTH_OUTPUT%$'\n'*}"
  API_HEALTH_STATUS="unavailable"
  API_HEALTH_BODY_MATCH="no"
  [[ "${API_HEALTH_OUTPUT##*$'\n'}" =~ ^[1-5][0-9][0-9]$ ]] && API_HEALTH_STATUS="${API_HEALTH_OUTPUT##*$'\n'}"
  if [[ "$API_HEALTH_RESPONSE" == *'"status":"ok"'* ]]; then API_HEALTH_BODY_MATCH="yes"; fi
  emit public_api_health_status "$API_HEALTH_STATUS"
  emit public_api_health_body_matches "$API_HEALTH_BODY_MATCH"
  emit public_api_health_probe_exit_code "$API_HEALTH_EXIT"

  UI_STATUS="unavailable"
  UI_HTML_MATCH="no"
  UI_ORIGIN_MATCH="no"
  UI_PROBE_EXIT=0
  UI_REDIRECT_BLOCKED=no
  UI_CURRENT_URL="https://${APP_HOST}/"
  for ((UI_HOP = 0; UI_HOP <= 5; UI_HOP += 1)); do
    UI_RAW_RESPONSE="$(curl --silent --show-error --max-redirs 0 --connect-timeout 5 --max-time 15 --dump-header - --output /dev/null --write-out $'\n__BODYCAST_UI_RESULT__%{http_code}|%{content_type}' "$UI_CURRENT_URL" 2>/dev/null)"
    UI_PROBE_EXIT="$?"
    if [[ "$UI_PROBE_EXIT" -ne 0 ]]; then break; fi
    UI_RESULT="${UI_RAW_RESPONSE##*$'\n__BODYCAST_UI_RESULT__'}"
    UI_HEADERS="${UI_RAW_RESPONSE%$'\n__BODYCAST_UI_RESULT__'*}"
    if [[ ! "$UI_RESULT" =~ ^([1-5][0-9][0-9])\|([^|]*)$ ]]; then
      UI_STATUS="unavailable"
      UI_PROBE_EXIT=1
      break
    fi
    UI_STATUS="${BASH_REMATCH[1]}"
    UI_CONTENT_TYPE="${BASH_REMATCH[2]}"
    if [[ "$UI_STATUS" == 200 ]]; then
      if [[ "${UI_CONTENT_TYPE,,}" == text/html* ]]; then UI_HTML_MATCH="yes"; fi
      UI_ORIGIN_MATCH=yes
      break
    fi
    case "$UI_STATUS" in
      301|302|303|307|308) ;;
      *)
        if [[ "${UI_CONTENT_TYPE,,}" == text/html* ]]; then UI_HTML_MATCH="yes"; fi
        break
        ;;
    esac
    UI_LOCATION_INFO="$(printf '%s\n' "$UI_HEADERS" | awk '
      tolower(substr($0, 1, 9)) == "location:" {
        value = substr($0, 10)
        sub(/^[[:space:]]+/, "", value)
        sub(/\r$/, "", value)
        count += 1
        location = value
      }
      END {
        if (count == 0) print "none"
        else if (count == 1 && location !~ /[|[:cntrl:][:space:]]/) print "one|" location
        else print "invalid"
      }
    ')"
    if [[ "$UI_LOCATION_INFO" != one\|* || "$UI_HOP" -eq 5 ]]; then
      UI_REDIRECT_BLOCKED=yes
      UI_PROBE_EXIT=47
      break
    fi
    UI_LOCATION="${UI_LOCATION_INFO#one|}"
    if [[ "$UI_LOCATION" == /* && "$UI_LOCATION" != //* && "$UI_LOCATION" != *\\* ]]; then
      UI_CURRENT_URL="https://${APP_HOST}${UI_LOCATION}"
    else
      UI_LOWER_LOCATION="${UI_LOCATION,,}"
      UI_ORIGIN_PREFIX="https://${APP_HOST,,}"
      if [[ "$UI_LOWER_LOCATION" == "$UI_ORIGIN_PREFIX" ]]; then
        UI_CURRENT_URL="$UI_LOCATION"
      elif [[ "$UI_LOWER_LOCATION" == "$UI_ORIGIN_PREFIX"/* || "$UI_LOWER_LOCATION" == "$UI_ORIGIN_PREFIX"\?* || "$UI_LOWER_LOCATION" == "$UI_ORIGIN_PREFIX"\#* ]]; then
        UI_CURRENT_URL="$UI_LOCATION"
      else
        UI_REDIRECT_BLOCKED=yes
        UI_PROBE_EXIT=47
        break
      fi
    fi
  done
  emit public_ui_status "$UI_STATUS"
  emit public_ui_html_response "$UI_HTML_MATCH"
  emit public_ui_origin_matches_app_host "$UI_ORIGIN_MATCH"
  emit public_ui_redirect_blocked "$UI_REDIRECT_BLOCKED"
  emit public_ui_probe_exit_code "$UI_PROBE_EXIT"
else
  if [[ "$DIAGNOSTIC_SCOPE" == m1-active-energy ]]; then
    emit public_https_probe_exit_code not_checked
    emit public_https_status not_checked
    emit maintenance_header_present not_checked
    emit maintenance_body_matches not_checked
    emit maintenance_cache_control_no_store not_checked
    emit public_api_health_status not_checked
    emit public_api_health_body_matches not_checked
    emit public_api_health_probe_exit_code not_checked
    emit public_ui_status not_checked
    emit public_ui_html_response not_checked
    emit public_ui_origin_matches_app_host not_checked
    emit public_ui_redirect_blocked not_checked
    emit public_ui_probe_exit_code not_checked
  else
    emit public_https_probe_exit_code unavailable
    emit public_https_status unavailable
    emit maintenance_header_present unavailable
    emit maintenance_body_matches unavailable
    emit maintenance_cache_control_no_store unavailable
    emit public_api_health_status unavailable
    emit public_api_health_body_matches unavailable
    emit public_api_health_probe_exit_code unavailable
    emit public_ui_status unavailable
    emit public_ui_html_response unavailable
    emit public_ui_origin_matches_app_host unavailable
    emit public_ui_redirect_blocked unavailable
    emit public_ui_probe_exit_code unavailable
  fi
fi

if [[ "$DIAGNOSTIC_SCOPE" == m1-active-energy ]]; then
  emit m1_production_app_log_summary_b64 "$(read_only_m1_production_container_log_summary bodycast-app-prod)"
  emit m1_production_worker_log_summary_b64 "$(read_only_m1_production_container_log_summary bodycast-app-worker-prod)"
  emit m1_production_candidate_log_summary_b64 "$(read_only_m1_production_container_log_summary bodycast-app-candidate)"
fi
