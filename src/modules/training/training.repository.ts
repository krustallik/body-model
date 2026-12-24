import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import {
  ENTRY_MODE,
  EXERCISE_ORIGIN,
  MATCH_METHOD,
  MATCH_STATUS,
  SESSION_STATUS,
  TRAINING_LIMITS,
  type EntryMode,
  type ExerciseOrigin,
  type MatchMethod,
  type MatchStatus,
  type ResistanceType,
  type SessionIntent,
  type SessionStatus,
} from "./training.constants";
import { nullableJsonInput, TrainingProgramRepository } from "./training-program.repository";
import {
  SetCreateOperationConflictError,
  SetCreateOperationTombstonedError,
  SetCreateOperationUnresolvedError,
  SessionExerciseNotFoundError,
  TrainingConcurrentMutationError,
} from "./training.errors";
import { invalidateActiveEnergySourcesInTransactionV1 } from "@/modules/activity/active-energy-invalidation";
import { lockProfileLifecycle } from "@/modules/model-episodes/profile-lifecycle";
import { evaluateSessionInactivity, latestRecordedSetAt, TRAINING_INACTIVITY_TIMEOUT_MS } from "./session-inactivity";
import {
  enqueueTrainingSourceChangeInTransaction,
  readTrainingRefreshVisibilityFence,
  type TrainingSourceChangeEvidence,
} from "./training-refresh-queue";
import type {
  StrengthSessionDto,
  StrengthSessionSummaryDto,
  StrengthSetDto,
} from "./training.types";
import { bumpAccountingInputRevision, blockCompletedStrengthUnifiedInTransaction } from "./session-source-change";
import { setSelect, sessionDetailSelect, sessionSummarySelect, toSetDto, toSessionSummaryDto } from "./session-records";
import { toSessionDtoWithHistoricalMass, hideSessionDerivedResultsWhileTrainingRefreshIsPending } from "./session-energy-reader";
import { TrainingCatalogRepository } from "./training-catalog.repository";
import { TrainingAccountingRepository } from "./training-accounting.repository";
import { TrainingSetRepository } from "./training-set.repository";
import { TrainingSessionExerciseRepository } from "./training-session-exercise.repository";
import { TrainingMatchRepository } from "./training-match.repository";

export { StaleAccountingCandidateError } from "./training-accounting.repository";
export { trainingChildDeletionPublicationSourceKey } from "./session-source-change";

export class TrainingRepository {
  private readonly programs: TrainingProgramRepository;
  private readonly catalog: TrainingCatalogRepository;
  private readonly accounting: TrainingAccountingRepository;
  private readonly sets: TrainingSetRepository;
  private readonly sessionExercises: TrainingSessionExerciseRepository;
  private readonly matches: TrainingMatchRepository;

  constructor(private readonly db: PrismaClient = prisma) {
    this.programs = new TrainingProgramRepository(db);
    this.catalog = new TrainingCatalogRepository(db);
    this.accounting = new TrainingAccountingRepository(db);
    this.sets = new TrainingSetRepository(db);
    this.sessionExercises = new TrainingSessionExerciseRepository(db);
    this.matches = new TrainingMatchRepository(db);
  }

  listPrograms(...args: Parameters<TrainingProgramRepository["listPrograms"]>) {
    return this.programs.listPrograms(...args);
  }

  getProgram(...args: Parameters<TrainingProgramRepository["getProgram"]>) {
    return this.programs.getProgram(...args);
  }

  createProgramWithVersion(...args: Parameters<TrainingProgramRepository["createProgramWithVersion"]>) {
    return this.programs.createProgramWithVersion(...args);
  }

  updateProgramWithNewVersion(...args: Parameters<TrainingProgramRepository["updateProgramWithNewVersion"]>) {
    return this.programs.updateProgramWithNewVersion(...args);
  }

  archiveProgram(...args: Parameters<TrainingProgramRepository["archiveProgram"]>) {
    return this.programs.archiveProgram(...args);
  }

  listProgramVersions(...args: Parameters<TrainingProgramRepository["listProgramVersions"]>) {
    return this.programs.listProgramVersions(...args);
  }

  listCatalog(...args: Parameters<TrainingCatalogRepository["listCatalog"]>) {
    return this.catalog.listCatalog(...args);
  }

  ensureCanonicalExerciseCatalog(...args: Parameters<TrainingCatalogRepository["ensureCanonicalExerciseCatalog"]>) {
    return this.catalog.ensureCanonicalExerciseCatalog(...args);
  }

  findCatalogByIds(...args: Parameters<TrainingCatalogRepository["findCatalogByIds"]>) {
    return this.catalog.findCatalogByIds(...args);
  }

  setCatalogLoadAccountingConfig(...args: Parameters<TrainingCatalogRepository["setCatalogLoadAccountingConfig"]>) {
    return this.catalog.setCatalogLoadAccountingConfig(...args);
  }

