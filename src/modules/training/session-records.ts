/** What the training tables return and how a row becomes the DTO the pages read. No queries here. */

import { Prisma } from "@prisma/client";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime, isValidTimeZone } from "@/model/time-zone";
import { selectPersistedEnergyResolutionV1 } from "@/model/activity/canonical-activity-policy-v1";
import {
  DIARY_COMPLETENESS,
  ENTRY_MODE,
  EXERCISE_ORIGIN,
  type DiaryCompleteness,
  type EntryMode,
  type ExerciseOrigin,
  type MatchMethod,
  type MatchStatus,
  type ResistanceType,
  type SessionIntent,
  type SessionStatus,
} from "./training.constants";
import { ordinaryExternalWeightTonnageKg } from "./training.tonnage";
import { historicalExerciseStableKey } from "./exercise-mapping-snapshot";
import { LOAD_ACCOUNTING_METHOD_V1, type LoadAccountingOutputV1 } from "./load-accounting-v1";
import { BODYWEIGHT_RESOLUTION_METHOD_V2 } from "./bodyweight-reference-v2";
import {
  buildMassResolutionIdentity,
  isPersistedLoadAccountingPayloadVersion,
  persistedPayloadFromUnknown,
} from "./persisted-load-accounting-v1";
import { sessionPlanCompletion } from "./session-plan-completion";
import type {
  ExerciseCatalogDto,
  MatchedWorkoutDto,
  StrengthSessionDto,
  StrengthSessionExerciseDto,
  StrengthSessionSummaryDto,
  StrengthSetDto,
} from "./training.types";

export const catalogSelect = {
  id: true,
  name: true,
  stableKey: true,
  isActive: true,
  archivedAt: true,
  muscleMapping: true,
  currentLoadAccountingConfig: { select: { configVersion: true, configuration: true } },
} satisfies Prisma.ExerciseCatalogSelect;

export const setSelect = {
  id: true,
  sessionExerciseId: true,
  setNumber: true,
  reps: true,
  weightKg: true,
  bandNominalResistanceKg: true,
  rir: true,
  restBeforeSeconds: true,
  comment: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  loadAccountingOverride: true,
} satisfies Prisma.StrengthSetSelect;

export const sessionExerciseSelect = {
  id: true,
  sourceExerciseCatalogId: true,
  snapshotExerciseName: true,
  sortOrder: true,
  plannedSets: true,
  plannedRepsMin: true,
  plannedRepsMax: true,
  plannedRir: true,
  resistanceType: true,
  origin: true,
  muscleMappingSnapshot: true,
  loadAccountingConfigSnapshot: true,
  sourceExerciseCatalog: { select: { stableKey: true } },
  sets: { select: setSelect, orderBy: { setNumber: "asc" as const } },
} satisfies Prisma.StrengthSessionExerciseSelect;

const matchedWorkoutSelect = {
  id: true,
  type: true,
  startAt: true,
  endAt: true,
  durationMinutes: true,
  activeEnergyKcal: true,
  manualActiveEnergyKcal: true,
  sourceIdentity: true,
  updatedAt: true,
  externalId: true,
  dailyHealthData: { select: { date: true, weightKg: true } },
} satisfies Prisma.WorkoutSelect;

export const sessionDetailSelect = {
  id: true,
  profileId: true,
  status: true,
  entryMode: true,
  trainingLocalDate: true,
  revision: true,
  accountingInputRevision: true,
  effectiveAccountingAt: true,
  accountingTimeZone: true,
  accountingTimeZoneProvenance: true,
  currentSnapshotRevision: true,
  programId: true,
  programVersionId: true,
  sessionIntent: true,
  trainingBlockLabel: true,
  trainingWeekNumber: true,
  webStartedAt: true,
  webEndedAt: true,
  matchStatus: true,
  matchMethod: true,
  matchedAt: true,
  matchedWorkoutId: true,
  createdAt: true,
  updatedAt: true,
  program: { select: { id: true, name: true } },
  profile: { select: { autoAdvanceExercises: true } },
  programVersion: { select: { id: true, versionNumber: true } },
  matchedWorkout: { select: matchedWorkoutSelect },
  currentAccountingSnapshot: { select: {
    snapshotRevision: true,
    accountingInputRevision: true,
    inputFingerprint: true,
    effectiveLocalDate: true,
    timeZone: true,
    timeZoneProvenance: true,
    accountingMethodVersion: true,
    massResolutionMethodVersion: true,
    massResolutionIdentity: true,
    payloadVersion: true,
    payload: true,
  } },
  accountingOperations: {
    where: { status: "PENDING" as const },
    orderBy: { createdAt: "desc" as const },
    take: 1,
    select: { id: true },
  },
  exercises: { select: sessionExerciseSelect, orderBy: { sortOrder: "asc" as const } },
} satisfies Prisma.StrengthDiarySessionSelect;

