import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { isUniqueViolation } from "@/lib/db/unique-violation";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { isValidTimeZone } from "@/model/time-zone";
import {
  ENTRY_MODE,
  EXERCISE_ORIGIN,
  MATCH_METHOD,
  MATCH_STATUS,
  RESISTANCE,
  SESSION_STATUS,
  type ExerciseOrigin,
  type ResistanceType,
  type SessionIntent,
} from "./training.constants";
import {
  ActiveSessionExistsError,
  CatalogExerciseNotFoundError,
  ProgramArchivedError,
  ProgramNotFoundError,
  ProgramVersionNotFoundError,
  SessionNotEditableError,
  SessionNotFoundError,
  SetCreateOperationUnresolvedError,
  SetValidationError,
  TrainingError,
  WorkoutAlreadyMatchedError,
  WorkoutNotEligibleError,
  WorkoutNotFoundError,
} from "./training.errors";
import { isMatchableStrengthWorkoutType } from "./training.matcher";
import { withSessionsOfSameTime } from "./late-watch-match";
import { normalizeProgramExercises, type ProgramExerciseDraft } from "./program-exercise-draft";
import { trainingExerciseMappingSnapshotJsonV1 } from "./exercise-mapping-snapshot";
import { TrainingRepository, StaleAccountingCandidateError, trainingRepository } from "./training.repository";
import type { OrderedProgramExerciseWrite } from "./training-program.repository";
import {
  type BulkCreateFromWorkoutsInput,
  type CreateManualRetrospectiveInput,
  type CreateFromWorkoutInput,
  type CreateProgramInput,
  type HistoricalWorkoutsQuery,
  type UpdateProgramInput,
  type UpdateCatalogLoadAccountingConfigInput,
  setExecutionOverrideWriteSchema,
  setOverrideMatchesResistanceCategory,
} from "./training.schema";
import { validateSetFields } from "./training.set-validation";
import {
  LEGACY_LOAD_INTERPRETATION_V1,
  catalogLoadConfigV2ForStableKey,
  loadConfigV1Schema,
  type LoadConfigV1,
} from "./load-accounting-v1";
import { sha256Canonical } from "./persisted-load-accounting-v1";
import type {
  HistoricalStrengthWorkoutDto,
  ProgramVersionSummaryDto,
  StrengthSessionDto,
  StrengthSetDto,
  TrainingProgramDto,
} from "./training.types";
import {
  stableJson,
  persistedJson,
  legacyConfigForStableKey,
  catalogResistanceType,
  validatedProgramSnapshot,
} from "./exercise-load-snapshot";
import { TrainingMatchService } from "./training-match.service";
import { TrainingSessionExerciseService } from "./training-session-exercise.service";
import { TrainingSetService } from "./training-set.service";

export { enqueueHealthStrengthRefreshForTraining } from "./health-strength-refresh";

export type BulkCreateFromWorkoutsResult = {
  sessions: StrengthSessionDto[];
  createdSessionIds: number[];
  existingSessionIds: number[];
  rejected: Array<{ workoutId: number; error: string }>;
};

export class TrainingService {
  private readonly matching: TrainingMatchService;
  private readonly sessionExercises: TrainingSessionExerciseService;
  private readonly sets: TrainingSetService;

  constructor(
    private readonly db: PrismaClient = prisma,
    private readonly repo: TrainingRepository = new TrainingRepository(db),
  ) {
    this.matching = new TrainingMatchService(db, repo);
    this.sessionExercises = new TrainingSessionExerciseService(repo);
    this.sets = new TrainingSetService(repo);
  }

  getSetCreateOperation(...args: Parameters<TrainingSetService["getSetCreateOperation"]>) {
    return this.sets.getSetCreateOperation(...args);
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
      ordered = await this.snapshotProgramExerciseConfigs(
        normalizeProgramExercises(input.exercises),
        profileId,
        { ignoreLegacyResistanceType: true },
      );
    }

    // Program edits always create a new version; never mutate old version exercises.
    const updated = await this.repo.updateProgramWithNewVersion({
      programId,
      profileId,
      name: input.name,
      exercises: ordered,
      baseVersionId: input.baseVersionId,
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

  getSetForSession(...args: Parameters<TrainingSetService["getSetForSession"]>) {
    return this.sets.getSetForSession(...args);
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
    return withSessionsOfSameTime(this.db, query.profileId, this.repo.listHistoricalStrengthWorkouts({
      profileId: requireProfileId(query.profileId),
      limit: query.limit,
      offset: query.offset,
      cursor: query.cursor,
      onlyMissingDiary: query.onlyMissingDiary,
    }));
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

  changeSessionProgram(...args: Parameters<TrainingSessionExerciseService["changeSessionProgram"]>) {
    return this.sessionExercises.changeSessionProgram(...args);
  }

  addSessionExercise(...args: Parameters<TrainingSessionExerciseService["addSessionExercise"]>) {
    return this.sessionExercises.addSessionExercise(...args);
  }

  updateSessionExercise(...args: Parameters<TrainingSessionExerciseService["updateSessionExercise"]>) {
    return this.sessionExercises.updateSessionExercise(...args);
  }

  deleteSessionExercise(...args: Parameters<TrainingSessionExerciseService["deleteSessionExercise"]>) {
    return this.sessionExercises.deleteSessionExercise(...args);
  }

  reorderSessionExercises(...args: Parameters<TrainingSessionExerciseService["reorderSessionExercises"]>) {
    return this.sessionExercises.reorderSessionExercises(...args);
  }

  createSet(...args: Parameters<TrainingSetService["createSet"]>) {
    return this.sets.createSet(...args);
  }

  updateSet(...args: Parameters<TrainingSetService["updateSet"]>) {
    return this.sets.updateSet(...args);
  }

  deleteSet(...args: Parameters<TrainingSetService["deleteSet"]>) {
    return this.sets.deleteSet(...args);
  }

  getExerciseHistory(...args: Parameters<TrainingSetService["getExerciseHistory"]>) {
    return this.sets.getExerciseHistory(...args);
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
        await this.matching.tryAutoMatchSession(sessionId, profileId);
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
    await this.matching.tryAutoMatchSession(sessionId, profileId);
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

  listMatchAttention(...args: Parameters<TrainingMatchService["listMatchAttention"]>) {
    return this.matching.listMatchAttention(...args);
  }

  countMatchAttention(...args: Parameters<TrainingMatchService["countMatchAttention"]>) {
    return this.matching.countMatchAttention(...args);
  }

  expirePendingMatchWaits(...args: Parameters<TrainingMatchService["expirePendingMatchWaits"]>) {
    return this.matching.expirePendingMatchWaits(...args);
  }

  listMatchCandidates(...args: Parameters<TrainingMatchService["listMatchCandidates"]>) {
    return this.matching.listMatchCandidates(...args);
  }

  manualMatch(...args: Parameters<TrainingMatchService["manualMatch"]>) {
    return this.matching.manualMatch(...args);
  }

  afterHealthSyncMatch(...args: Parameters<TrainingMatchService["afterHealthSyncMatch"]>) {
    return this.matching.afterHealthSyncMatch(...args);
  }

  matchLateWatchWorkout(...args: Parameters<TrainingMatchService["matchLateWatchWorkout"]>) {
    return this.matching.matchLateWatchWorkout(...args);
  }

  /**
   * Editing sets on a terminal diary session rewrites history, so bump the
   * durable revision for future rebuild fingerprints. Live ACTIVE logging does not.
   */
  private async snapshotProgramExerciseConfigs(
    exercises: ProgramExerciseDraft[],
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