  async getActiveSession(profileId: number): Promise<StrengthSessionDto | null> {
    profileId = requireProfileId(profileId);
    const trainingFence = await readTrainingRefreshVisibilityFence(this.db, profileId);
    const row = await this.db.strengthDiarySession.findFirst({
      where: { profileId, status: SESSION_STATUS.ACTIVE },
      select: sessionDetailSelect,
    });
    if (!row) return null;
    const session = await toSessionDtoWithHistoricalMass(this.db, row);
    return hideSessionDerivedResultsWhileTrainingRefreshIsPending(this.db, profileId, trainingFence, session);
  }

  async finishInactiveSessions(input: { profileId: number; now?: Date }): Promise<Array<
    | { id: number; action: "finish"; endAt: Date; lastSetAt: Date }
    | { id: number; action: "delete-empty" }
  >> {
    const profileId = requireProfileId(input.profileId);
    const now = input.now ?? new Date();
    const rows = (await this.db.strengthDiarySession.findMany({
      where: { profileId, status: SESSION_STATUS.ACTIVE },
      select: {
        id: true,
        entryMode: true,
        webStartedAt: true,
        createdAt: true,
        exercises: { select: { sets: { select: { completedAt: true, createdAt: true } } } },
      },
    })) ?? [];
    const expired: Array<
      | { id: number; action: "finish"; endAt: Date; lastSetAt: Date }
      | { id: number; action: "delete-empty" }
    > = [];
    for (const row of rows) {
      if (row.entryMode !== ENTRY_MODE.LIVE) continue;
      const sets = row.exercises.flatMap((exercise) => exercise.sets);
      const lastSetAt = latestRecordedSetAt(sets);
      const decision = evaluateSessionInactivity({
        status: SESSION_STATUS.ACTIVE,
        lastSetAt,
        startedAt: row.webStartedAt ?? row.createdAt,
        now,
      });
      if (decision.action === "finish") {
        expired.push({ id: row.id, action: decision.action, endAt: decision.endAt, lastSetAt: decision.lastSetAt });
      } else if (decision.action === "delete-empty") {
        expired.push({ id: row.id, action: decision.action });
      }
    }
    return expired;
  }

  /** Profiles with at least one LIVE session whose inactivity deadline has passed. */
  async listProfilesWithExpiredLiveSessions(now = new Date()): Promise<number[]> {
    const rows = await this.db.$queryRaw<Array<{ profileId: number }>>`
      SELECT DISTINCT session."profileId"
      FROM "StrengthDiarySession" AS session
      LEFT JOIN "StrengthSessionExercise" AS exercise
        ON exercise."sessionId" = session."id" AND exercise."profileId" = session."profileId"
      LEFT JOIN "StrengthSet" AS set
        ON set."sessionExerciseId" = exercise."id"
      WHERE session."status" = 'ACTIVE'
        AND session."entryMode" = 'LIVE'
      GROUP BY session."id", session."profileId", session."webStartedAt", session."createdAt"
      HAVING COALESCE(
        MAX(set."completedAt"),
        MAX(set."createdAt"),
        session."webStartedAt",
        session."createdAt"
      ) <= ${now} - (${TRAINING_INACTIVITY_TIMEOUT_MS} * INTERVAL '1 millisecond')
    `;
    return rows.map(({ profileId }) => profileId);
  }

  listProfilesWithExpiredPendingMatches(...args: Parameters<TrainingMatchRepository["listProfilesWithExpiredPendingMatches"]>) {
    return this.matches.listProfilesWithExpiredPendingMatches(...args);
  }

  listExpiredPendingMatchSessionIds(...args: Parameters<TrainingMatchRepository["listExpiredPendingMatchSessionIds"]>) {
    return this.matches.listExpiredPendingMatchSessionIds(...args);
  }

  async getSession(
    sessionId: number,
    profileId: number,
  ): Promise<StrengthSessionDto | null> {
    profileId = requireProfileId(profileId);
    const trainingFence = await readTrainingRefreshVisibilityFence(this.db, profileId);
    const row = await this.db.strengthDiarySession.findFirst({
      where: { id: sessionId, profileId },
      select: sessionDetailSelect,
    });
    if (!row) return null;
    const session = await toSessionDtoWithHistoricalMass(this.db, row);
    return hideSessionDerivedResultsWhileTrainingRefreshIsPending(this.db, profileId, trainingFence, session);
  }

  recordCompletedSessionLoadAssessment(...args: Parameters<TrainingAccountingRepository["recordCompletedSessionLoadAssessment"]>) {
    return this.accounting.recordCompletedSessionLoadAssessment(...args);
  }

  listCompletedTransientWaterSourcesV2(...args: Parameters<TrainingAccountingRepository["listCompletedTransientWaterSourcesV2"]>) {
    return this.accounting.listCompletedTransientWaterSourcesV2(...args);
  }

  updateAccountingContext(...args: Parameters<TrainingAccountingRepository["updateAccountingContext"]>) {
    return this.accounting.updateAccountingContext(...args);
  }

