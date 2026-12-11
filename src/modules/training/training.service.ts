import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime, isValidTimeZone, localDateTimeToInstant } from "@/model/time-zone";
import {
  ENTRY_MODE,
  EXERCISE_ORIGIN,
  MATCH_METHOD,
  MATCH_STATUS,
  MATCH_THRESHOLDS,
  RESISTANCE,
  recommendedResistanceTypeForCatalogStableKey,
  SESSION_STATUS,
  type ExerciseOrigin,
  type ResistanceType,
  type SessionIntent,
} from "./training.constants";
import {
  ActiveSessionExistsError,
  CatalogExerciseNotFoundError,
  ExerciseHasSetsError,
  ProgramArchivedError,
  ProgramNotFoundError,
  ProgramVersionNotFoundError,
  ResistanceChangeBlockedError,
  SessionExerciseNotFoundError,
  SessionNotEditableError,
  SessionNotFoundError,
  SetNotFoundError,
  SetCreateOperationTombstonedError,
  SetCreateOperationUnresolvedError,
  SetValidationError,
  StaleStrengthEnergySourceError,
  TrainingError,
  TrainingConcurrentMutationError,
  WorkoutAlreadyMatchedError,
  WorkoutNotEligibleError,
  WorkoutNotFoundError,
} from "./training.errors";
import {
  autoMatchExclusionReason,
  isMatchableStrengthWorkoutType,
  matchDiaryToWorkouts,
} from "./training.matcher";
import { planProgramExerciseReconcile } from "./training.program-reconcile";
import { trainingExerciseMappingSnapshotJsonV1 } from "./exercise-mapping-snapshot";
import {
  TrainingRepository,
  StaleAccountingCandidateError,
  trainingRepository,
  type OrderedProgramExerciseWrite,
} from "./training.repository";
import type {
  BulkCreateFromWorkoutsInput,
  ChangeSessionProgramInput,
  CreateManualRetrospectiveInput,
  CreateFromWorkoutInput,
  CreateProgramInput,
  CreateSessionExerciseInput,
  CreateSetInput,
  DeleteSessionExerciseInput,
  HistoricalWorkoutsQuery,
  ManualMatchInput,
  ReorderSessionExercisesInput,
  UpdateProgramInput,
  UpdateSessionExerciseInput,
  UpdateSetInput,
  UpdateCatalogLoadAccountingConfigInput,
} from "./training.schema";
import { setExecutionOverrideWriteSchema, setOverrideMatchesResistanceCategory } from "./training.schema";
import { validateSetFields } from "./training.set-validation";
import {
  LEGACY_LOAD_INTERPRETATION_V1,
  catalogLoadConfigV2ForStableKey,
  legacyLoadConfigForIdentityV1,
  loadConfigV1Schema,
  type LoadConfigV1,
} from "./load-accounting-v1";
import { noteTrainingSourceChange } from "./training.source-revision";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import {
  listExperimentalStrengthEnergySessionsForWeightDate,
  recordExperimentalStrengthEnergyShadow,
  recordExperimentalStrengthEnergyShadowBySessionId,
} from "./experimental-strength-energy-shadow.service";
import {
  recordExperimentalStrengthGlycogenDemandShadow,
  recordExperimentalStrengthGlycogenDemandShadowBySessionId,
} from "./experimental-strength-glycogen-demand-shadow.service";
import { recordExperimentalGlycogenStateShadow } from "@/modules/model-episodes/experimental-glycogen-state-shadow.service";
import {
  recordExperimentalLocalHypertrophyResponseShadowForSession,
} from "@/modules/model-episodes/experimental-local-hypertrophy-response-shadow.service";
import { rebuildAuthoritativeRelativeMuscleTrajectory } from "@/modules/model-episodes/experimental-cessation-detraining-shadow.service";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import {
  recordExperimentalFfmRetentionShadowForSession,
} from "@/modules/model-episodes/experimental-ffm-retention-shadow.service";
import {
  invalidateUnifiedRelativeMuscleSuffixV1,
  rebuildUnifiedExperimentalPhysiologyStateV1,
} from "@/modules/model-episodes/unified-experimental-physiology-state.service";

import { isUnifiedGenerationCurrentV1 } from "@/modules/model-episodes/publication-generation-v1";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";
import { strengthSessionSourceFingerprintV1 } from "./strength-publication-v1";
import {
  enqueueTrainingSourceChangeInTransaction,
  type TrainingRefreshDeadlineMode,
} from "./training-refresh-queue";
import { sha256Canonical } from "./persisted-load-accounting-v1";
import type {
  HistoricalStrengthWorkoutDto,
  MatchCandidateDto,
  ProgramVersionSummaryDto,
  StrengthSessionDto,
  StrengthSetDto,
  TrainingProgramDto,
} from "./training.types";

export type BulkCreateFromWorkoutsResult = {
  sessions: StrengthSessionDto[];
  createdSessionIds: number[];
  existingSessionIds: number[];
  rejected: Array<{ workoutId: number; error: string }>;
};

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Refreshes each affected strength session through the full dependency/fence lifecycle after a weight-source edit. */
/** Materialize every changed Health-derived strength input before one shared replay. */
/** Hand Health-derived strength candidates to the existing durable Training owner while its generation is pending. */
export async function enqueueHealthStrengthRefreshForTraining(input: {
  dates: readonly { date: string; weightSourceChanged?: boolean }[];
  sessionIds: readonly number[];
  eventInstants: readonly string[];
  profileId: number;
  sourceRefreshGeneration?: number;
}): Promise<number[]> {
  const sessionIds = new Set(input.sessionIds);
  const weightDates = input.dates.filter(({ weightSourceChanged }) => weightSourceChanged === true);
  const sessionsByWeightDate = new Map<string, number[]>();
  for (const { date } of weightDates) {
    const ids = await listExperimentalStrengthEnergySessionsForWeightDate({
      date, profileId: input.profileId, refreshHistoricalAsOfFallback: true,
    });
    sessionsByWeightDate.set(date, ids);
    for (const id of ids) sessionIds.add(id);
  }
  const affectedSessionIds = [...sessionIds].sort((left, right) => left - right);
  if (affectedSessionIds.length === 0) return [];
  const eventInstants = [...new Set(input.eventInstants)].sort();
  await prisma.$transaction(async (tx) => {
    let existingHealthRefreshEvidence: Array<{
      affectedSessionIds: number[];
      oldEventInstants: unknown;
      newEventInstants: unknown;
      oldModelDates: string[];
      newModelDates: string[];
    }> = [];
    if (Number.isSafeInteger(input.sourceRefreshGeneration) && (input.sourceRefreshGeneration ?? 0) > 0) {
      // The same Health queue generation can be retried while Training is
      // replaying. Serialize the evidence check with source writers so that
      // an identical handoff does not increment Training's generation and
      // revoke its in-flight lease on every Health retry.
      await new PhysiologyV7PersistenceRepository(tx).lockProfile(input.profileId);
      existingHealthRefreshEvidence = await tx.$queryRaw<typeof existingHealthRefreshEvidence>`
        SELECT "affectedSessionIds", "oldEventInstants", "newEventInstants", "oldModelDates", "newModelDates"
        FROM "TrainingSourceChange"
        WHERE "profileId" = ${input.profileId}
          AND "operationKind" = 'health-strength-input-refresh'
          AND "newSourceIdentity"->>'healthSyncRefreshGeneration' = ${String(input.sourceRefreshGeneration)}
      `;
    }
    const alreadyEnqueued = (evidence: {
      affectedSessionIds: readonly number[];
      oldEventInstants?: readonly string[];
      newEventInstants?: readonly string[];
      oldModelDates: readonly string[];
      newModelDates: readonly string[];
    }) => existingHealthRefreshEvidence.some((existing) => {
      const sortedNumbers = (values: readonly number[]) => [...values].sort((left, right) => left - right);
      const sortedStrings = (values: readonly string[]) => [...values].sort();
      return JSON.stringify(sortedNumbers(existing.affectedSessionIds))
          === JSON.stringify(sortedNumbers(evidence.affectedSessionIds))
        && JSON.stringify(existing.oldEventInstants ?? null) === JSON.stringify(evidence.oldEventInstants ?? null)
        && JSON.stringify(existing.newEventInstants ?? null) === JSON.stringify(evidence.newEventInstants ?? null)
        && JSON.stringify(sortedStrings(existing.oldModelDates)) === JSON.stringify(sortedStrings(evidence.oldModelDates))
        && JSON.stringify(sortedStrings(existing.newModelDates)) === JSON.stringify(sortedStrings(evidence.newModelDates));
    });
    const rememberEvidence = (evidence: {
      affectedSessionIds: readonly number[];
      oldEventInstants?: readonly string[];
      newEventInstants?: readonly string[];
      oldModelDates: readonly string[];
      newModelDates?: readonly string[];
    }) => existingHealthRefreshEvidence.push({
      affectedSessionIds: [...evidence.affectedSessionIds],
      oldEventInstants: evidence.oldEventInstants ?? null,
      newEventInstants: evidence.newEventInstants ?? null,
      oldModelDates: [...evidence.oldModelDates],
      newModelDates: [...(evidence.newModelDates ?? [])],
    });
    const healthSourceIdentity = Number.isSafeInteger(input.sourceRefreshGeneration)
      && (input.sourceRefreshGeneration ?? 0) > 0
      ? { healthSyncRefreshGeneration: input.sourceRefreshGeneration! }
      : undefined;
    if (input.sessionIds.length > 0) {
      const evidence = {
        profileId: input.profileId,
        operationKind: "health-strength-input-refresh",
        affectedSessionIds: input.sessionIds,
        publicationBlockSourceKeys: input.sessionIds.map(String),
        oldEventInstants: eventInstants,
        newEventInstants: eventInstants,
        oldModelDates: [],
        newModelDates: [],
        deadlineMode: "health-fast",
        ...(healthSourceIdentity === undefined ? {} : { newSourceIdentity: healthSourceIdentity }),
      } as const;
      if (healthSourceIdentity === undefined || !alreadyEnqueued(evidence)) {
        await enqueueTrainingSourceChangeInTransaction(tx, evidence);
        rememberEvidence(evidence);
      }
    }
    // Keep each changed weight date paired with only the sessions whose
    // accounting can depend on that observation. The worker consumes these
    // durable rows within the same coalesced generation range.
    for (const [date, ids] of [...sessionsByWeightDate].sort(([left], [right]) => left.localeCompare(right))) {
      if (ids.length === 0) continue;
      const evidence = {
        profileId: input.profileId,
        operationKind: "health-strength-input-refresh",
        affectedSessionIds: ids,
        publicationBlockSourceKeys: ids.map(String),
        oldModelDates: [date],
        newModelDates: [date],
        deadlineMode: "health-fast",
        ...(healthSourceIdentity === undefined ? {} : { newSourceIdentity: healthSourceIdentity }),
      } as const;
      if (healthSourceIdentity === undefined || !alreadyEnqueued(evidence)) {
        await enqueueTrainingSourceChangeInTransaction(tx, evidence);
        rememberEvidence(evidence);
      }
    }
  });
  return affectedSessionIds;
}