export const sessionSummarySelect = {
  id: true,
  status: true,
  entryMode: true, trainingLocalDate: true,
  programId: true,
  webStartedAt: true,
  webEndedAt: true,
  matchStatus: true,
  matchMethod: true,
  matchedWorkoutId: true,
  createdAt: true,
  program: { select: { name: true } },
  matchedWorkout: { select: { startAt: true } },
  exercises: {
    select: {
      snapshotExerciseName: true,
      plannedSets: true,
      _count: { select: { sets: true } },
    },
  },
} satisfies Prisma.StrengthDiarySessionSelect;

type CatalogRecord = Prisma.ExerciseCatalogGetPayload<{ select: typeof catalogSelect }>;

type SetRecord = Prisma.StrengthSetGetPayload<{ select: typeof setSelect }>;

type SessionExerciseRecord = Prisma.StrengthSessionExerciseGetPayload<{ select: typeof sessionExerciseSelect }>;

type MatchedWorkoutRecord = Prisma.WorkoutGetPayload<{ select: typeof matchedWorkoutSelect }>;

export type SessionDetailRecord = Prisma.StrengthDiarySessionGetPayload<{ select: typeof sessionDetailSelect }>;

export function effectiveAccountingInstant(record: SessionDetailRecord): Date {
  return record.effectiveAccountingAt
    ?? record.matchedWorkout?.startAt
    ?? record.webStartedAt
    ?? record.createdAt;
}

function effectiveAccountingLocalDate(record: SessionDetailRecord, timeZone: string): string {
  return instantToLocalDateTime(effectiveAccountingInstant(record), timeZone).date;
}

export function currentSnapshotForRecord(record: SessionDetailRecord): {
  state: "current" | "missing" | "pending" | "stale";
  payload: ReturnType<typeof persistedPayloadFromUnknown>;
} {
  if (record.currentSnapshotRevision === null) {
    return { state: record.accountingOperations.length > 0 ? "pending" : "missing", payload: null };
  }
  const snapshot = record.currentAccountingSnapshot;
  if (!snapshot || snapshot.snapshotRevision !== record.currentSnapshotRevision) {
    return { state: "stale", payload: null };
  }
  const payload = isPersistedLoadAccountingPayloadVersion(snapshot.payloadVersion)
    ? persistedPayloadFromUnknown(snapshot.payload) : null;
  if (!payload || payload.schemaVersion !== snapshot.payloadVersion) return { state: "stale", payload: null };
  const timeZone = record.accountingTimeZone ?? DEFAULT_TIME_ZONE;
  const timeZoneProvenance = record.accountingTimeZoneProvenance ?? "legacy-default";
  if (!isValidTimeZone(timeZone)) return { state: "stale", payload: null };
  const localDate = effectiveAccountingLocalDate(record, timeZone);
  const expectedMassIdentity = buildMassResolutionIdentity({
    localDate,
    timeZone,
    methodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
    reference: payload.massReference,
  });
  const fresh = snapshot.accountingInputRevision === record.accountingInputRevision
    && payload.sessionId === record.id
    && payload.snapshotRevision === snapshot.snapshotRevision
    && payload.accountingInputRevision === record.accountingInputRevision
    && payload.effectiveAccountingAt === effectiveAccountingInstant(record).toISOString()
    && payload.effectiveLocalDate === localDate
    && payload.timeZone === timeZone
    && payload.timeZoneProvenance === timeZoneProvenance
    && payload.accountingMethodVersion === LOAD_ACCOUNTING_METHOD_V1
    && payload.massResolutionMethodVersion === BODYWEIGHT_RESOLUTION_METHOD_V2
    && payload.massResolutionIdentity === expectedMassIdentity
    && snapshot.effectiveLocalDate === localDate
    && snapshot.timeZone === timeZone
    && snapshot.timeZoneProvenance === timeZoneProvenance
    && snapshot.accountingMethodVersion === LOAD_ACCOUNTING_METHOD_V1
    && snapshot.massResolutionMethodVersion === BODYWEIGHT_RESOLUTION_METHOD_V2
    && snapshot.massResolutionIdentity === expectedMassIdentity;
  return fresh ? { state: "current", payload } : { state: "stale", payload: null };
}

export function decimalToNumber(value: Prisma.Decimal | null): number | null {
  return value === null ? null : value.toNumber();
}