  materializeAccounting(...args: Parameters<TrainingAccountingRepository["materializeAccounting"]>) {
    return this.accounting.materializeAccounting(...args);
  }

  async createSessionSnapshot(input: {
    profileId: number;
    programId: number | null;
    programVersionId: number | null;
    status?: SessionStatus;
    entryMode?: EntryMode;
    trainingLocalDate?: string | null;
    /** Explicit null keeps a RETROSPECTIVE session free of faked live times. */
    webStartedAt?: Date | null;
    webEndedAt?: Date | null;
    effectiveAccountingAt?: Date | null;
    accountingTimeZone?: string;
    accountingTimeZoneProvenance?: string;
    sessionIntent?: SessionIntent | null;
    trainingBlockLabel?: string | null;
    trainingWeekNumber?: number | null;
    matchStatus?: MatchStatus;
    matchMethod?: MatchMethod | null;
    matchedWorkoutId?: number | null;
    matchedAt?: Date | null;
    revision?: number;
    exercises: Array<{
      sourceExerciseCatalogId: number | null;
      snapshotExerciseName: string;
      sortOrder: number;
      plannedSets: number;
      plannedRepsMin?: number | null;
      plannedRepsMax?: number | null;
      plannedRir?: number | null;
      resistanceType: ResistanceType;
      origin?: ExerciseOrigin;
      muscleMappingSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      loadAccountingConfigSnapshot: Prisma.InputJsonValue | null;
    }>;
  }): Promise<StrengthSessionDto> {
    const profileId = requireProfileId(input.profileId);
    const webStartedAt = input.webStartedAt === undefined ? new Date() : input.webStartedAt;
    const effectiveAccountingAt = input.effectiveAccountingAt === undefined
      ? webStartedAt ?? new Date()
      : input.effectiveAccountingAt;
    const accountingTimeZone = input.accountingTimeZone ?? DEFAULT_TIME_ZONE;
    const accountingTimeZoneProvenance = input.accountingTimeZoneProvenance ?? "legacy-default";
    const created = await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const row = await tx.strengthDiarySession.create({
      data: {
        profileId,
        programId: input.programId,
        programVersionId: input.programVersionId,
        status: input.status ?? SESSION_STATUS.ACTIVE,
        sessionIntent: input.sessionIntent ?? null,
        trainingBlockLabel: input.trainingBlockLabel ?? null,
        trainingWeekNumber: input.trainingWeekNumber ?? null,
        entryMode: input.entryMode ?? ENTRY_MODE.LIVE,
        trainingLocalDate: input.trainingLocalDate ?? null,
        webStartedAt,
        webEndedAt: input.webEndedAt ?? null,
        effectiveAccountingAt,
        accountingTimeZone,
        accountingTimeZoneProvenance,
        revision: input.revision ?? 1,
        matchStatus: input.matchStatus ?? MATCH_STATUS.PENDING,
        matchMethod: input.matchMethod ?? null,
        matchedWorkoutId: input.matchedWorkoutId ?? null,
        matchedAt: input.matchedAt ?? null,
        exercises: {
          create: input.exercises.map((exercise) => ({
            sourceExerciseCatalogId: exercise.sourceExerciseCatalogId,
            snapshotExerciseName: exercise.snapshotExerciseName,
            sortOrder: exercise.sortOrder,
            plannedSets: exercise.plannedSets,
            plannedRepsMin: exercise.plannedRepsMin ?? null,
            plannedRepsMax: exercise.plannedRepsMax ?? null,
            plannedRir: exercise.plannedRir ?? null,
            resistanceType: exercise.resistanceType,
            origin: exercise.origin ?? EXERCISE_ORIGIN.PLANNED,
            muscleMappingSnapshot: exercise.muscleMappingSnapshot,
            loadAccountingConfigSnapshot: nullableJsonInput(exercise.loadAccountingConfigSnapshot),
          })),
        },
      },
        select: { id: true },
      });
      if ((input.status ?? SESSION_STATUS.ACTIVE) === SESSION_STATUS.COMPLETED
          && input.entryMode !== ENTRY_MODE.MANUAL_RETROSPECTIVE) {
        await blockCompletedStrengthUnifiedInTransaction(tx, row.id);
      }
      return row;
    });
    const dto = await this.getSession(created.id, profileId);
    if (!dto) throw new Error("created session missing after write");
    return dto;
  }

  /**
   * Historical backfill: a COMPLETED diary directly linked 1:1 to an existing
   * Garmin workout. No fuzzy matcher runs — the user picked the workout.
   */
  async createRetrospectiveSession(input: {
    profileId: number;
    programId: number;
    programVersionId: number;
    matchedWorkoutId: number;
    matchedAt?: Date;
    effectiveAccountingAt: Date;
    exercises: Array<{
      sourceExerciseCatalogId: number | null;
      snapshotExerciseName: string;
      sortOrder: number;
      plannedSets: number;
      plannedRepsMin?: number | null;
      plannedRepsMax?: number | null;
      plannedRir?: number | null;
      resistanceType: ResistanceType;
      origin?: ExerciseOrigin;
      muscleMappingSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      loadAccountingConfigSnapshot: Prisma.InputJsonValue | null;
    }>;
  }): Promise<StrengthSessionDto> {
    return this.createSessionSnapshot({
      profileId: input.profileId,
      programId: input.programId,
      programVersionId: input.programVersionId,
      status: SESSION_STATUS.COMPLETED,
      entryMode: ENTRY_MODE.RETROSPECTIVE,
      webStartedAt: null,
      webEndedAt: null,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.DIRECT_BACKFILL,
      matchedWorkoutId: input.matchedWorkoutId,
      matchedAt: input.matchedAt ?? new Date(),
      effectiveAccountingAt: input.effectiveAccountingAt,
      accountingTimeZone: DEFAULT_TIME_ZONE,
      accountingTimeZoneProvenance: "legacy-default",
      exercises: input.exercises.map((exercise) => ({
        ...exercise,
        origin: EXERCISE_ORIGIN.PLANNED,
      })),
    });
  }

  /**
   * Create a date-only historical entry only when its first set can be committed.
   * Session, snapshots, set, and the existing idempotency operation share one transaction.
   */
  async resolveManualRetrospectiveFirstSetOperation(input: {
    profileId: number;
    operationId: string;
    payloadDigest: string;
  }): Promise<{ session: StrengthSessionDto; set: StrengthSetDto } | null> {
    const profileId = requireProfileId(input.profileId);
    const existing = await this.db.trainingSetCreateOperation.findUnique({
      where: { profileId_operationId: { profileId, operationId: input.operationId } },
    });
    if (!existing) return null;
    if (existing.payloadVersion !== 1 || existing.payloadDigest !== input.payloadDigest) {
      throw new SetCreateOperationConflictError();
    }
    if (existing.state === "TOMBSTONED") throw new SetCreateOperationTombstonedError();
    if (existing.state === "REJECTED") throw new TrainingConcurrentMutationError();
    if (existing.state !== "COMMITTED" || existing.canonicalSetId === null) {
      throw new SetCreateOperationUnresolvedError();
    }
    const canonical = await this.db.strengthSet.findFirst({
      where: {
        id: existing.canonicalSetId,
        sessionExercise: { id: existing.exerciseId, session: { id: existing.sessionId, profileId } },
      },
      select: setSelect,
    });
    if (!canonical) throw new SetCreateOperationTombstonedError();
    const replay = { sessionId: existing.sessionId, set: toSetDto(canonical) };
    const session = await this.getSession(replay.sessionId, profileId);
    if (!session) throw new SetCreateOperationTombstonedError();
    return { session, set: replay.set };
  }

  async createManualRetrospectiveSessionWithFirstSet(input: {
    profileId: number;
    programId: number | null;
    programVersionId: number | null;
    trainingLocalDate: string;
    catalogExerciseId: number;
    operationId: string;
    payloadDigest: string;
    firstSet: {
      reps: number;
      weightKg: number | null;
      bandNominalResistanceKg: number | null;
      rir: number | null;
      restBeforeSeconds: number | null;
      comment: string | null;
      loadAccountingOverride: Prisma.InputJsonValue | null;
    };
    exercises: Array<{
      sourceExerciseCatalogId: number | null;
      snapshotExerciseName: string;
      sortOrder: number;
      plannedSets: number;
      plannedRepsMin?: number | null;
      plannedRepsMax?: number | null;
      plannedRir?: number | null;
      resistanceType: ResistanceType;
      origin?: ExerciseOrigin;
      muscleMappingSnapshot: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      loadAccountingConfigSnapshot: Prisma.InputJsonValue | null;
    }>;
  }): Promise<{ session: StrengthSessionDto; set: StrengthSetDto }> {
    const profileId = requireProfileId(input.profileId);
    const created = await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const existing = await tx.trainingSetCreateOperation.findUnique({
        where: { profileId_operationId: { profileId, operationId: input.operationId } },
      });
      if (existing) {
        if (existing.payloadVersion !== 1 || existing.payloadDigest !== input.payloadDigest) {
          throw new SetCreateOperationConflictError();
        }
        if (existing.state === "TOMBSTONED") throw new SetCreateOperationTombstonedError();
        if (existing.state === "REJECTED") throw new TrainingConcurrentMutationError();
        if (existing.state !== "COMMITTED" || existing.canonicalSetId === null) {
          throw new SetCreateOperationUnresolvedError();
        }
        const canonical = await tx.strengthSet.findFirst({
          where: {
            id: existing.canonicalSetId,
            sessionExercise: { id: existing.exerciseId, session: { id: existing.sessionId, profileId } },
          },
          select: setSelect,
        });
        if (!canonical) {
          await tx.trainingSetCreateOperation.update({
            where: { profileId_operationId: { profileId, operationId: input.operationId } },
            data: { state: "TOMBSTONED" },
          });
          throw new SetCreateOperationTombstonedError();
        }
        return { sessionId: existing.sessionId, set: toSetDto(canonical) };
      }

      const selectedExercise = input.exercises.find((exercise) => exercise.sourceExerciseCatalogId === input.catalogExerciseId);
      if (!selectedExercise) throw new SessionExerciseNotFoundError();
      const row = await tx.strengthDiarySession.create({
        data: {
          profileId,
          programId: input.programId,
          programVersionId: input.programVersionId,
          status: SESSION_STATUS.COMPLETED,
          entryMode: ENTRY_MODE.MANUAL_RETROSPECTIVE,
          trainingLocalDate: input.trainingLocalDate,
          webStartedAt: null,
          webEndedAt: null,
          effectiveAccountingAt: null,
          accountingTimeZone: null,
          accountingTimeZoneProvenance: null,
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: MATCH_METHOD.MANUAL,
          matchedWorkoutId: null,
          matchedAt: null,
        },
        select: { id: true },
      });
      await tx.strengthSessionExercise.createMany({
        data: input.exercises.map((exercise) => ({
          profileId,
          sessionId: row.id,
          sourceExerciseCatalogId: exercise.sourceExerciseCatalogId,
          snapshotExerciseName: exercise.snapshotExerciseName,
          sortOrder: exercise.sortOrder,
          plannedSets: exercise.plannedSets,
          plannedRepsMin: exercise.plannedRepsMin ?? null,
          plannedRepsMax: exercise.plannedRepsMax ?? null,
          plannedRir: exercise.plannedRir ?? null,
          resistanceType: exercise.resistanceType,
          origin: exercise.origin ?? EXERCISE_ORIGIN.PLANNED,
          muscleMappingSnapshot: exercise.muscleMappingSnapshot,
          loadAccountingConfigSnapshot: nullableJsonInput(exercise.loadAccountingConfigSnapshot),
        })),
      });
      const exercise = await tx.strengthSessionExercise.findFirst({
        where: {
          sessionId: row.id,
          profileId,
          sourceExerciseCatalogId: input.catalogExerciseId,
        },
        select: { id: true, resistanceType: true },
      });
      if (!exercise) throw new SessionExerciseNotFoundError();
      await tx.trainingSetCreateOperation.create({
        data: {
          profileId,
          operationId: input.operationId,
          payloadVersion: 1,
          payloadDigest: input.payloadDigest,
          sessionId: row.id,
          exerciseId: exercise.id,
          state: "PENDING",
        },
      });
      const set = await tx.strengthSet.create({
        data: {
          sessionExerciseId: exercise.id,
          setNumber: 1,
          reps: input.firstSet.reps,
          weightKg: input.firstSet.weightKg,
          bandNominalResistanceKg: input.firstSet.bandNominalResistanceKg,
          rir: input.firstSet.rir,
          restBeforeSeconds: input.firstSet.restBeforeSeconds,
          comment: input.firstSet.comment?.trim() || null,
          completedAt: null,
          loadAccountingOverride: nullableJsonInput(input.firstSet.loadAccountingOverride),
        },
        select: setSelect,
      });
      await bumpAccountingInputRevision(tx, row.id);
      await tx.trainingSetCreateOperation.update({
        where: { profileId_operationId: { profileId, operationId: input.operationId } },
        data: { state: "COMMITTED", canonicalSetId: set.id },
      });
      return { sessionId: row.id, set: toSetDto(set) };
    });
    const session = await this.getSession(created.sessionId, profileId);
    if (!session) throw new Error("created manual retrospective session missing after first-set commit");
    return { session, set: created.set };
  }

  incrementSessionRevision(...args: Parameters<TrainingSessionExerciseRepository["incrementSessionRevision"]>) {
    return this.sessionExercises.incrementSessionRevision(...args);
  }

  findSessionExercise(...args: Parameters<TrainingSessionExerciseRepository["findSessionExercise"]>) {
    return this.sessionExercises.findSessionExercise(...args);
  }

  findSessionExerciseDetail(...args: Parameters<TrainingSessionExerciseRepository["findSessionExerciseDetail"]>) {
    return this.sessionExercises.findSessionExerciseDetail(...args);
  }

  findSessionForEdit(...args: Parameters<TrainingSessionExerciseRepository["findSessionForEdit"]>) {
    return this.sessionExercises.findSessionForEdit(...args);
  }

  changeSessionProgram(...args: Parameters<TrainingSessionExerciseRepository["changeSessionProgram"]>) {
    return this.sessionExercises.changeSessionProgram(...args);
  }

  addSessionExercise(...args: Parameters<TrainingSessionExerciseRepository["addSessionExercise"]>) {
    return this.sessionExercises.addSessionExercise(...args);
  }

  updateSessionExercise(...args: Parameters<TrainingSessionExerciseRepository["updateSessionExercise"]>) {
    return this.sessionExercises.updateSessionExercise(...args);
  }

  deleteSessionExercise(...args: Parameters<TrainingSessionExerciseRepository["deleteSessionExercise"]>) {
    return this.sessionExercises.deleteSessionExercise(...args);
  }

  reorderSessionExercises(...args: Parameters<TrainingSessionExerciseRepository["reorderSessionExercises"]>) {
    return this.sessionExercises.reorderSessionExercises(...args);
  }

  createSet(...args: Parameters<TrainingSetRepository["createSet"]>) {
    return this.sets.createSet(...args);
  }

  rejectSetCreateOperation(...args: Parameters<TrainingSetRepository["rejectSetCreateOperation"]>) {
    return this.sets.rejectSetCreateOperation(...args);
  }

  resolveSetCreateOperation(...args: Parameters<TrainingSetRepository["resolveSetCreateOperation"]>) {
    return this.sets.resolveSetCreateOperation(...args);
  }

  updateSet(...args: Parameters<TrainingSetRepository["updateSet"]>) {
    return this.sets.updateSet(...args);
  }

  deleteSet(...args: Parameters<TrainingSetRepository["deleteSet"]>) {
    return this.sets.deleteSet(...args);
  }

  listExerciseHistory(...args: Parameters<TrainingSetRepository["listExerciseHistory"]>) {
    return this.sets.listExerciseHistory(...args);
  }

  findSetForSession(...args: Parameters<TrainingSetRepository["findSetForSession"]>) {
    return this.sets.findSetForSession(...args);
  }

  async markSessionCompleted(
    sessionId: number,
    webEndedAt: Date,
    profileId: number,
  ): Promise<void> {
    profileId = requireProfileId(profileId);
    await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: sessionId } },
        data: { status: SESSION_STATUS.COMPLETED, webEndedAt },
      });
      await blockCompletedStrengthUnifiedInTransaction(tx, sessionId);
    });
  }

  async markSessionCancelled(sessionId: number, webEndedAt: Date, profileId: number): Promise<void> {
    profileId = requireProfileId(profileId);
    await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const session = await tx.strengthDiarySession.findFirst({
        where: { id: sessionId, profileId },
        select: {
          id: true, profileId: true, status: true, effectiveAccountingAt: true,
          webStartedAt: true, createdAt: true, matchedWorkoutId: true,
          matchStatus: true, matchMethod: true, matchedAt: true,
          matchedWorkout: { select: { id: true, sourceIdentity: true, startAt: true, endAt: true } },
        },
      });
      const trainingEvidence = session?.status === SESSION_STATUS.COMPLETED
        ? await blockCompletedStrengthUnifiedInTransaction(tx, sessionId, undefined, {
          recordSourceChange: false,
          operationKind: "training_session_cancelled",
        })
        : null;
      if (session?.status === SESSION_STATUS.COMPLETED) {
        const oldEventAt = session.matchedWorkout?.startAt
          ?? session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
        await invalidateActiveEnergySourcesInTransactionV1({
          tx,
          profileId: session.profileId,
          aliases: [
            { sourceType: "strength-session", sourceId: String(session.id) },
            ...(session.matchedWorkoutId === null ? [] : [{ sourceType: "workout", sourceId: String(session.matchedWorkoutId) }]),
          ],
          affectedInstants: [oldEventAt, session.matchedWorkout?.endAt],
          staleMatchingAliasesOnly: true,
        });
      }
      await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: sessionId } },
        data: {
          status: SESSION_STATUS.CANCELLED,
          webEndedAt,
          matchStatus: MATCH_STATUS.UNMATCHED,
          matchMethod: null,
          matchedWorkoutId: null,
          matchedAt: null,
        },
      });
      if (session?.status === SESSION_STATUS.COMPLETED && trainingEvidence) {
        const newEventAt = session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
        const episodes = await tx.modelEpisode.findMany({
          where: { profileId: session.profileId },
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: { id: true, startDate: true, timezone: true, active: true },
        });
        const newModelDate = episodeTimeContextForInstantV1(episodes, newEventAt).date;
        await enqueueTrainingSourceChangeInTransaction(tx, {
          ...trainingEvidence,
          operationKind: "training_session_cancelled",
          oldSourceIdentity: {
            sessionId,
            status: SESSION_STATUS.COMPLETED,
            matchedWorkoutId: session.matchedWorkoutId,
            workoutSourceIdentity: session.matchedWorkout?.sourceIdentity ?? null,
            matchStatus: session.matchStatus,
            matchMethod: session.matchMethod,
            matchedAt: session.matchedAt?.toISOString() ?? null,
          } satisfies Prisma.InputJsonObject,
          newSourceIdentity: {
            sessionId,
            status: SESSION_STATUS.CANCELLED,
            matchedWorkoutId: null,
            workoutSourceIdentity: null,
            matchStatus: MATCH_STATUS.UNMATCHED,
            matchMethod: null,
            matchedAt: null,
          } satisfies Prisma.InputJsonObject,
          oldEventInstants: [
            (session.matchedWorkout?.startAt ?? session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt).toISOString(),
          ],
          newEventInstants: [newEventAt.toISOString()],
          oldModelDates: trainingEvidence.newModelDates ?? [],
          newModelDates: [newModelDate],
        });
      }
    });
  }

  /**
   * Hard-delete a diary session. Cascades exercises/sets/program-change audit.
   * Does NOT delete the linked Garmin Workout — only clears the 1:1 relation.
   */
  async deleteDiarySession(
    sessionId: number,
    profileId: number,
    options: { onlyIfEmptyActiveLive?: boolean } = {},
  ): Promise<{ deleted: boolean; matchedWorkoutId: number | null }> {
    profileId = requireProfileId(profileId);
    const onlyIfEmptyActiveLive = options.onlyIfEmptyActiveLive === true;
    const existing = await this.db.strengthDiarySession.findFirst({
      where: { id: sessionId, profileId },
      select: { id: true, matchedWorkoutId: true },
    });
    if (!existing) {
      return { deleted: true, matchedWorkoutId: null };
    }
    const matchedWorkoutId = existing.matchedWorkoutId;
    const deleted = await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const session = await tx.strengthDiarySession.findFirst({
        where: { id: sessionId, profileId },
        select: {
          profileId: true, status: true, entryMode: true, effectiveAccountingAt: true, accountingTimeZone: true,
          webStartedAt: true, createdAt: true, matchedWorkoutId: true,
          matchStatus: true, matchMethod: true, matchedAt: true,
          matchedWorkout: { select: { id: true, sourceIdentity: true, startAt: true, endAt: true } },
        },
      });
      if (!session) return true;
      if (onlyIfEmptyActiveLive && (
        session.status !== SESSION_STATUS.ACTIVE || session.entryMode !== ENTRY_MODE.LIVE
      )) return false;
      if (onlyIfEmptyActiveLive) {
        const pendingOperationCount = await tx.trainingSetCreateOperation.count({
          where: { profileId, sessionId, state: "PENDING" },
        });
        if (pendingOperationCount > 0) return false;
      }
      const committedSetCount = await tx.strengthSet.count({
        where: { sessionExercise: { sessionId } },
      });
      if (onlyIfEmptyActiveLive && committedSetCount > 0) return false;
      let trainingEvidence: TrainingSourceChangeEvidence | null = null;
      if (session) {
        if (session.status === SESSION_STATUS.COMPLETED) {
          const eventAt = session.matchedWorkout?.startAt
            ?? session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
          trainingEvidence = await blockCompletedStrengthUnifiedInTransaction(tx, sessionId, undefined, {
            recordSourceChange: false,
            operationKind: "training_session_deleted",
            oldSourceIdentity: {
              sessionId,
              matchedWorkoutId: session.matchedWorkoutId,
              workoutSourceIdentity: session.matchedWorkout?.sourceIdentity ?? null,
              matchStatus: session.matchStatus,
              matchMethod: session.matchMethod,
              matchedAt: session.matchedAt?.toISOString() ?? null,
            } satisfies Prisma.InputJsonObject,
            oldEventInstants: [eventAt.toISOString()],
            newEventInstants: [],
          });
        }
        await tx.trainingSetCreateOperation.updateMany({
          where: { profileId, sessionId, state: "COMMITTED" },
          data: { state: "TOMBSTONED" },
        });
        await invalidateActiveEnergySourcesInTransactionV1({
          tx,
          profileId: session.profileId,
          aliases: [
            { sourceType: "strength-session", sourceId: String(sessionId) },
            ...(matchedWorkoutId === null ? [] : [{ sourceType: "workout", sourceId: String(matchedWorkoutId) }]),
          ],
          affectedInstants: [session.matchedWorkout?.startAt ?? session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt, session.matchedWorkout?.endAt],
          staleMatchingAliasesOnly: true,
        });
      }
      await tx.strengthDiarySession.delete({ where: { profileId_id: { profileId, id: sessionId } } });
      if (trainingEvidence) await enqueueTrainingSourceChangeInTransaction(tx, trainingEvidence);
      return true;
    });
    return { deleted, matchedWorkoutId: deleted ? matchedWorkoutId : null };
  }

  applyMatchResult(...args: Parameters<TrainingMatchRepository["applyMatchResult"]>) {
    return this.matches.applyMatchResult(...args);
  }

  async listRecentSessions(options: {
    profileId: number;
    limit?: number;
    offset?: number;
  }): Promise<StrengthSessionSummaryDto[]> {
    const profileId = requireProfileId(options.profileId);
    const limit = Math.min(Math.max(options.limit ?? TRAINING_LIMITS.recentSessionsDefaultLimit, 1), 100);
    const offset = Math.min(Math.max(options.offset ?? 0, 0), 1_000_000);
    // Page by the same canonical occurrence time shown in the diary. The id tie
    // break makes pages stable, including retrospective and unmatched sessions.
    const pageIds = await this.db.$queryRaw<Array<{ id: number }>>`
      SELECT s."id"
      FROM "StrengthDiarySession" AS s
      LEFT JOIN "Workout" AS w ON w."id" = s."matchedWorkoutId"
      WHERE s."profileId" = ${profileId}
        AND s."status" IN (${SESSION_STATUS.COMPLETED}, ${SESSION_STATUS.CANCELLED})
      ORDER BY COALESCE(w."startAt" AT TIME ZONE 'UTC', s."webStartedAt", s."createdAt") DESC, s."id" DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    if (pageIds.length === 0) return [];
    const rows = await this.db.strengthDiarySession.findMany({
      where: { profileId, id: { in: pageIds.map(({ id }) => id) } },
      select: sessionSummarySelect,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return pageIds.flatMap(({ id }) => {
      const row = byId.get(id);
      return row ? [toSessionSummaryDto(row)] : [];
    });
  }

  countRecentSessions(profileId: number): Promise<number> {
    profileId = requireProfileId(profileId);
    return this.db.strengthDiarySession.count({
      where: {
        profileId,
        status: { in: [SESSION_STATUS.COMPLETED, SESSION_STATUS.CANCELLED] },
      },
    });
  }

  listMatchAttention(...args: Parameters<TrainingMatchRepository["listMatchAttention"]>) {
    return this.matches.listMatchAttention(...args);
  }

  countMatchAttention(...args: Parameters<TrainingMatchRepository["countMatchAttention"]>) {
    return this.matches.countMatchAttention(...args);
  }

  findPendingCompletedSessionsOverlapping(...args: Parameters<TrainingMatchRepository["findPendingCompletedSessionsOverlapping"]>) {
    return this.matches.findPendingCompletedSessionsOverlapping(...args);
  }

  findWorkoutsNearInterval(...args: Parameters<TrainingMatchRepository["findWorkoutsNearInterval"]>) {
    return this.matches.findWorkoutsNearInterval(...args);
  }

  toMatchCandidateDtos(...args: Parameters<TrainingMatchRepository["toMatchCandidateDtos"]>) {
    return this.matches.toMatchCandidateDtos(...args);
  }

  findWorkoutById(...args: Parameters<TrainingMatchRepository["findWorkoutById"]>) {
    return this.matches.findWorkoutById(...args);
  }

  listHistoricalStrengthWorkouts(...args: Parameters<TrainingMatchRepository["listHistoricalStrengthWorkouts"]>) {
    return this.matches.listHistoricalStrengthWorkouts(...args);
  }

  countHistoricalStrengthWorkouts(...args: Parameters<TrainingMatchRepository["countHistoricalStrengthWorkouts"]>) {
    return this.matches.countHistoricalStrengthWorkouts(...args);
  }

  /**
   * Load a specific (or current) program version for snapshotting.
   * Archived programs are allowed: historical sessions legitimately reference
   * programs the user has since retired.
   */
  async loadProgramVersion(input: {
    programId: number;
    programVersionId?: number | null;
    profileId: number;
  }) {
    const profileId = requireProfileId(input.profileId);
    const program = await this.db.trainingProgram.findFirst({
      where: { id: input.programId, profileId },
      select: { id: true, name: true, archivedAt: true, currentVersionId: true },
    });
    if (!program) return null;

    const versionId = input.programVersionId ?? program.currentVersionId;
    if (versionId == null) return { ...program, version: null };

    const version = await this.db.trainingProgramVersion.findFirst({
      where: { id: versionId, programId: program.id, profileId },
      select: {
        id: true,
        versionNumber: true,
        exercises: {
          select: {
            exerciseCatalogId: true,
            sortOrder: true,
            plannedSets: true,
            plannedRepsMin: true,
            plannedRepsMax: true,
            plannedRir: true,
            resistanceType: true,
            loadAccountingConfigSnapshot: true,
            exerciseCatalog: { select: { id: true, name: true, stableKey: true, muscleMapping: true } },
          },
          orderBy: { sortOrder: "asc" },
        },
      },
    });
    return { ...program, version };
  }

  async loadProgramForStart(programId: number, profileId: number) {
    profileId = requireProfileId(profileId);
    return this.db.trainingProgram.findFirst({
      where: { id: programId, profileId },
      select: {
        id: true,
        name: true,
        archivedAt: true,
        currentVersionId: true,
        currentVersion: {
          select: {
            id: true,
            versionNumber: true,
            exercises: {
              select: {
                exerciseCatalogId: true,
                sortOrder: true,
                plannedSets: true,
                plannedRepsMin: true,
                plannedRepsMax: true,
                plannedRir: true,
                resistanceType: true,
                loadAccountingConfigSnapshot: true,
                exerciseCatalog: {
                  select: { id: true, name: true, stableKey: true, muscleMapping: true },
                },
              },
              orderBy: { sortOrder: "asc" },
            },
          },
        },
      },
    });
  }
}

export const trainingRepository = new TrainingRepository();
