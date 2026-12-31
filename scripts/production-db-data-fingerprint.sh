#!/usr/bin/env bash
# Hash public table rows and sequence state without sending row contents to
# GitHub logs. V4's versioned input projection excludes reviewed derived and
# migration-bookkeeping tables. In production, psql output is streamed only
# through the VPS pipe into sha256sum; only the final digest leaves the host.
set -Eeuo pipefail

mode="${1:-}"
fingerprint_mode="full"
auth_components_out="${BODYCAST_AUTH_SOURCE_COMPONENTS_OUT:-}"
if [[ "$mode" == "--test-url" ]]; then
  [[ ( "$#" -eq 1 || ( "$#" -eq 2 && ( "$2" == "--v4-replay-inputs" || "$2" == "--v4-replay-stable-state" || "$2" == "--auth-multiuser-source-inputs" || "$2" == "--training-session-context-source-inputs" || "$2" == "--inbody-schema-expansion-data" ) ) ) && -n "${BODYCAST_TEST_DATABASE_URL:-}" ]] || {
    echo "An isolated test PostgreSQL URL is required." >&2; exit 2;
  }
  node --input-type=module - "$BODYCAST_TEST_DATABASE_URL" "${2:-}" <<'NODE'
const url = new URL(process.argv[2]);
const database = decodeURIComponent(url.pathname.slice(1));
const fingerprintMode = process.argv[3];
if (url.protocol !== "postgresql:" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  || !url.password || url.search || url.hash
  || !(database === "bodycast_restore" || database.endsWith("_test")
    || (database === "bodycast" && fingerprintMode === "--training-session-context-source-inputs")
    || /^bodycast_cutback_live_[a-f0-9]{10}$/.test(database))) {
  throw new Error("Data fingerprint accepts only a reviewed isolated loopback database and matching projection.");
}
NODE
  fingerprint_mode="full"
  if [[ "${2:-}" == "--v4-replay-inputs" || "${2:-}" == "--v4-replay-stable-state" ]]; then
    fingerprint_mode="${2#--}"
    node --input-type=module - "$BODYCAST_TEST_DATABASE_URL" <<'NODE'
const url = new URL(process.argv[2]);
if (decodeURIComponent(url.pathname.slice(1)) !== "bodycast_restore") {
  throw new Error("V4 replay fingerprints are restricted to the isolated bodycast_restore database.");
}
NODE
  elif [[ "${2:-}" == "--auth-multiuser-source-inputs" ]]; then
    fingerprint_mode="${2#--}"
    node --input-type=module - "$BODYCAST_TEST_DATABASE_URL" <<'NODE'
const url = new URL(process.argv[2]);
if (!["bodycast_restore", "bodycast_health_mutation_test", "bodycast_workout_mutation_test"].includes(decodeURIComponent(url.pathname.slice(1)))) {
  throw new Error("Auth source fingerprints accept only reviewed isolated rehearsal databases.");
}
NODE
  elif [[ "${2:-}" == "--training-session-context-source-inputs" ]]; then
    fingerprint_mode="${2#--}"
    node --input-type=module - "$BODYCAST_TEST_DATABASE_URL" <<'NODE'
const url = new URL(process.argv[2]);
if (!["bodycast_restore", "bodycast"].includes(decodeURIComponent(url.pathname.slice(1)))) {
  throw new Error("Training session-context fingerprints accept only the exact isolated BodyCast rehearsal databases.");
}
NODE
  elif [[ "${2:-}" == "--inbody-schema-expansion-data" ]]; then
    fingerprint_mode="${2#--}"
    node --input-type=module - "$BODYCAST_TEST_DATABASE_URL" <<'NODE'