/** Narrow VarChar enum columns to their union type, defaulting to the legacy value. */
function asEntryMode(value: string): EntryMode {
  if (value === ENTRY_MODE.RETROSPECTIVE) return ENTRY_MODE.RETROSPECTIVE;
  if (value === ENTRY_MODE.MANUAL_RETROSPECTIVE) return ENTRY_MODE.MANUAL_RETROSPECTIVE;
  return ENTRY_MODE.LIVE;
}

function asExerciseOrigin(value: string): ExerciseOrigin {
  return value === EXERCISE_ORIGIN.EXTRA ? EXERCISE_ORIGIN.EXTRA : EXERCISE_ORIGIN.PLANNED;
}

export function toCatalogDto(record: CatalogRecord): ExerciseCatalogDto {
  return {
    id: record.id,
    name: record.name,
    stableKey: record.stableKey,
    isActive: record.isActive,
    archivedAt: record.archivedAt?.toISOString() ?? null,
    muscleMapping: record.muscleMapping ?? null,
    loadAccountingConfig: record.currentLoadAccountingConfig?.configuration ?? null,
  };
}

export function toSetDto(record: SetRecord): StrengthSetDto {
  return {
    id: record.id,
    sessionExerciseId: record.sessionExerciseId,
    setNumber: record.setNumber,
    reps: record.reps,
    weightKg: decimalToNumber(record.weightKg),
    bandNominalResistanceKg: decimalToNumber(record.bandNominalResistanceKg),
    rir: record.rir,
    restBeforeSeconds: record.restBeforeSeconds,
    comment: record.comment ?? null,
    completedAt: record.completedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    loadAccountingOverride: record.loadAccountingOverride ?? null,
  };
}

function toSessionExerciseDto(record: SessionExerciseRecord): StrengthSessionExerciseDto {
  return {
    id: record.id,
    sourceExerciseCatalogId: record.sourceExerciseCatalogId,
    stableKey: historicalExerciseStableKey(record.muscleMappingSnapshot, record.sourceExerciseCatalog?.stableKey),
    snapshotExerciseName: record.snapshotExerciseName,
    order: record.sortOrder,
    plannedSets: record.plannedSets,
    plannedRepsMin: record.plannedRepsMin,
    plannedRepsMax: record.plannedRepsMax,
    plannedRir: record.plannedRir,
    resistanceType: record.resistanceType as ResistanceType,
    origin: asExerciseOrigin(record.origin),
    muscleMappingSnapshot: record.muscleMappingSnapshot ?? null,
    loadAccountingConfigSnapshot: record.loadAccountingConfigSnapshot ?? null,
    sets: record.sets.map(toSetDto),
  };
}

function toMatchedWorkoutDto(record: MatchedWorkoutRecord | null): MatchedWorkoutDto | null {
  if (!record) return null;
  return {
    id: record.id,
    type: record.type,
    startAt: record.startAt.toISOString(),
    endAt: record.endAt.toISOString(),
    durationMinutes: record.durationMinutes,
    activeEnergyKcal: record.activeEnergyKcal,
    manualActiveEnergyKcal: record.manualActiveEnergyKcal,
    externalId: record.externalId,
  };
}