/** Calendar date of the linked Garmin workout, used only as a rebuild hint. */
/** Diary sessions remain editable after completion or cancellation; only unknown states are frozen. */
function assertSessionEditable(status: string): void {
  if (
    status !== SESSION_STATUS.ACTIVE
    && status !== SESSION_STATUS.COMPLETED
    && status !== SESSION_STATUS.CANCELLED
  ) {
    throw new SessionNotEditableError();
  }
}

/** Catalog-owned category is resolved when a program snapshot is created. */
function normalizeProgramExercises(
  exercises: CreateProgramInput["exercises"],
): OrderedProgramExerciseWrite[] {
  return exercises.map((exercise, index) => ({
    exerciseCatalogId: exercise.catalogId,
    sortOrder: exercise.order ?? index,
    plannedSets: exercise.plannedSets,
    plannedRepsMin: exercise.plannedRepsMin ?? null,
    plannedRepsMax: exercise.plannedRepsMax ?? null,
    plannedRir: exercise.plannedRir ?? null,
    resistanceType: exercise.resistanceType ?? RESISTANCE.EXTERNAL_WEIGHT,
    loadAccountingConfigSnapshot: null,
  }));
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function trainingModelDate(profileId: number, eventAt: string): Promise<string> {
  const instant = new Date(eventAt);
  if (!Number.isFinite(instant.getTime())) throw new Error("training event instant is invalid");
  const episodes = await prisma.modelEpisode.findMany({
    where: { profileId },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: { id: true, startDate: true, timezone: true, active: true },
  });
  return episodeTimeContextForInstantV1(episodes, instant).date;
}

function persistedJson(config: LoadConfigV1 | null): Prisma.InputJsonValue | null {
  return config === null ? null : JSON.parse(JSON.stringify(config)) as Prisma.InputJsonValue;
}

function legacyConfigForStableKey(stableKey: string | null): LoadConfigV1 | null {
  if (!stableKey) return null;
  const resolved = legacyLoadConfigForIdentityV1({ status: "known-legacy", stableKey });
  return resolved.config ?? null;
}

function catalogResistanceType(stableKey: string | null, config: LoadConfigV1 | null): ResistanceType {
  if (stableKey !== null) return recommendedResistanceTypeForCatalogStableKey(stableKey);
  switch (config?.resistanceType) {
    case "band-nominal": return RESISTANCE.RESISTANCE_BAND;
    case "bodyweight": return RESISTANCE.BODYWEIGHT;
    default: return RESISTANCE.EXTERNAL_WEIGHT;
  }
}

function validatedProgramSnapshot(value: unknown, stableKey: string | null): LoadConfigV1 | null {
  if (value === null || value === undefined) return legacyConfigForStableKey(stableKey);
  const parsed = loadConfigV1Schema.safeParse(value);
  if (!parsed.success) throw new SetValidationError("stored program load accounting snapshot is invalid");
  return parsed.data;
}

export class TrainingService {
  constructor(
    private readonly db: PrismaClient = prisma,
    private readonly repo: TrainingRepository = new TrainingRepository(db),
  ) {}

  async getSetCreateOperation(
    operationId: string,
    profileId: number,
    payloadDigest?: string,
  ) {
    return this.repo.resolveSetCreateOperation({ profileId, operationId, payloadDigest });
  }

  listCatalog(options: { includeInactive?: boolean; profileId: number }) {
    return this.repo.listCatalog({
      profileId: options?.profileId,
      activeOnly: !options?.includeInactive,
    });
  }

  async updateCatalogLoadAccountingConfig(
    catalogId: number,
    input: UpdateCatalogLoadAccountingConfigInput,
    profileId: number,
  ): Promise<void> {
    const [catalog] = await this.repo.findCatalogByIds([catalogId], profileId);
    if (!catalog) throw new CatalogExerciseNotFoundError();
    const parsed = input.loadAccountingConfig === null
      ? null
      : loadConfigV1Schema.safeParse(input.loadAccountingConfig);
    if (parsed !== null && !parsed.success) {
      throw new SetValidationError("invalid load accounting configuration");
    }
    const next = parsed === null ? null : parsed.data;
    if (next?.configVersion === LEGACY_LOAD_INTERPRETATION_V1) {
      throw new SetValidationError("configVersion is reserved for legacy interpretation");
    }
    const current = catalog.currentLoadAccountingConfig?.configuration ?? null;
    if (next !== null && current !== null) {
      const currentParse = loadConfigV1Schema.safeParse(current);
      if (!currentParse.success) throw new SetValidationError("stored load accounting configuration is invalid");
      if (next.configVersion === currentParse.data.configVersion
          && stableJson(next) !== stableJson(currentParse.data)) {
        throw new SetValidationError("configVersion must change when configuration changes");
      }
      if (stableJson(next) === stableJson(currentParse.data)) return;
    }
    try {
      await this.repo.setCatalogLoadAccountingConfig({
        catalogId,
        profileId,
        config: persistedJson(next),
        configVersion: next?.configVersion,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new SetValidationError("configVersion has already been used for this exercise");
      }
      throw error;
    }
  }

  listPrograms(options: { includeArchived?: boolean; profileId: number }) {
    return this.repo.listPrograms(options);
  }

  getProgram(programId: number, profileId: number) {
    return this.repo.getProgram(programId, profileId);
  }

  async createProgram(
    input: CreateProgramInput,
    profileId: number,
  ): Promise<TrainingProgramDto> {
    const ordered = normalizeProgramExercises(input.exercises);
    const snapshotted = await this.snapshotProgramExerciseConfigs(ordered, profileId);
    return this.repo.createProgramWithVersion({
      profileId,
      name: input.name,
      exercises: snapshotted,
    });
  }

  async updateProgram(
    programId: number,
    input: UpdateProgramInput,
    profileId: number,
  ): Promise<TrainingProgramDto> {
    const existing = await this.repo.getProgram(programId, profileId);
    if (!existing) throw new ProgramNotFoundError();

    let ordered: OrderedProgramExerciseWrite[] | undefined;
    if (input.exercises) {
      ordered = normalizeProgramExercises(input.exercises);
      ordered = await this.snapshotProgramExerciseConfigs(ordered, profileId, { ignoreLegacyResistanceType: true });
    }

    // Program edits always create a new version; never mutate old version exercises.
    const updated = await this.repo.updateProgramWithNewVersion({
      programId,
      profileId,
      name: input.name,
      exercises: ordered,
    });
    if (!updated) throw new ProgramNotFoundError();
    return updated;
  }

  async archiveProgram(programId: number, profileId: number) {
    const archived = await this.repo.archiveProgram(programId, profileId);
    if (!archived) throw new ProgramNotFoundError();
    return archived;
  }

  async getActiveSession(profileId: number) {
    await this.finalizeInactiveSessions(profileId);
    return this.repo.getActiveSession(profileId);
  }

  async getSession(sessionId: number, profileId: number, options: { readOnly?: boolean } = {}) {
    if (!options.readOnly) await this.finalizeInactiveSessions(profileId);
    return this.repo.getSession(sessionId, profileId);
  }

  async getSetForSession(sessionId: number, setId: number, profileId: number): Promise<StrengthSetDto | null> {
    const set = await this.repo.findSetForSession(setId, sessionId, profileId);
    if (!set) return null;
    return {
      id: set.id,
      sessionExerciseId: set.sessionExercise.id,
      setNumber: set.setNumber,
      reps: set.reps,
      weightKg: set.weightKg?.toNumber() ?? null,
      bandNominalResistanceKg: set.bandNominalResistanceKg?.toNumber() ?? null,
      rir: set.rir,
      restBeforeSeconds: set.restBeforeSeconds,
      comment: set.comment ?? null,
      completedAt: set.completedAt?.toISOString() ?? null,
      createdAt: set.createdAt.toISOString(),
      updatedAt: set.updatedAt.toISOString(),
      loadAccountingOverride: set.loadAccountingOverride ?? null,
    };
  }

  async materializeSessionAccounting(
    sessionId: number,
    profileId: number,
    idempotencyKey?: string,
  ) {
    const current = await this.repo.getSession(sessionId, profileId);
    if (!current) throw new SessionNotFoundError();
    if (current.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE) {
      throw new SetValidationError("date-only manual sessions do not have time-based accounting snapshots");
    }
    const revision = await this.repo.materializeAccounting({
      sessionId, profileId, mode: "ordinary", idempotencyKey,
    });
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    return { ...session, snapshotRevision: revision };
  }

  async refreshSessionAccounting(
    sessionId: number,
    profileId: number,
    idempotencyKey?: string,
  ) {
    const current = await this.repo.getSession(sessionId, profileId);
    if (!current) throw new SessionNotFoundError();
    if (current.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE) {
      throw new SetValidationError("date-only manual sessions do not have time-based accounting snapshots");
    }
    const revision = await this.repo.materializeAccounting({
      sessionId, profileId, mode: "refresh", idempotencyKey,
    });
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    return { ...session, snapshotRevision: revision };
  }

  async updateSessionAccountingContext(
    sessionId: number,
    input: { effectiveAccountingAt?: string; timeZone?: string },
    profileId: number,
  ) {
    if (input.timeZone !== undefined && !isValidTimeZone(input.timeZone)) {
      throw new SetValidationError("invalid session accounting timezone");
    }
    const existing = await this.repo.getSession(sessionId, profileId);
    if (!existing) throw new SessionNotFoundError();
    if (existing.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE) {
      throw new SetValidationError("date-only manual sessions do not have an event-time accounting context");
    }
    await this.repo.updateAccountingContext({
      sessionId,
      profileId,
      ...(input.effectiveAccountingAt ? { effectiveAccountingAt: new Date(input.effectiveAccountingAt) } : {}),
      ...(input.timeZone !== undefined ? { timeZone: input.timeZone } : {}),
    });
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    return session;
  }

  async recordCompletedSessionLoadAssessment(
    sessionId: number,
    profileId: number,
    assessment: "LIGHTER" | "NOT_LIGHTER",
  ) {
    return this.repo.recordCompletedSessionLoadAssessment({ sessionId, profileId, assessment });
  }

  /** Shared by request paths and autonomous worker polls; persists the final accounting result. */
  private async finalizeInactiveSessions(profileId: number, now = new Date()): Promise<void> {
    if (typeof this.repo.finishInactiveSessions !== "function") return;
    const expired = await this.repo.finishInactiveSessions({ profileId, now });
    for (const candidate of expired) {
      if (candidate.action === "delete-empty") {
        // The profile lock in deleteDiarySession serializes empty-session
        // deletion with createSet. If a set won the race, the next request or worker poll will
        // evaluate the now non-empty session from its completion timestamp.
        await this.repo.deleteDiarySession(candidate.id, profileId, { onlyIfEmptyActiveLive: true });
        continue;
      }
      try {
        await this.repo.materializeAccounting({
          sessionId: candidate.id,
          profileId,
          mode: "ordinary",
          idempotencyKey: `inactivity-finalize:${candidate.id}:${candidate.endAt.toISOString()}`,
          finalizeAt: candidate.endAt,
          expectedLastSetAt: candidate.lastSetAt,
        });
      } catch (error) {
        // If another request finalized it, the idempotent operation/current
        // snapshot is authoritative; otherwise preserve the active session.
        if (!(error instanceof StaleAccountingCandidateError)) throw error;
      }
      // materializeAccounting() invalidates and enqueues this completed source
      // in the same transaction. The durable Training worker owns the model
      // refresh; inactivity finalization must not run physiology inline.
    }
  }

  /** Worker entry point for the same idempotent finalization used by request paths. */
  async finalizeExpiredLiveSessions(profileId: number, now = new Date()): Promise<void> {
    await this.finalizeInactiveSessions(profileId, now);
  }

  async startSession(
    programId: number,
    profileId: number,
    accountingTimeZone?: string,
    context: { sessionIntent?: SessionIntent | null; trainingBlockLabel?: string | null; trainingWeekNumber?: number | null } = {},
  ): Promise<StrengthSessionDto> {
    await this.finalizeInactiveSessions(profileId);
    const active = await this.repo.getActiveSession(profileId);
    if (active) throw new ActiveSessionExistsError(active.id);

    const program = await this.repo.loadProgramForStart(programId, profileId);
    if (!program || !program.currentVersion || !program.currentVersionId) {
      throw new ProgramNotFoundError();
    }
    if (program.archivedAt) throw new ProgramArchivedError();
    if (program.currentVersion.exercises.length === 0) {
      throw new ProgramNotFoundError();
    }

    try {
      return await this.repo.createSessionSnapshot({
        profileId,
        programId: program.id,
        programVersionId: program.currentVersion.id,
        accountingTimeZone,
        accountingTimeZoneProvenance: accountingTimeZone ? "client-session" : "legacy-default",
        sessionIntent: context.sessionIntent ?? null,
        trainingBlockLabel: context.trainingBlockLabel ?? null,
        trainingWeekNumber: context.trainingWeekNumber ?? null,
        exercises: program.currentVersion.exercises.map((exercise) => ({
          sourceExerciseCatalogId: exercise.exerciseCatalog.id,
          snapshotExerciseName: exercise.exerciseCatalog.name,
          sortOrder: exercise.sortOrder,
          plannedSets: exercise.plannedSets,
          plannedRepsMin: exercise.plannedRepsMin,
          plannedRepsMax: exercise.plannedRepsMax,
          plannedRir: exercise.plannedRir,
          resistanceType: exercise.resistanceType as ResistanceType,
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(exercise.exerciseCatalog.stableKey),
          loadAccountingConfigSnapshot: persistedJson(validatedProgramSnapshot(
            exercise.loadAccountingConfigSnapshot,
            exercise.exerciseCatalog.stableKey,
          )),
        })),
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const again = await this.repo.getActiveSession(profileId);
        if (again) throw new ActiveSessionExistsError(again.id);
      }
      throw error;
    }
  }

  async startDynamicSession(
    profileId: number,
    accountingTimeZone?: string,
    context: { sessionIntent?: SessionIntent | null; trainingBlockLabel?: string | null; trainingWeekNumber?: number | null } = {},
  ): Promise<StrengthSessionDto> {
    await this.finalizeInactiveSessions(profileId);
    const active = await this.repo.getActiveSession(profileId);
    if (active) throw new ActiveSessionExistsError(active.id);

    try {
      return await this.repo.createSessionSnapshot({
        profileId,
        programId: null,
        programVersionId: null,
        entryMode: ENTRY_MODE.LIVE,
        accountingTimeZone,
        accountingTimeZoneProvenance: accountingTimeZone ? "client-session" : "legacy-default",
        sessionIntent: context.sessionIntent ?? null,
        trainingBlockLabel: context.trainingBlockLabel ?? null,
        trainingWeekNumber: context.trainingWeekNumber ?? null,
        exercises: [],
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const again = await this.repo.getActiveSession(profileId);
        if (again) throw new ActiveSessionExistsError(again.id);
      }
      throw error;
    }
  }

  async createManualRetrospectiveSessionWithFirstSet(
    input: CreateManualRetrospectiveInput,
    profileIdInput: number,
    operationId: string,
  ): Promise<{ session: StrengthSessionDto; set: StrengthSetDto }> {
    const profileId = requireProfileId(profileIdInput);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.trainingLocalDate)) {
      throw new SetValidationError("trainingLocalDate must be a calendar date");
    }
    const payloadDigest = sha256Canonical({
      version: 1,
      entryMode: ENTRY_MODE.MANUAL_RETROSPECTIVE,
      programId: input.programId,
      trainingLocalDate: input.trainingLocalDate,
      catalogExerciseId: input.catalogExerciseId,
      firstSet: {
        reps: input.firstSet.reps,
        weightKg: input.firstSet.weightKg ?? null,
        bandNominalResistanceKg: input.firstSet.bandNominalResistanceKg ?? null,
        rir: input.firstSet.rir ?? null,
        restBeforeSeconds: input.firstSet.restBeforeSeconds ?? null,
        comment: input.firstSet.comment?.trim() || null,
        loadAccountingOverride: input.firstSet.loadAccountingOverride ?? null,
      },
    });
    const replay = await this.repo.resolveManualRetrospectiveFirstSetOperation({
      profileId,
      operationId,
      payloadDigest,
    });
    if (replay) return replay;
    let programId: number | null = null;
    let programVersionId: number | null = null;
    let exercises: Array<{
      sourceExerciseCatalogId: number | null;
      snapshotExerciseName: string;
      sortOrder: number;
      plannedSets: number;
      plannedRepsMin?: number | null;
      plannedRepsMax?: number | null;
      plannedRir?: number | null;
      resistanceType: ResistanceType;
      origin: ExerciseOrigin;
      muscleMappingSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      loadAccountingConfigSnapshot: Prisma.InputJsonValue | null;
    }>;
    let resistanceType: ResistanceType;

    if (input.programId !== null) {
      const program = await this.repo.loadProgramForStart(input.programId, profileId);
      if (!program || !program.currentVersion || !program.currentVersionId) throw new ProgramNotFoundError();
      if (program.archivedAt) throw new ProgramArchivedError();
      if (program.currentVersion.exercises.length === 0) throw new ProgramNotFoundError();
      const selected = program.currentVersion.exercises.find((exercise) =>
        exercise.exerciseCatalogId === input.catalogExerciseId);
      if (!selected) throw new SetValidationError("the selected exercise is not part of this program");
      programId = program.id;
      programVersionId = program.currentVersion.id;
      resistanceType = selected.resistanceType as ResistanceType;
      exercises = program.currentVersion.exercises.map((exercise) => ({
        sourceExerciseCatalogId: exercise.exerciseCatalog.id,
        snapshotExerciseName: exercise.exerciseCatalog.name,
        sortOrder: exercise.sortOrder,
        plannedSets: exercise.plannedSets,
        plannedRepsMin: exercise.plannedRepsMin,
        plannedRepsMax: exercise.plannedRepsMax,
        plannedRir: exercise.plannedRir,
        resistanceType: exercise.resistanceType as ResistanceType,
        origin: EXERCISE_ORIGIN.PLANNED,
        muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(exercise.exerciseCatalog.stableKey),
        loadAccountingConfigSnapshot: persistedJson(validatedProgramSnapshot(
          exercise.loadAccountingConfigSnapshot,
          exercise.exerciseCatalog.stableKey,
        )),
      }));
    } else {
      const [catalog] = await this.repo.findCatalogByIds([input.catalogExerciseId], profileId);
      if (!catalog || !catalog.isActive) throw new CatalogExerciseNotFoundError();
      const stored = catalog.currentLoadAccountingConfig?.configuration ?? null;
      let config: LoadConfigV1 | null = stored === null
        ? catalogLoadConfigV2ForStableKey(catalog.stableKey) ?? legacyConfigForStableKey(catalog.stableKey)
        : null;
      if (stored !== null) {
        const parsed = loadConfigV1Schema.safeParse(stored);
        if (!parsed.success || parsed.data.configVersion !== catalog.currentLoadAccountingConfig?.configVersion) {
          throw new SetValidationError("stored load accounting configuration is invalid");
        }
        config = parsed.data;
      }
      resistanceType = catalogResistanceType(catalog.stableKey, config);
      exercises = [{
        sourceExerciseCatalogId: catalog.id,
        snapshotExerciseName: catalog.name,
        sortOrder: 0,
        plannedSets: 0,
        resistanceType,
        origin: EXERCISE_ORIGIN.EXTRA,
        muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(catalog.stableKey),
        loadAccountingConfigSnapshot: persistedJson(config),
      }];
    }

    const validated = validateSetFields(resistanceType, {
      reps: input.firstSet.reps,
      weightKg: input.firstSet.weightKg ?? null,
      bandNominalResistanceKg: input.firstSet.bandNominalResistanceKg ?? null,
      rir: input.firstSet.rir ?? null,
    });
    if (!validated.ok) throw new SetValidationError(validated.message);
    const override = input.firstSet.loadAccountingOverride == null
      ? null
      : setExecutionOverrideWriteSchema.safeParse(input.firstSet.loadAccountingOverride);
    if (override !== null && !override.success) throw new SetValidationError("invalid load accounting override");
    if (override !== null && override.success && !setOverrideMatchesResistanceCategory(override.data, resistanceType)) {
      throw new SetValidationError("load accounting override does not match the exercise category");
    }
    return this.repo.createManualRetrospectiveSessionWithFirstSet({
      profileId,
      programId,
      programVersionId,
      trainingLocalDate: input.trainingLocalDate,
      catalogExerciseId: input.catalogExerciseId,
      operationId,
      payloadDigest,
      firstSet: {
        reps: validated.reps,
        weightKg: validated.weightKg,
        bandNominalResistanceKg: validated.bandNominalResistanceKg,
        rir: validated.rir,
        restBeforeSeconds: input.firstSet.restBeforeSeconds ?? null,
        comment: input.firstSet.comment ?? null,
        loadAccountingOverride: override?.success ? JSON.parse(JSON.stringify(override.data)) as Prisma.InputJsonValue : null,
      },
      exercises,
    });
  }

  listHistoricalStrengthWorkouts(
    query: Partial<HistoricalWorkoutsQuery> & { profileId: number },
  ): Promise<HistoricalStrengthWorkoutDto[]> {
    return this.repo.listHistoricalStrengthWorkouts({
      profileId: requireProfileId(query.profileId),
      limit: query.limit,
      offset: query.offset,
      cursor: query.cursor,
      onlyMissingDiary: query.onlyMissingDiary,
    });
  }

  countHistoricalStrengthWorkouts(profileId: number, onlyMissingDiary = false): Promise<number> {
    return this.repo.countHistoricalStrengthWorkouts({ profileId: requireProfileId(profileId), onlyMissingDiary });
  }

  async listProgramVersions(
    programId: number,
    profileId: number,
  ): Promise<ProgramVersionSummaryDto[]> {
    const versions = await this.repo.listProgramVersions(programId, profileId);
    if (!versions) throw new ProgramNotFoundError();
    return versions;
  }

  /**
   * Retrospective backfill: create a COMPLETED diary for an existing Garmin
   * strength workout. Deliberately different from the live flow — the workout
   * link is explicit (DIRECT_BACKFILL, no fuzzy matcher), an unrelated ACTIVE
   * live session may coexist, and archived programs stay selectable.
   */
  async createSessionFromWorkout(
    input: CreateFromWorkoutInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const { session } = await this.createOrGetSessionFromWorkout(input, profileId);
    return session;
  }

  async bulkCreateSessionsFromWorkouts(
    input: BulkCreateFromWorkoutsInput,
    profileId: number,
  ): Promise<BulkCreateFromWorkoutsResult> {
    const result: BulkCreateFromWorkoutsResult = {
      sessions: [],
      createdSessionIds: [],
      existingSessionIds: [],
      rejected: [],
    };

    for (const workoutId of [...new Set(input.workoutIds)]) {
      try {
        const { session, created } = await this.createOrGetSessionFromWorkout(
          {
            workoutId,
            programId: input.programId,
            programVersionId: input.programVersionId,
          },
          profileId,
        );
        result.sessions.push(session);
        if (created) result.createdSessionIds.push(session.id);
        else result.existingSessionIds.push(session.id);
      } catch (error) {
        if (error instanceof TrainingError) {
          result.rejected.push({ workoutId, error: error.code });
          continue;
        }
        throw error;
      }
    }

    return result;
  }

  private async createOrGetSessionFromWorkout(
    input: CreateFromWorkoutInput,
    profileId: number,
  ): Promise<{ session: StrengthSessionDto; created: boolean }> {
    const workout = await this.repo.findWorkoutById(input.workoutId, profileId);
    if (!workout) throw new WorkoutNotFoundError();
    if (!isMatchableStrengthWorkoutType(workout.type)) throw new WorkoutNotEligibleError();

    // A workout links to at most one diary session; re-requesting returns it.
    if (workout.matchedDiarySession) {
      const existing = await this.repo.getSession(workout.matchedDiarySession.id, profileId);
      if (!existing) throw new WorkoutAlreadyMatchedError();
      return { session: existing, created: false };
    }

    const program = await this.repo.loadProgramVersion({
      programId: input.programId,
      programVersionId: input.programVersionId ?? null,
      profileId,
    });
    if (!program) throw new ProgramNotFoundError();
    if (!program.version || program.version.exercises.length === 0) {
      throw new ProgramVersionNotFoundError();
    }

    try {
      const created = await this.repo.createRetrospectiveSession({
        profileId,
        programId: program.id,
        programVersionId: program.version.id,
        matchedWorkoutId: workout.id,
        effectiveAccountingAt: workout.startAt,
        exercises: program.version.exercises.map((exercise) => ({
          sourceExerciseCatalogId: exercise.exerciseCatalog.id,
          snapshotExerciseName: exercise.exerciseCatalog.name,
          sortOrder: exercise.sortOrder,
          plannedSets: exercise.plannedSets,
          plannedRepsMin: exercise.plannedRepsMin,
          plannedRepsMax: exercise.plannedRepsMax,
          plannedRir: exercise.plannedRir,
          resistanceType: exercise.resistanceType as ResistanceType,
          muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(exercise.exerciseCatalog.stableKey),
          loadAccountingConfigSnapshot: persistedJson(validatedProgramSnapshot(
            exercise.loadAccountingConfigSnapshot,
            exercise.exerciseCatalog.stableKey,
          )),
        })),
      });
      // Retrospective sessions begin without a persisted accounting snapshot.
      // Materialize it before deriving the strength-energy shadow so its
      // source fingerprint and MET fallback use the same committed accounting
      // state as later edits and ordinary completed-session publication.
      await this.repo.materializeAccounting({ sessionId: created.id, profileId, mode: "ordinary" });
      const materialized = await this.repo.getSession(created.id, profileId);
      if (!materialized) throw new SessionNotFoundError();
      return { session: materialized, created: true };
    } catch (error) {
      if (isUniqueViolation(error)) throw new WorkoutAlreadyMatchedError();
      throw error;
    }
  }

  /**
   * Reassign a historical session to a different program/version.
   * Matching exercises keep their recorded sets; unmatched ones survive as
   * EXTRA. Nothing is ever deleted and the template is not modified.
   */
  async changeSessionProgram(
    sessionId: number,
    input: ChangeSessionProgramInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.findSessionForEdit(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    assertSessionEditable(session.status);
    if (session.programId === null || session.programVersionId === null) {
      throw new SetValidationError("dynamic sessions cannot be reassigned to a program");
    }

    const program = await this.repo.loadProgramVersion({
      programId: input.programId,
      programVersionId: input.programVersionId ?? null,
      profileId,
    });
    if (!program) throw new ProgramNotFoundError();
    if (!program.version) throw new ProgramVersionNotFoundError();

    if (session.programId === program.id && session.programVersionId === program.version.id) {
      return this.requireSession(sessionId, profileId);
    }

    const plan = planProgramExerciseReconcile(
      session.exercises.map((exercise) => ({
        id: exercise.id,
        sourceExerciseCatalogId: exercise.sourceExerciseCatalogId,
        snapshotExerciseName: exercise.snapshotExerciseName,
        sortOrder: exercise.sortOrder,
        plannedSets: exercise.plannedSets,
        plannedRepsMin: exercise.plannedRepsMin,
        plannedRepsMax: exercise.plannedRepsMax,
        plannedRir: exercise.plannedRir,
        resistanceType: exercise.resistanceType as ResistanceType,
        origin: exercise.origin as ExerciseOrigin,
        setCount: exercise._count.sets,
      })),
      program.version.exercises.map((exercise) => ({
        sourceExerciseCatalogId: exercise.exerciseCatalog.id,
        snapshotExerciseName: exercise.exerciseCatalog.name,
        sortOrder: exercise.sortOrder,
        plannedSets: exercise.plannedSets,
        plannedRepsMin: exercise.plannedRepsMin,
        plannedRepsMax: exercise.plannedRepsMax,
        plannedRir: exercise.plannedRir,
        resistanceType: exercise.resistanceType as ResistanceType,
        muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(exercise.exerciseCatalog.stableKey),
        loadAccountingConfigSnapshot: validatedProgramSnapshot(
          exercise.loadAccountingConfigSnapshot,
          exercise.exerciseCatalog.stableKey,
        ),
      })),
    );

    await this.repo.changeSessionProgram({
      sessionId,
      profileId,
      fromProgramId: session.programId,
      fromProgramVersionId: session.programVersionId,
      toProgramId: program.id,
      toProgramVersionId: program.version.id,
      plan,
    });

    return this.requireSession(sessionId, profileId);
  }

  async addSessionExercise(
    sessionId: number,
    input: CreateSessionExerciseInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.findSessionForEdit(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    assertSessionEditable(session.status);

    if (session.programId === null ? input.plannedSets !== 0 : input.plannedSets === 0) {
      throw new SetValidationError(
        session.programId === null
          ? "dynamic session exercises do not have planned set counts"
          : "programmed session exercises require a positive planned set count",
      );
    }

    const [catalog] = await this.repo.findCatalogByIds([input.catalogId], profileId);
    if (!catalog) throw new CatalogExerciseNotFoundError();

    const stored = catalog.currentLoadAccountingConfig?.configuration ?? null;
    let config: LoadConfigV1 | null = null;
    if (stored !== null) {
      const parsed = loadConfigV1Schema.safeParse(stored);
      if (!parsed.success || parsed.data.configVersion !== catalog.currentLoadAccountingConfig?.configVersion) {
        throw new SetValidationError("stored load accounting configuration is invalid");
      }
      config = parsed.data;
    } else {
      config = catalogLoadConfigV2ForStableKey(catalog.stableKey) ?? legacyConfigForStableKey(catalog.stableKey);
    }
    const category = catalogResistanceType(catalog.stableKey, config);
    if (input.resistanceType !== undefined && input.resistanceType !== category) {
      throw new SetValidationError("exercise resistance category must match its catalog entry");
    }
    const expectedAccountingType = category === RESISTANCE.RESISTANCE_BAND ? "band-nominal"
      : category === RESISTANCE.EXTERNAL_WEIGHT ? "external" : "bodyweight";
    if (stored === null && config?.resistanceType !== expectedAccountingType) {
      config = catalogLoadConfigV2ForStableKey(catalog.stableKey);
    }
    if (config && config.resistanceType !== expectedAccountingType) {
      throw new SetValidationError("catalog category and load accounting configuration do not match");
    }

    await this.repo.addSessionExercise({
      profileId,
      sessionId,
      sourceExerciseCatalogId: catalog.id,
      snapshotExerciseName: catalog.name,
      plannedSets: input.plannedSets,
      resistanceType: category,
      origin: EXERCISE_ORIGIN.EXTRA,
      muscleMappingSnapshot: trainingExerciseMappingSnapshotJsonV1(catalog.stableKey),
      loadAccountingConfigSnapshot: persistedJson(config),
      order: input.order,
      orderedExerciseIds: session.exercises.map((exercise) => exercise.id),
    });

    return this.requireSession(sessionId, profileId);
  }

  async updateSessionExercise(
    sessionId: number,
    exerciseId: number,
    input: UpdateSessionExerciseInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.findSessionForEdit(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    assertSessionEditable(session.status);
    if (input.plannedSets !== undefined
      && (session.programId === null ? input.plannedSets !== 0 : input.plannedSets === 0)) {
      throw new SetValidationError(
        session.programId === null
          ? "dynamic session exercises do not have planned set counts"
          : "programmed session exercises require a positive planned set count",
      );
    }

    const exercise = await this.repo.findSessionExerciseDetail(sessionId, exerciseId, profileId);
    if (!exercise) throw new SessionExerciseNotFoundError();
    if (input.resistanceType !== undefined && input.resistanceType !== exercise.resistanceType
        && !input.confirmResistanceChange) {
      throw new ResistanceChangeBlockedError();
    }

    await this.repo.updateSessionExercise({
      profileId,
      sessionId,
      exerciseId,
      plannedSets: input.plannedSets,
      expectedAccountingInputRevision: session.accountingInputRevision,
      order: input.order,
      orderedExerciseIds: session.exercises.map((item) => item.id),
    });

    return this.requireSession(sessionId, profileId);
  }

  async deleteSessionExercise(
    sessionId: number,
    exerciseId: number,
    input: DeleteSessionExerciseInput = {},
    profileId: number,
  ): Promise<StrengthSessionDto> {
    // Kept for API compatibility; confirmation never authorizes set deletion.
    void input;
    const session = await this.repo.findSessionForEdit(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    assertSessionEditable(session.status);

    const exercise = await this.repo.findSessionExerciseDetail(sessionId, exerciseId, profileId);
    if (!exercise) {
      throw new SessionExerciseNotFoundError();
    }
    // Recorded set rows are immutable history and are never cascade-deleted.
    if (exercise.sets.length > 0) throw new ExerciseHasSetsError();

    await this.repo.deleteSessionExercise({
      profileId,
      sessionId,
      exerciseId,
      orderedExerciseIds: session.exercises.map((item) => item.id),
    });

    return this.requireSession(sessionId, profileId);
  }

  async reorderSessionExercises(
    sessionId: number,
    input: ReorderSessionExercisesInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.findSessionForEdit(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    assertSessionEditable(session.status);

    const existing = session.exercises.map((exercise) => exercise.id);
    const requested = input.exerciseIds;
    const isCompletePermutation =
      requested.length === existing.length
      && new Set(requested).size === requested.length
      && requested.every((id) => existing.includes(id));
    if (!isCompletePermutation) throw new SessionExerciseNotFoundError();

    await this.repo.reorderSessionExercises({
      profileId,
      sessionId,
      orderedExerciseIds: requested,
    });

    return this.requireSession(sessionId, profileId);
  }

  async createSet(
    sessionId: number,
    exerciseId: number,
    input: CreateSetInput,
    profileId: number,
    operationId?: string,
  ): Promise<StrengthSetDto> {
    const resolvedOperationId = operationId ?? randomUUID();
    const explicitOperationId = operationId !== undefined;
    const payloadDigest = sha256Canonical({
      version: input.restBeforeSeconds === undefined ? 1 : 2,
      sessionId,
      exerciseId,
      requestedSetNumber: input.setNumber ?? null,
      reps: input.reps,
      weightKg: input.weightKg ?? null,
      bandNominalResistanceKg: input.bandNominalResistanceKg ?? null,
      rir: input.rir ?? null,
      ...(input.restBeforeSeconds === undefined ? {} : { restBeforeSeconds: input.restBeforeSeconds }),
      comment: input.comment?.trim() || null,
      completedAt: input.completedAt ?? null,
      loadAccountingOverride: input.loadAccountingOverride ?? null,
    });
    const prior = await this.repo.resolveSetCreateOperation({
      profileId, operationId: resolvedOperationId, payloadDigest, sessionId, exerciseId,
    });
    if (prior.state === "COMMITTED") return prior.set;
    if (prior.state === "TOMBSTONED") throw new SetCreateOperationTombstonedError();
    if (prior.state === "REJECTED") throw new TrainingConcurrentMutationError();
    if (prior.state === "PENDING") throw new SetCreateOperationUnresolvedError();

    const exercise = await this.repo.findSessionExercise(sessionId, exerciseId, profileId);
    if (!exercise) throw new SessionExerciseNotFoundError();
    if (
      exercise.session.status !== SESSION_STATUS.ACTIVE
      && exercise.session.status !== SESSION_STATUS.COMPLETED
      && exercise.session.status !== SESSION_STATUS.CANCELLED
    ) {
      throw new SessionNotFoundError();
    }

    const validated = validateSetFields(exercise.resistanceType as ResistanceType, {
      reps: input.reps,
      weightKg: input.weightKg ?? null,
      bandNominalResistanceKg: input.bandNominalResistanceKg ?? null,
      rir: input.rir === undefined ? null : input.rir,
    });
    if (!validated.ok) {
      if (explicitOperationId) {
        const rejection = await this.repo.rejectSetCreateOperation({
          profileId,
          operationId: resolvedOperationId,
          payloadDigest,
          sessionId,
          exerciseId,
        });
        if (rejection.state === "COMMITTED") return rejection.set;
        if (rejection.state === "TOMBSTONED") throw new SetCreateOperationTombstonedError();
        if (rejection.state === "PENDING") throw new SetCreateOperationUnresolvedError();
      }
      throw new SetValidationError(validated.message);
    }
    const override = input.loadAccountingOverride === undefined || input.loadAccountingOverride === null
      ? null
      : setExecutionOverrideWriteSchema.safeParse(input.loadAccountingOverride);
    if (override !== null && !override.success) throw new SetValidationError("invalid load accounting override");
    if (override !== null && override.success
        && !setOverrideMatchesResistanceCategory(override.data, exercise.resistanceType as ResistanceType)) {
      throw new SetValidationError("load accounting override does not match the exercise category");
    }

    try {
      const created = await this.repo.createSet({
        profileId,
        operationId: resolvedOperationId,
        payloadDigest,
        sessionId,
        sessionExerciseId: exercise.id,
        expectedSessionStatus: exercise.session.status,
        expectedEntryMode: exercise.session.entryMode,
        expectedResistanceType: exercise.resistanceType as ResistanceType,
        reps: validated.reps,
        weightKg: validated.weightKg,
        bandNominalResistanceKg: validated.bandNominalResistanceKg,
        rir: validated.rir,
        restBeforeSeconds: input.restBeforeSeconds,
        comment: input.comment === undefined ? undefined : input.comment,
        completedAt: input.completedAt
          ? new Date(input.completedAt)
          : exercise.session.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE ? null : new Date(),
        loadAccountingOverride: override === null ? null : JSON.parse(JSON.stringify(override.data)) as Prisma.InputJsonValue,
      });
      if (created === null) throw new SetCreateOperationTombstonedError();
      if ("state" in created) throw new TrainingConcurrentMutationError();
      return created;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const resolved = await this.repo.resolveSetCreateOperation({
          profileId, operationId: resolvedOperationId, payloadDigest, sessionId, exerciseId,
        });
        if (resolved.state === "COMMITTED") return resolved.set;
        if (resolved.state === "TOMBSTONED") throw new SetCreateOperationTombstonedError();
        if (resolved.state === "REJECTED") throw new TrainingConcurrentMutationError();
        if (resolved.state === "PENDING") throw new SetCreateOperationUnresolvedError();
        throw new SetValidationError("setNumber already exists for this exercise");
      }
      throw error;
    }
  }

  async updateSet(
    sessionId: number,
    setId: number,
    input: UpdateSetInput,
    profileId: number,
  ): Promise<StrengthSetDto> {
    const existing = await this.repo.findSetForSession(setId, sessionId, profileId);
    if (!existing) throw new SetNotFoundError();
    if (
      existing.sessionExercise.session.status !== SESSION_STATUS.ACTIVE
      && existing.sessionExercise.session.status !== SESSION_STATUS.COMPLETED
      && existing.sessionExercise.session.status !== SESSION_STATUS.CANCELLED
    ) {
      throw new SessionNotFoundError();
    }

    const nextReps = input.reps ?? existing.reps;
    const nextWeight =
      input.weightKg !== undefined
        ? input.weightKg
        : existing.weightKg === null
          ? null
          : existing.weightKg.toNumber();
    const nextBand =
      input.bandNominalResistanceKg !== undefined
        ? input.bandNominalResistanceKg
        : existing.bandNominalResistanceKg === null
          ? null
          : existing.bandNominalResistanceKg.toNumber();
    const nextRir = input.rir !== undefined ? input.rir : existing.rir;

    const validated = validateSetFields(
      existing.sessionExercise.resistanceType as ResistanceType,
      {
        reps: nextReps,
        weightKg: nextWeight,
        bandNominalResistanceKg: nextBand,
        rir: nextRir,
      },
    );
    if (!validated.ok) throw new SetValidationError(validated.message);
    const override = input.loadAccountingOverride === undefined
      ? undefined
      : input.loadAccountingOverride === null
        ? null
        : setExecutionOverrideWriteSchema.safeParse(input.loadAccountingOverride);
    if (override !== undefined && override !== null && !override.success) {
      throw new SetValidationError("invalid load accounting override");
    }
    if (override !== undefined && override !== null && override.success
        && !setOverrideMatchesResistanceCategory(override.data, existing.sessionExercise.resistanceType as ResistanceType)) {
      throw new SetValidationError("load accounting override does not match the exercise category");
    }

    const updated = await this.repo.updateSet({
      setId,
      sessionId,
      profileId,
      ...(input.reps === undefined ? {} : { reps: validated.reps }),
      ...(input.weightKg === undefined ? {} : { weightKg: validated.weightKg }),
      ...(input.bandNominalResistanceKg === undefined
        ? {}
        : { bandNominalResistanceKg: validated.bandNominalResistanceKg }),
      ...(input.rir === undefined ? {} : { rir: validated.rir }),
      ...(input.restBeforeSeconds === undefined ? {} : { restBeforeSeconds: input.restBeforeSeconds }),
      comment: input.comment,
      completedAt:
        input.completedAt === undefined
          ? undefined
          : input.completedAt === null
            ? null
            : new Date(input.completedAt),
      loadAccountingOverride: override === undefined || override === null
        ? override
        : JSON.parse(JSON.stringify(override.data)) as Prisma.InputJsonValue,
    });
    if (!updated) throw new SetNotFoundError();
    return updated;
  }

  async deleteSet(
    sessionId: number,
    setId: number,
    profileId: number,
  ): Promise<{ deleted: true }> {
    const existing = await this.repo.findSetForSession(setId, sessionId, profileId);
    if (!existing) {
      const session = await this.repo.getSession(sessionId, profileId);
      if (!session) throw new SessionNotFoundError();
      if (session.status !== SESSION_STATUS.COMPLETED) throw new SetNotFoundError();
      throw new SetNotFoundError();
    }
    if (
      existing.sessionExercise.session.status !== SESSION_STATUS.ACTIVE
      && existing.sessionExercise.session.status !== SESSION_STATUS.COMPLETED
      && existing.sessionExercise.session.status !== SESSION_STATUS.CANCELLED
    ) {
      throw new SessionNotFoundError();
    }
    await this.repo.deleteSet(setId, sessionId, profileId);
    return { deleted: true };
  }

  async getExerciseHistory(
    sessionId: number,
    exerciseId: number,
    profileId: number,
  ) {
    const exercise = await this.repo.findSessionExercise(sessionId, exerciseId, profileId);
    if (!exercise) throw new SessionExerciseNotFoundError();
    return this.repo.listExerciseHistory({
      profileId,
      excludeSessionId: sessionId,
      catalogId: exercise.sourceExerciseCatalogId,
      snapshotExerciseName: exercise.snapshotExerciseName,
    });
  }

  async finishSession(
    sessionId: number,
    profileId: number,
  ): Promise<StrengthSessionDto | null> {
    let session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    if (session.entryMode === ENTRY_MODE.MANUAL_RETROSPECTIVE) return session;

    if (session.status === SESSION_STATUS.ACTIVE
        && session.exercises.every((exercise) => exercise.sets.length === 0)) {
      const emptyDeletion = await this.repo.deleteDiarySession(sessionId, profileId, { onlyIfEmptyActiveLive: true });
      if (emptyDeletion.deleted) return null;
      session = await this.repo.getSession(sessionId, profileId);
      if (!session) throw new SessionNotFoundError();
      if (session.status === SESSION_STATUS.ACTIVE
          && session.exercises.every((exercise) => exercise.sets.length === 0)) {
        // A still-pending create operation is not an empty session. Let the
        // client retry after the existing idempotent write resolves.
        throw new SetCreateOperationUnresolvedError();
      }
    }

    if (session.status === SESSION_STATUS.COMPLETED) {
      // Idempotent finish: re-run matcher only while still PENDING/AUTO-eligible.
      // Retrospective sessions are already linked and never re-matched.
      if (
        session.matchStatus === MATCH_STATUS.PENDING
        && session.matchMethod !== MATCH_METHOD.MANUAL
        && session.entryMode !== ENTRY_MODE.RETROSPECTIVE
      ) {
        await this.tryAutoMatchSession(sessionId, profileId);
      }
      await this.repo.materializeAccounting({ sessionId, profileId, mode: "ordinary" });
      const refreshed = await this.repo.getSession(sessionId, profileId);
      if (!refreshed) throw new SessionNotFoundError();
      return refreshed;
    }

    if (session.status !== SESSION_STATUS.ACTIVE) {
      throw new SessionNotFoundError();
    }

    await this.repo.materializeAccounting({
      sessionId,
      profileId,
      mode: "ordinary",
      idempotencyKey: `finish:${sessionId}:${session.updatedAt}`,
      finalizeAt: new Date(),
    });
    await this.tryAutoMatchSession(sessionId, profileId);
    await this.repo.materializeAccounting({ sessionId, profileId, mode: "ordinary" });
    const refreshed = await this.repo.getSession(sessionId, profileId);
    if (!refreshed) throw new SessionNotFoundError();
    return refreshed;
  }

  async cancelSession(
    sessionId: number,
    profileId: number,
  ): Promise<StrengthSessionDto | null> {
    let session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    if (session.status === SESSION_STATUS.CANCELLED) return session;
    if (session.status !== SESSION_STATUS.ACTIVE) {
      throw new SessionNotFoundError();
    }
    if (session.entryMode === ENTRY_MODE.LIVE && session.exercises.every((exercise) => exercise.sets.length === 0)) {
      const deleted = await this.repo.deleteDiarySession(sessionId, profileId, { onlyIfEmptyActiveLive: true });
      if (deleted.deleted) return null;
      session = await this.repo.getSession(sessionId, profileId);
      if (!session) return null;
      if (session.status === SESSION_STATUS.ACTIVE
          && session.entryMode === ENTRY_MODE.LIVE
          && session.exercises.every((exercise) => exercise.sets.length === 0)) {
        // A pending set operation may still commit. Keep the session so its
        // operation can be reconciled instead of leaving an empty history row.
        throw new SetCreateOperationUnresolvedError();
      }
      if (session.status === SESSION_STATUS.CANCELLED) return session;
      if (session.status !== SESSION_STATUS.ACTIVE) throw new SessionNotFoundError();
    }
    await this.repo.markSessionCancelled(sessionId, new Date(), profileId);
    const refreshed = await this.repo.getSession(sessionId, profileId);
    if (!refreshed) throw new SessionNotFoundError();
    return refreshed;
  }

  /**
   * Delete a completed/cancelled diary entry. Garmin Workout rows are never
   * deleted — the user can recreate a retrospective link later.
   */
  async deleteDiarySession(
    sessionId: number,
    profileId: number,
  ): Promise<{ matchedWorkoutId: number | null }> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    if (session.status === SESSION_STATUS.ACTIVE) {
      throw new SessionNotEditableError();
    }
    const matchedWorkoutId = session.matchedWorkoutId;
    await this.repo.deleteDiarySession(sessionId, profileId);
    return { matchedWorkoutId };
  }

  listRecentSessions(options: { limit?: number; offset?: number; profileId: number }) {
    return this.repo.listRecentSessions(options);
  }

  countRecentSessions(profileId: number) {
    return this.repo.countRecentSessions(profileId);
  }

  listMatchAttention(options: { limit?: number; offset?: number; profileId: number }) {
    return this.repo.listMatchAttention({
      profileId: requireProfileId(options.profileId),
      limit: options.limit,
      offset: options.offset,
      longPendingBefore: new Date(Date.now() - MATCH_THRESHOLDS.longPendingMs),
    });
  }

  countMatchAttention(profileId: number) {
    return this.repo.countMatchAttention({
      profileId,
      longPendingBefore: new Date(Date.now() - MATCH_THRESHOLDS.longPendingMs),
    });
  }

  /** Finalize old Garmin waits through the same fenced write path as a manual no-match. */
  async expirePendingMatchWaits(
    profileId: number,
    now = new Date(),
    timeoutMs: number = MATCH_THRESHOLDS.pendingMatchTimeoutMs,
  ): Promise<number> {
    profileId = requireProfileId(profileId);
    const before = new Date(now.getTime() - timeoutMs);
    const sessionIds = await this.repo.listExpiredPendingMatchSessionIds(profileId, before);
    let expired = 0;
    for (const sessionId of sessionIds) {
      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: MATCH_METHOD.AUTO,
          matchedWorkoutId: null,
          matchedAt: now,
          expectedCurrentMatch: {
            matchStatus: MATCH_STATUS.PENDING,
            matchMethod: null,
            matchedWorkoutId: null,
          },
          pendingMatchExpiryBefore: before,
        });
        await this.repo.materializeAccounting({ sessionId, profileId, mode: "ordinary" });
        expired += 1;
      } catch (error) {
        // A late Garmin match or user action won the profile-locked race.
        if (error instanceof TrainingConcurrentMutationError) continue;
        throw error;
      }
    }
    return expired;
  }

  /**
   * The watch switch was turned off: stop waiting for a device on every finished
   * session that is still waiting, exactly like the 24-hour timeout does.
   */
  async settleAllPendingMatchWaits(profileId: number): Promise<number> {
    let settled = 0;
    for (let round = 0; round < 20; round += 1) {
      const count = await this.expirePendingMatchWaits(profileId, new Date(), 0);
      settled += count;
      if (count === 0) break;
    }
    return settled;
  }

  async listMatchCandidates(
    sessionId: number,
    profileId: number,
  ): Promise<MatchCandidateDto[]> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    // Retrospective sessions have no live interval to search around; their
    // workout link is chosen explicitly, so there are no fuzzy candidates.
    if (session.webStartedAt === null) return [];
    const startAt = new Date(session.webStartedAt);
    const endAt = new Date(session.webEndedAt ?? session.webStartedAt);
    const rows = await this.repo.findWorkoutsNearInterval({
      profileId,
      startAt,
      endAt,
      padMs: MATCH_THRESHOLDS.maxStartDeltaMs,
    });
    return this.repo
      .toMatchCandidateDtos(rows, sessionId)
      .filter((candidate) => isMatchableStrengthWorkoutType(candidate.type))
      .filter((candidate) => candidate.id !== session.matchedWorkoutId)
      .filter((candidate) => !candidate.alreadyMatched);
  }

  async manualMatch(
    sessionId: number,
    input: ManualMatchInput,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    if (session.status !== SESSION_STATUS.COMPLETED) {
      throw new SessionNotFoundError();
    }
    if ("action" in input) {
      if (input.action !== "resume-pending"
          || session.entryMode !== ENTRY_MODE.LIVE
          || session.matchStatus !== MATCH_STATUS.UNMATCHED
          || session.matchMethod !== MATCH_METHOD.MANUAL
          || session.matchedWorkoutId !== null) {
        throw new SessionNotEditableError();
      }
      await this.repo.applyMatchResult({
        profileId,
        sessionId,
        matchStatus: MATCH_STATUS.PENDING,
        matchMethod: null,
        matchedWorkoutId: null,
        matchedAt: null,
        expectedCurrentMatch: {
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: MATCH_METHOD.MANUAL,
          matchedWorkoutId: null,
        },
      });
    } else if (input.workoutId === null) {
      await this.repo.applyMatchResult({
        profileId,
        sessionId,
        matchStatus: MATCH_STATUS.UNMATCHED,
        matchMethod: MATCH_METHOD.MANUAL,
        matchedWorkoutId: null,
        matchedAt: new Date(),
      });
    } else {
      const workout = await this.repo.findWorkoutById(input.workoutId, profileId);
      if (!workout) throw new WorkoutNotEligibleError("workout not found");
      if (!isMatchableStrengthWorkoutType(workout.type)) {
        throw new WorkoutNotEligibleError();
      }
      if (workout.matchedDiarySession && workout.matchedDiarySession.id !== sessionId) {
        throw new WorkoutAlreadyMatchedError();
      }

      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.MATCHED,
          matchMethod: MATCH_METHOD.MANUAL,
          matchedWorkoutId: workout.id,
          matchedAt: new Date(),
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new WorkoutAlreadyMatchedError();
        throw error;
      }
    }

    await this.repo.materializeAccounting({ sessionId, profileId, mode: "ordinary" });
    const refreshed = await this.repo.getSession(sessionId, profileId);
    if (!refreshed) throw new SessionNotFoundError();
    return refreshed;
  }

  /**
   * After health sync for a calendar day, attempt auto-match for overlapping
   * completed PENDING sessions. Skips MANUAL sticky matches. Failures are
   * caller-owned (service throws; health sync should catch/log).
   */
  async afterHealthSyncMatch(
    date: string,
    options: { profileId: number; timezone?: string },
  ): Promise<boolean> {
    const profileId = requireProfileId(options.profileId);
    const timezone = options.timezone ?? DEFAULT_TIME_ZONE;
    const windowStart = localDateTimeToInstant(date, "00:00", timezone);
    const nextDay = new Date(windowStart.getTime() + 24 * 60 * 60_000);
    // Inclusive local day: [00:00, next 00:00)
    const windowEnd = nextDay;
    const sessions = await this.repo.findPendingCompletedSessionsOverlapping({
      profileId,
      windowStart,
      windowEnd,
    });

    for (const session of sessions) {
      if (session.matchMethod === MATCH_METHOD.MANUAL) continue;
      if (session.matchMethod === MATCH_METHOD.DIRECT_BACKFILL) continue;
      if (session.entryMode === ENTRY_MODE.RETROSPECTIVE) continue;
      if (session.webStartedAt === null) continue;
      await this.tryAutoMatchSession(session.id, profileId, "health-fast");
    }
    // applyMatchResult writes Training invalidation and its durable debounce
    // job atomically. Dependent shadows belong to that job, never this Health
    // request/worker callback.
    return true;
  }

  private async tryAutoMatchSession(
    sessionId: number,
    profileId: number,
    deadlineMode: TrainingRefreshDeadlineMode = "training-debounce",
  ): Promise<void> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) return;
    if (autoMatchExclusionReason(session) !== null) return;
    if (!await this.repo.isWatchMatchingEnabled(profileId)) {
      // Watch matching is switched off: nothing to wait for, the diary stands alone.
      if (session.matchStatus === MATCH_STATUS.PENDING && session.matchedWorkoutId == null && session.matchMethod === null) {
        try {
          await this.repo.applyMatchResult({
            profileId,
            sessionId,
            matchStatus: MATCH_STATUS.UNMATCHED,
            matchMethod: MATCH_METHOD.AUTO,
            matchedWorkoutId: null,
            matchedAt: new Date(),
            expectedCurrentMatch: { matchStatus: MATCH_STATUS.PENDING, matchMethod: null, matchedWorkoutId: null },
            deadlineMode,
          });
        } catch (error) {
          if (!(error instanceof TrainingConcurrentMutationError)) throw error;
        }
      }
      return;
    }
    // The eligibility rule above excludes a missing live start; this narrows the type for the interval.
    if (session.webStartedAt === null) return;

    const startAt = new Date(session.webStartedAt);
    const endAt = session.webEndedAt ? new Date(session.webEndedAt) : startAt;
    if (!(endAt > startAt)) return;

    const rows = await this.repo.findWorkoutsNearInterval({
      profileId,
      startAt,
      endAt,
      padMs: MATCH_THRESHOLDS.maxStartDeltaMs,
    });

    const result = matchDiaryToWorkouts(
      { startAt, endAt },
      rows.map((row) => ({
        id: row.id,
        type: row.type,
        startAt: row.startAt,
        endAt: row.endAt,
        alreadyMatched:
          row.matchedDiarySession != null && row.matchedDiarySession.id !== sessionId,
      })),
    );

    if (result.kind === "MATCH" && result.workoutId != null) {
      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.MATCHED,
          matchMethod: MATCH_METHOD.AUTO,
          matchedWorkoutId: result.workoutId,
          matchedAt: new Date(),
          expectedCurrentMatch: {
            matchStatus: session.matchStatus,
            matchMethod: session.matchMethod,
            matchedWorkoutId: session.matchedWorkoutId,
          },
          deadlineMode,
        });
      } catch (error) {
        if (error instanceof TrainingConcurrentMutationError) return;
        if (isUniqueViolation(error)) {
          try {
            await this.repo.applyMatchResult({
              profileId,
              sessionId,
              matchStatus: MATCH_STATUS.AMBIGUOUS,
              matchMethod: null,
              matchedWorkoutId: null,
              matchedAt: null,
              expectedCurrentMatch: {
                matchStatus: session.matchStatus,
                matchMethod: session.matchMethod,
                matchedWorkoutId: session.matchedWorkoutId,
              },
              deadlineMode,
            });
          } catch (raceError) {
            if (!(raceError instanceof TrainingConcurrentMutationError)) throw raceError;
          }
          return;
        }
        throw error;
      }
      return;
    }

    if (result.kind === "AMBIGUOUS") {
      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.AMBIGUOUS,
          matchMethod: null,
          matchedWorkoutId: null,
          matchedAt: null,
          expectedCurrentMatch: {
            matchStatus: session.matchStatus,
            matchMethod: session.matchMethod,
            matchedWorkoutId: session.matchedWorkoutId,
          },
          deadlineMode,
        });
      } catch (error) {
        if (!(error instanceof TrainingConcurrentMutationError)) throw error;
      }
      return;
    }

    // Keep the delayed-sync window open; the server worker closes it after 24 hours.
    if (session.matchStatus !== MATCH_STATUS.PENDING || session.matchedWorkoutId != null) {
      try {
        await this.repo.applyMatchResult({
          profileId,
          sessionId,
          matchStatus: MATCH_STATUS.PENDING,
          matchMethod: null,
          matchedWorkoutId: null,
          matchedAt: null,
          expectedCurrentMatch: {
            matchStatus: session.matchStatus,
            matchMethod: session.matchMethod,
            matchedWorkoutId: session.matchedWorkoutId,
          },
          deadlineMode,
        });
      } catch (error) {
        if (!(error instanceof TrainingConcurrentMutationError)) throw error;
      }
    }
  }

  private async requireSession(
    sessionId: number,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    return session;
  }

  /**
   * Editing sets on a terminal diary session rewrites history, so bump the
   * durable revision for future rebuild fingerprints. Live ACTIVE logging does not.
   */
  private async snapshotProgramExerciseConfigs(
    exercises: OrderedProgramExerciseWrite[],
    profileId: number,
    options: { ignoreLegacyResistanceType?: boolean } = {},
  ): Promise<OrderedProgramExerciseWrite[]> {
    const unique = [...new Set(exercises.map((exercise) => exercise.exerciseCatalogId))];
    const found = await this.repo.findCatalogByIds(unique, profileId);
    if (found.length !== unique.length) throw new CatalogExerciseNotFoundError();
    const byId = new Map(found.map((catalog) => [catalog.id, catalog]));
    return exercises.map((exercise) => {
      const catalog = byId.get(exercise.exerciseCatalogId);
      if (!catalog) throw new CatalogExerciseNotFoundError();
      const stored = catalog.currentLoadAccountingConfig?.configuration ?? null;
      let config: LoadConfigV1 | null;
      if (stored !== null) {
        const parsed = loadConfigV1Schema.safeParse(stored);
        if (!parsed.success
            || parsed.data.configVersion !== catalog.currentLoadAccountingConfig?.configVersion) {
          throw new SetValidationError("stored load accounting configuration is invalid");
        }
        config = parsed.data;
      } else {
        config = catalogLoadConfigV2ForStableKey(catalog.stableKey) ?? legacyConfigForStableKey(catalog.stableKey);
      }
      const resistanceType = catalogResistanceType(catalog.stableKey, config);
      if (!options.ignoreLegacyResistanceType
          && exercise.resistanceType !== undefined
          && exercise.resistanceType !== resistanceType) {
        throw new SetValidationError("exercise resistance category must match its catalog entry");
      }
      const expectedAccountingType = resistanceType === RESISTANCE.RESISTANCE_BAND ? "band-nominal"
        : resistanceType === RESISTANCE.EXTERNAL_WEIGHT ? "external" : "bodyweight";
      if (stored === null && config?.resistanceType !== expectedAccountingType) {
        config = catalogLoadConfigV2ForStableKey(catalog.stableKey);
      }
      if (config && config.resistanceType !== expectedAccountingType) {
        throw new SetValidationError("catalog category and load accounting configuration do not match");
      }
      return {
        ...exercise,
        resistanceType,
        loadAccountingConfigSnapshot: persistedJson(config),
      };
    });
  }
}

export const trainingService = new TrainingService(prisma, trainingRepository);