const url = new URL(process.argv[2]);
if (decodeURIComponent(url.pathname.slice(1)) !== "bodycast_restore") {
  throw new Error("InBody migration data-integrity fingerprints are restricted to the isolated bodycast_restore database.");
}
NODE
  fi
  psql_args=("$BODYCAST_TEST_DATABASE_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1)
  run_psql() { psql "${psql_args[@]}" "$@"; }
elif [[ "$mode" == "--production-container" ]]; then
  [[ -z "$auth_components_out" ]] || { echo "Per-table source diagnostics are restricted to isolated PostgreSQL." >&2; exit 2; }
  [[ ( "$#" -eq 2 || ( "$#" -eq 3 && ( "$3" == "--v4-replay-inputs" || "$3" == "--v4-replay-stable-state" || "$3" == "--auth-multiuser-source-inputs" ) ) ) && "$2" == "bodycast-db-prod" ]] || {
    echo "Only the fixed production PostgreSQL container and reviewed V4 fingerprint projections are supported." >&2; exit 2;
  }
  db_container="$2"
  if [[ "${3:-}" == "--v4-replay-inputs" || "${3:-}" == "--v4-replay-stable-state" || "${3:-}" == "--auth-multiuser-source-inputs" ]]; then fingerprint_mode="${3#--}"; fi
  run_psql() {
    docker exec "$db_container" sh -c \
      'exec psql --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --username="$POSTGRES_USER" --dbname=bodycast "$@"' \
      _ "$@"
  }
else
  echo "Usage: production-db-data-fingerprint.sh --test-url [--v4-replay-inputs|--v4-replay-stable-state|--auth-multiuser-source-inputs|--training-session-context-source-inputs|--inbody-schema-expansion-data]|--production-container bodycast-db-prod [--v4-replay-inputs|--v4-replay-stable-state|--auth-multiuser-source-inputs]" >&2
  exit 2
fi

if [[ -n "$auth_components_out" ]]; then
  [[ "$mode" == "--test-url" && "$fingerprint_mode" == "auth-multiuser-source-inputs" && "$auth_components_out" == /* ]] || {
    echo "Auth source component diagnostics require an isolated auth-source fingerprint and an absolute output path." >&2; exit 2;
  }
  : > "$auth_components_out"
  chmod 600 "$auth_components_out"
fi

tables_output="$(run_psql --command "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY tablename;")"
if [[ "$fingerprint_mode" == "training-session-context-source-inputs" ]]; then
  tables="$(printf '%s\n' "$tables_output" | tr -d '\r' | grep -Fvx -e 'BodyCompositionReferenceMeasurement' -e 'PhysiologyV7Lifecycle' -e 'CalorieDiaryEntry' -e 'CalorieDiaryOperation' -e 'food_catalog_products' -e 'TrainingCalendarNote' -e 'OperationsSignal' -e 'TrainerInvite' -e 'TrainerLink' -e 'UserConsent' -e 'IntakeMark' || true)"
else
  tables="$tables_output"
fi
[[ -n "$tables" ]] || { echo "Public database table inventory is unavailable." >&2; exit 1; }
if [[ "$fingerprint_mode" == "v4-replay-inputs" ]]; then
  for derived in PhysiologyV7Lifecycle UnifiedExperimentalPhysiologyStateV2 ExperimentalTransientExerciseWaterShadow; do
    grep -Fqx "$derived" <<< "$tables" || {
      echo "V4 replay input fingerprint is missing a reviewed derived output table." >&2; exit 1;
    }
  done
elif [[ "$fingerprint_mode" == "v4-replay-stable-state" ]]; then
  for derived in PhysiologyV7Lifecycle UnifiedExperimentalPhysiologyStateV2; do
    grep -Fqx "$derived" <<< "$tables" || {
      echo "V4 replay stable-state fingerprint is missing a reviewed replay target table." >&2; exit 1;
    }
  done
elif [[ "$fingerprint_mode" == "auth-multiuser-source-inputs" ]]; then
  for source in ActivationRollbackEntry ActiveEnergyCandidate ActiveEnergyResolutionRevision DailyHealthData ExerciseLoadConfiguration HealthActivityInterval HealthMetricSample HealthSyncAudit HealthSyncSnapshot Profile ProgramExercise StepperReconciliationCandidate StrengthSessionExercise TrainingProgramVersion WorkInterval Workout; do
    grep -Fqx "$source" <<< "$tables" || {
      echo "Auth source-input fingerprint is missing a reviewed pre-existing table." >&2; exit 1;
    }
  done
  for owner_table in ActivationRollbackEntry ActiveEnergyCandidate ActiveEnergyResolutionRevision DailyHealthData ExerciseLoadConfiguration HealthActivityInterval HealthMetricSample HealthSyncSnapshot ProgramExercise StepperReconciliationCandidate StrengthSessionExercise TrainingProgramVersion WorkInterval Workout; do
    has_profile_id="$(run_psql --command "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${owner_table}' AND column_name='profileId')")"
    if [[ "$has_profile_id" == "t" ]]; then
      invalid_owner="$(run_psql --command "SELECT EXISTS (SELECT 1 FROM public.\"${owner_table}\" WHERE \"profileId\" IS DISTINCT FROM 1)")"
      [[ "$invalid_owner" == "f" ]] || {
        echo "Auth ownership backfill contains a non-Profile-1 value in a reviewed source table." >&2; exit 1;
      }
    elif [[ "$has_profile_id" != "f" ]]; then
      echo "Auth ownership column inventory is unavailable." >&2; exit 1;
    fi
  done
  for nullable_column in 'HealthSyncAudit.profileId' 'Profile.userId'; do
    table="${nullable_column%%.*}"
    column="${nullable_column#*.}"
    has_column="$(run_psql --command "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}' AND column_name='${column}')")"
    if [[ "$has_column" == "t" ]]; then
      unexpected_value="$(run_psql --command "SELECT EXISTS (SELECT 1 FROM public.\"${table}\" WHERE \"${column}\" IS NOT NULL)")"
      [[ "$unexpected_value" == "f" ]] || {
        echo "Auth migration unexpectedly assigned an audit/profile identity before explicit owner bootstrap." >&2; exit 1;
      }
    elif [[ "$has_column" != "f" ]]; then
      echo "Auth ownership column inventory is unavailable." >&2; exit 1;
    fi
  done
elif [[ "$fingerprint_mode" == "training-session-context-source-inputs" ]]; then
  for source in ProgramExercise StrengthDiarySession StrengthSessionExercise StrengthSet; do
    grep -Fqx "$source" <<< "$tables" || {
      echo "Training session-context fingerprint is missing a reviewed existing table: $source." >&2; exit 1;
    }
  done
  while IFS= read -r nullable_column; do
    table="${nullable_column%%.*}"
    column="${nullable_column#*.}"
    has_column="$(run_psql --command "SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}' AND column_name='${column}')")"
    if [[ "$has_column" == "t" ]]; then
      non_null="$(run_psql --command "SELECT EXISTS (SELECT 1 FROM public.\"${table}\" WHERE \"${column}\" IS NOT NULL)")"
      [[ "$non_null" == "f" ]] || {
        echo "Training session-context migration populated a newly nullable historical field: ${nullable_column}." >&2; exit 1;
      }
    elif [[ "$has_column" != "f" ]]; then
      echo "Training session-context column inventory is unavailable: ${nullable_column}." >&2; exit 1;
    fi
  done <<'COLUMNS'
ProgramExercise.plannedRepsMin
ProgramExercise.plannedRepsMax
ProgramExercise.plannedRir
StrengthSessionExercise.plannedRepsMin
StrengthSessionExercise.plannedRepsMax
StrengthSessionExercise.plannedRir
StrengthDiarySession.sessionIntent
StrengthDiarySession.trainingBlockLabel
StrengthDiarySession.trainingWeekNumber
StrengthDiarySession.sessionLoadAssessment
StrengthDiarySession.trainingLocalDate
StrengthSet.restBeforeSeconds
COLUMNS
fi
fingerprint_digest="$(
{
  if [[ "$fingerprint_mode" == "v4-replay-inputs" ]]; then
    printf 'bodycast-v4-replay-source-fingerprint-v3\n'
    printf 'excluded-derived-tables:ExperimentalTransientExerciseWaterShadow,PhysiologyV7Lifecycle,UnifiedExperimentalPhysiologyStateV2,UnifiedPublicationBlock,_prisma_migrations\n'
  elif [[ "$fingerprint_mode" == "v4-replay-stable-state" ]]; then
    printf 'bodycast-v4-replay-stable-state-fingerprint-v1\n'
    printf 'excluded-bookkeeping-columns:PhysiologyV7Lifecycle.createdAt,PhysiologyV7Lifecycle.updatedAt,UnifiedExperimentalPhysiologyStateV2.createdAt,UnifiedExperimentalPhysiologyStateV2.updatedAt\n'
    printf 'excluded-owned-sequences:UnifiedExperimentalPhysiologyStateV2\n'
  elif [[ "$fingerprint_mode" == "auth-multiuser-source-inputs" ]]; then
    printf 'bodycast-auth-multiuser-source-input-fingerprint-v2\n'
    printf 'excluded-derived-tables:PhysiologyV7Lifecycle\n'
    printf 'excluded-new-auth-tables:Account,AuthRateLimitBucket,ProfileApiKey,Session,User,Verification,_prisma_migrations\n'
    printf 'excluded-ownership-columns:ActivationRollbackEntry.profileId,ActiveEnergyCandidate.profileId,ActiveEnergyResolutionRevision.profileId,DailyHealthData.profileId,ExerciseLoadConfiguration.profileId,HealthActivityInterval.profileId,HealthMetricSample.profileId,HealthSyncAudit.profileId,HealthSyncSnapshot.profileId,Profile.userId,ProgramExercise.profileId,StepperReconciliationCandidate.profileId,StrengthSessionExercise.profileId,TrainingProgramVersion.profileId,WorkInterval.profileId,Workout.profileId\n'
    printf 'excluded-owned-sequences:profile_id_seq\n'
  elif [[ "$fingerprint_mode" == "training-session-context-source-inputs" ]]; then
    printf 'bodycast-training-session-context-source-fingerprint-v4\n'
    printf 'excluded-derived-or-unrelated-tables:BodyCompositionReferenceMeasurement,CalorieAgentKey,CalorieDiaryEntry,CalorieDiaryOperation,IntakeMark,OperationsSignal,PhysiologyV7Lifecycle,TrainerInvite,TrainerLink,TrainingCalendarNote,UserConsent,food_catalog_corrections,food_catalog_portions,food_catalog_products,food_catalog_word_vocabulary,food_word_translation,food_word_translation_ua_vocab\n'
    printf 'allowed-catalog-additions:Profile1 canonical knee-friendly exercise identities only\n'
    printf 'excluded-bookkeeping-table:_prisma_migrations\n'
    printf 'excluded-reviewed-nullable-columns:ProgramExercise.plannedRepsMin,ProgramExercise.plannedRepsMax,ProgramExercise.plannedRir,StrengthDiarySession.sessionIntent,StrengthDiarySession.trainingBlockLabel,StrengthDiarySession.trainingWeekNumber,StrengthDiarySession.sessionLoadAssessment,StrengthDiarySession.trainingLocalDate,StrengthSessionExercise.plannedRepsMin,StrengthSessionExercise.plannedRepsMax,StrengthSessionExercise.plannedRir,StrengthSet.restBeforeSeconds\n'
    printf 'excluded-operational-columns:Profile.calorieSourcePriority,Profile.fibreTracking,Profile.trainerMode,Profile.healthSyncPreferences,Profile.stepLengthCm,Profile.nutritionGoalMode,Profile.calorieGoalKcal,Profile.proteinGoalPercent,Profile.fatGoalPercent,Profile.carbsGoalPercent,Profile.proteinGoalG,Profile.fatGoalG,Profile.carbsGoalG,TrainingRefreshJob.manualRecalculationGeneration,Workout.manualDeviceWorn\n'
  elif [[ "$fingerprint_mode" == "inbody-schema-expansion-data" ]]; then
    printf 'bodycast-inbody-schema-expansion-data-v1\n'
    printf 'excluded-schema-bookkeeping-table:_prisma_migrations\n'
    printf 'excluded-additive-nullable-column:BodyCompositionReferenceMeasurement.reportData\n'
    printf 'excluded-additive-nullable-column:TrainingRefreshJob.dailyRecalculationLocalDate\n'
  else
    printf 'bodycast-logical-data-fingerprint-v1\n'
  fi
  while IFS= read -r table; do
    [[ "$table" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || {
      echo "Public database contains a table name outside the reviewed identifier contract." >&2; exit 1;
    }
    # Derived lifecycle state and migration bookkeeping are checked by separate release gates.
    if [[ ( "$fingerprint_mode" == "v4-replay-inputs" && ( "$table" == "PhysiologyV7Lifecycle" \
      || "$table" == "UnifiedExperimentalPhysiologyStateV2" || "$table" == "ExperimentalTransientExerciseWaterShadow" \
      || "$table" == "UnifiedPublicationBlock" || "$table" == "_prisma_migrations" ) ) \
      || ( "$fingerprint_mode" == "training-session-context-source-inputs" && ( "$table" == "_prisma_migrations" \
      || "$table" == "PhysiologyV7Lifecycle" || "$table" == "BodyCompositionReferenceMeasurement" || "$table" == "TrainingCalendarNote" \
      || "$table" == "OperationsSignal" || "$table" == "TrainerInvite" || "$table" == "TrainerLink" || "$table" == "UserConsent" || "$table" == "IntakeMark" \
      || "$table" == "CalorieAgentKey" || "$table" == "CalorieDiaryEntry" || "$table" == "CalorieDiaryOperation" \
      || "$table" == "food_catalog_corrections" || "$table" == "food_catalog_portions" || "$table" == "food_catalog_products" || "$table" == "food_catalog_word_vocabulary" \
      || "$table" == "food_word_translation" || "$table" == "food_word_translation_ua_vocab" ) ) \
      || ( "$fingerprint_mode" == "inbody-schema-expansion-data" && "$table" == "_prisma_migrations" ) \
      || ( "$fingerprint_mode" == "auth-multiuser-source-inputs" && ( "$table" == "User" || "$table" == "Session" \
      || "$table" == "Account" || "$table" == "Verification" || "$table" == "ProfileApiKey" \
      || "$table" == "AuthRateLimitBucket" || "$table" == "PhysiologyV7Lifecycle" \
      || "$table" == "_prisma_migrations" ) ) ]]; then
      continue
    fi
    printf 'table:%s\n' "$table"
    if [[ "$fingerprint_mode" == "auth-multiuser-source-inputs" ]]; then
      case "$table" in
        ActivationRollbackEntry|ActiveEnergyCandidate|ActiveEnergyResolutionRevision|DailyHealthData|ExerciseLoadConfiguration|HealthActivityInterval|HealthMetricSample|HealthSyncAudit|HealthSyncSnapshot|ProgramExercise|StepperReconciliationCandidate|StrengthSessionExercise|TrainingProgramVersion|WorkInterval|Workout)
          run_psql --command "COPY (SELECT (to_jsonb(row_value) - 'profileId')::text FROM public.\"${table}\" AS row_value ORDER BY (to_jsonb(row_value) - 'profileId')::text) TO STDOUT;"
          ;;
        Profile)
          run_psql --command "COPY (SELECT (to_jsonb(row_value) - 'userId')::text FROM public.\"${table}\" AS row_value ORDER BY (to_jsonb(row_value) - 'userId')::text) TO STDOUT;"
          ;;
        *)
          run_psql --command "COPY (SELECT to_jsonb(row_value)::text FROM public.\"${table}\" AS row_value ORDER BY to_jsonb(row_value)::text) TO STDOUT;"
          ;;
      esac
    elif [[ "$fingerprint_mode" == "training-session-context-source-inputs" ]]; then
      case "$table" in
        ExerciseCatalog)
          projection="to_jsonb(row_value)"
          run_psql --command "COPY (SELECT ${projection}::text FROM public.\"${table}\" AS row_value WHERE NOT (row_value.\"profileId\" = 1 AND (COALESCE((row_value.\"stableKey\", row_value.\"name\") IN (('chair_sit_to_stand', 'Вставання зі стільця'), ('standing_hip_abduction_short_loop_band', 'Відведення стегна стоячи з короткою еластичною петлею'), ('side_lying_hip_abduction_short_loop_band', 'Відведення стегна лежачи на боці з короткою еластичною петлею'), ('supported_shallow_reverse_lunge', 'Неглибокий зворотний випад з опорою'), ('seated_knee_extension_self_resisted_loop_band', 'Розгинання коліна сидячи з опором короткої петлі іншою ногою'), ('supported_standing_calf_raise', 'Підйом на носки стоячи з опорою')), FALSE) OR (row_value.\"stableKey\" IS NULL AND row_value.\"name\" IN ('Вставання зі стільця', 'Відведення стегна стоячи з короткою еластичною петлею', 'Відведення стегна лежачи на боці з короткою еластичною петлею', 'Неглибокий зворотний випад з опорою', 'Розгинання коліна сидячи з опором короткої петлі іншою ногою', 'Підйом на носки стоячи з опорою')))) ORDER BY ${projection}::text) TO STDOUT;"
          continue
          ;;
        ProgramExercise|StrengthSessionExercise) projection="(to_jsonb(row_value) - 'plannedRepsMin' - 'plannedRepsMax' - 'plannedRir')" ;;
        StrengthDiarySession) projection="(to_jsonb(row_value) - 'sessionIntent' - 'trainingBlockLabel' - 'trainingWeekNumber' - 'sessionLoadAssessment' - 'trainingLocalDate')" ;;
        StrengthSet) projection="(to_jsonb(row_value) - 'restBeforeSeconds')" ;;
        Profile) projection="(to_jsonb(row_value) - 'healthSyncPreferences' - 'stepLengthCm' - 'calorieSourcePriority' - 'fibreTracking' - 'trainerMode' - 'nutritionGoalMode' - 'calorieGoalKcal' - 'proteinGoalPercent' - 'fatGoalPercent' - 'carbsGoalPercent' - 'proteinGoalG' - 'fatGoalG' - 'carbsGoalG')" ;;
        Workout) projection="(to_jsonb(row_value) - 'manualDeviceWorn')" ;;
        TrainingRefreshJob) projection="(to_jsonb(row_value) - 'manualRecalculationGeneration')" ;;
        *) projection="to_jsonb(row_value)" ;;
      esac
      run_psql --command "COPY (SELECT ${projection}::text FROM public.\"${table}\" AS row_value ORDER BY ${projection}::text) TO STDOUT;"
    elif [[ "$fingerprint_mode" == "inbody-schema-expansion-data" && "$table" == "BodyCompositionReferenceMeasurement" ]]; then
      projection="(to_jsonb(row_value) - 'reportData')"
      run_psql --command "COPY (SELECT ${projection}::text FROM public.\"${table}\" AS row_value ORDER BY ${projection}::text) TO STDOUT;"
    elif [[ "$fingerprint_mode" == "inbody-schema-expansion-data" && "$table" == "TrainingRefreshJob" ]]; then
      # 20261209130000 adds this nullable column with no backfill; existing rows keep their values.
      projection="(to_jsonb(row_value) - 'dailyRecalculationLocalDate')"
      run_psql --command "COPY (SELECT ${projection}::text FROM public.\"${table}\" AS row_value ORDER BY ${projection}::text) TO STDOUT;"
    elif [[ "$fingerprint_mode" == "v4-replay-stable-state" \
      && ( "$table" == "PhysiologyV7Lifecycle" || "$table" == "UnifiedExperimentalPhysiologyStateV2" ) ]]; then
      run_psql --command "COPY (SELECT (to_jsonb(row_value) - 'createdAt' - 'updatedAt')::text FROM public.\"${table}\" AS row_value ORDER BY (to_jsonb(row_value) - 'createdAt' - 'updatedAt')::text) TO STDOUT;"
    else
      run_psql --command "COPY (SELECT row_to_json(row_value)::text FROM public.\"${table}\" AS row_value ORDER BY row_to_json(row_value)::text) TO STDOUT;"
    fi
    printf '\n'
  done <<< "$tables"
  printf 'sequence-state\n'
  if [[ "$fingerprint_mode" == "auth-multiuser-source-inputs" ]]; then
    run_psql --command "COPY (SELECT schemaname || '.' || sequencename || ':' || COALESCE(last_value::text, 'null')
      FROM pg_catalog.pg_sequences WHERE schemaname='public' AND sequencename <> 'profile_id_seq'
      ORDER BY sequencename) TO STDOUT;"
  elif [[ "$fingerprint_mode" == "v4-replay-inputs" || "$fingerprint_mode" == "v4-replay-stable-state" \
    || "$fingerprint_mode" == "training-session-context-source-inputs" ]]; then
    if [[ "$fingerprint_mode" == "v4-replay-inputs" ]]; then
      sequence_owners="'PhysiologyV7Lifecycle', 'UnifiedExperimentalPhysiologyStateV2', 'ExperimentalTransientExerciseWaterShadow', '_prisma_migrations'"
    else
      if [[ "$fingerprint_mode" == "v4-replay-stable-state" ]]; then
        sequence_owners="'UnifiedExperimentalPhysiologyStateV2'"
      else
        sequence_owners="'BodyCompositionReferenceMeasurement', 'CalorieAgentKey', 'CalorieDiaryEntry', 'CalorieDiaryOperation', 'IntakeMark', 'PhysiologyV7Lifecycle', 'TrainingCalendarNote', 'ExerciseCatalog', 'food_catalog_corrections', 'food_catalog_portions', 'food_catalog_products'"
      fi
    fi
    run_psql --command "COPY (SELECT s.schemaname || '.' || s.sequencename || ':' || COALESCE(s.last_value::text, 'null')
      FROM pg_catalog.pg_sequences s
      WHERE s.schemaname='public' AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class seq
        JOIN pg_catalog.pg_namespace seq_ns ON seq_ns.oid = seq.relnamespace
        JOIN pg_catalog.pg_depend dep ON dep.classid = 'pg_class'::regclass AND dep.objid = seq.oid
          AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a','i')
        JOIN pg_catalog.pg_class owner_table ON owner_table.oid = dep.refobjid
        JOIN pg_catalog.pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
        WHERE seq_ns.nspname = s.schemaname AND seq.relname = s.sequencename
          AND owner_ns.nspname = 'public' AND owner_table.relname IN (${sequence_owners})
      ) ORDER BY s.sequencename) TO STDOUT;"
  else
    run_psql --command "COPY (SELECT schemaname || '.' || sequencename || ':' || COALESCE(last_value::text, 'null') FROM pg_catalog.pg_sequences WHERE schemaname='public' ORDER BY sequencename) TO STDOUT;"
  fi
} | sha256sum | awk '{print $1}'
)"
printf '%s\n' "$fingerprint_digest"

if [[ -n "$auth_components_out" ]]; then
  while IFS= read -r table; do
    [[ "$table" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || exit 1
    if [[ "$table" == "User" || "$table" == "Session" || "$table" == "Account" \
      || "$table" == "Verification" || "$table" == "ProfileApiKey" \
      || "$table" == "AuthRateLimitBucket" || "$table" == "PhysiologyV7Lifecycle" \
      || "$table" == "_prisma_migrations" ]]; then
      continue
    fi
    component_digest="$(
      {
        printf 'table:%s\n' "$table"
        case "$table" in
          ActivationRollbackEntry|ActiveEnergyCandidate|ActiveEnergyResolutionRevision|DailyHealthData|ExerciseLoadConfiguration|HealthActivityInterval|HealthMetricSample|HealthSyncAudit|HealthSyncSnapshot|ProgramExercise|StepperReconciliationCandidate|StrengthSessionExercise|TrainingProgramVersion|WorkInterval|Workout)
            run_psql --command "COPY (SELECT (to_jsonb(row_value) - 'profileId')::text FROM public.\"${table}\" AS row_value ORDER BY (to_jsonb(row_value) - 'profileId')::text) TO STDOUT;"
            ;;
          Profile)
            run_psql --command "COPY (SELECT (to_jsonb(row_value) - 'userId')::text FROM public.\"${table}\" AS row_value ORDER BY (to_jsonb(row_value) - 'userId')::text) TO STDOUT;"
            ;;
          *)
            run_psql --command "COPY (SELECT to_jsonb(row_value)::text FROM public.\"${table}\" AS row_value ORDER BY to_jsonb(row_value)::text) TO STDOUT;"
            ;;
        esac
        printf '\n'
      } | sha256sum | awk '{print $1}'
    )"
    printf '%s\t%s\n' "$table" "$component_digest" >> "$auth_components_out"
  done <<< "$tables"
  sequence_digest="$(
    {
      printf 'sequence-state\n'
      run_psql --command "COPY (SELECT schemaname || '.' || sequencename || ':' || COALESCE(last_value::text, 'null') FROM pg_catalog.pg_sequences WHERE schemaname='public' AND sequencename <> 'profile_id_seq' ORDER BY sequencename) TO STDOUT;"
    } | sha256sum | awk '{print $1}'
  )"
  printf '__sequence_state__\t%s\n' "$sequence_digest" >> "$auth_components_out"
fi