export function toSessionDto(
  record: SessionDetailRecord,
  loadAccountingV1?: LoadAccountingOutputV1,
  materializationState: "current" | "missing" | "pending" | "stale" = "missing",
  loadAccountingBreakdown?: StrengthSessionDto["loadAccountingBreakdown"],
  activeEnergyMassReference?: StrengthSessionDto["activeEnergyMassReference"],
  canonicalActiveEnergy?: {
    currentKcal: number | null;
    currentSource: string | null;
    resolutionRevision: number;
    isStale: boolean;
  } | null,
): StrengthSessionDto {
  const exercises = record.exercises.map(toSessionExerciseDto);
  const tonnageSets = exercises.flatMap((exercise) =>
    exercise.sets.map((set) => ({
      resistanceType: exercise.resistanceType,
      reps: set.reps,
      weightKg: set.weightKg,
      stableKey: exercise.stableKey,
    })),
  );

  const sessionWithoutEnergy: StrengthSessionDto = {
    id: record.id,
    status: record.status as SessionStatus,
    entryMode: asEntryMode(record.entryMode),
    trainingLocalDate: record.trainingLocalDate,
    revision: record.revision,
    programId: record.programId,
    programName: record.program?.name ?? null,
    programVersionId: record.programVersionId,
    programVersionNumber: record.programVersion?.versionNumber ?? null,
    sessionIntent: (record.sessionIntent as SessionIntent | null) ?? null,
    trainingBlockLabel: record.trainingBlockLabel ?? null,
    trainingWeekNumber: record.trainingWeekNumber ?? null,
    webStartedAt: record.webStartedAt?.toISOString() ?? null,
    webEndedAt: record.webEndedAt?.toISOString() ?? null,
    effectiveAccountingAt: record.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE
      ? null
      : effectiveAccountingInstant(record).toISOString(),
    accountingTimeZone: record.accountingTimeZone ?? DEFAULT_TIME_ZONE,
    accountingTimeZoneProvenance: record.accountingTimeZoneProvenance ?? "legacy-default",
    matchStatus: record.matchStatus as MatchStatus,
    matchMethod: (record.matchMethod as MatchMethod | null) ?? null,
    matchedAt: record.matchedAt?.toISOString() ?? null,
    matchedWorkoutId: record.matchedWorkoutId,
    matchedWorkout: toMatchedWorkoutDto(record.matchedWorkout),
    exercises,
    ordinaryTonnageKg: ordinaryExternalWeightTonnageKg(tonnageSets),
    loadAccountingV1,
    ...(loadAccountingBreakdown ? { loadAccountingBreakdown } : {}),
    materializationState,
    activeEnergyMassReference: activeEnergyMassReference ?? null,
    autoAdvanceExercises: record.profile?.autoAdvanceExercises ?? false,
    ...planCompletionFields(exercises),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
  return {
    ...sessionWithoutEnergy,
    selectedActiveEnergy: (() => {
      const selected = selectPersistedEnergyResolutionV1({
        resolution: canonicalActiveEnergy ?? {
          currentKcal: null, currentSource: null, resolutionRevision: 0, isStale: true,
        },
        classification: "traditional-strength-training",
      });
      return {
        status: selected.selectedKcal === null || canonicalActiveEnergy?.isStale === true ? "unavailable" : "current",
        kcal: selected.selectedKcal,
        source: selected.source,
        fullCoverage: selected.fullCoverage,
        resolutionRevision: canonicalActiveEnergy?.resolutionRevision ?? null,
      };
    })(),
  };
}

function planCompletionFields(
  exercises: ReadonlyArray<{
    snapshotExerciseName: string;
    plannedSets: number;
    sets: ReadonlyArray<unknown> | { length: number };
  }>,
) {
  const completion = sessionPlanCompletion(exercises);
  return {
    loggedSets: completion.loggedSets,
    plannedSets: completion.plannedSets,
    planCompletionPercent: completion.percent,
  };
}

type SessionSummaryRecord = Prisma.StrengthDiarySessionGetPayload<{
  select: typeof sessionSummarySelect;
}>;

/**
 * Occurrence time is the physiological event time: the linked Garmin workout
 * start when matched, otherwise the live web start. Null for a retrospective
 * session whose workout link was cleared.
 */
function occurrenceInstant(record: {
  webStartedAt: Date | null;
  matchedWorkout: { startAt: Date } | null;
}): Date | null {
  return record.matchedWorkout?.startAt ?? record.webStartedAt ?? null;
}

export function toSessionSummaryDto(record: SessionSummaryRecord): StrengthSessionSummaryDto {
  return {
    id: record.id,
    status: record.status as SessionStatus,
    entryMode: asEntryMode(record.entryMode), trainingLocalDate: record.trainingLocalDate ?? null,
    programId: record.programId,
    programName: record.program?.name ?? null,
    webStartedAt: record.webStartedAt?.toISOString() ?? null,
    webEndedAt: record.webEndedAt?.toISOString() ?? null,
    matchStatus: record.matchStatus as MatchStatus,
    matchMethod: (record.matchMethod as MatchMethod | null) ?? null,
    matchedWorkoutId: record.matchedWorkoutId,
    occurrenceAt: occurrenceInstant(record)?.toISOString() ?? null,
    ...planCompletionFields(record.exercises.map((exercise) => ({
      snapshotExerciseName: exercise.snapshotExerciseName,
      plannedSets: exercise.plannedSets,
      sets: { length: exercise._count.sets },
    }))),
  };
}

/**
 * Backfill progress for a historical workout (UI only — never physiology).
 * PARTIAL means the diary has sets but at least one snapshot exercise is empty.
 */
export function diaryCompletenessOf(
  session: { exercises: Array<{ setCount: number }> } | null,
): DiaryCompleteness {
  if (!session) return DIARY_COMPLETENESS.NO_DIARY;
  const withSets = session.exercises.filter((exercise) => exercise.setCount > 0);
  if (withSets.length === 0) return DIARY_COMPLETENESS.DIARY_EMPTY;
  if (withSets.length === session.exercises.length) return DIARY_COMPLETENESS.DIARY_WITH_SETS;
  return DIARY_COMPLETENESS.DIARY_PARTIAL;
}
