import { Prisma, type PrismaClient } from "@prisma/client";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { EXERCISE_ORIGIN, SESSION_STATUS, type ExerciseOrigin, type ResistanceType } from "./training.constants";
import type { ProgramReconcilePlan } from "./training.program-reconcile";
import { nullableJsonInput } from "./training-program.repository";
import { ExerciseHasSetsError, TrainingConcurrentMutationError } from "./training.errors";
import { lockProfileLifecycle } from "@/modules/model-episodes/profile-lifecycle";
import { enqueueTrainingSourceChangeInTransaction } from "./training-refresh-queue";
import {
  trainingChildDeletionPublicationSourceKey,
  invalidateStrengthSessionActiveEnergyInTransaction,
} from "./session-source-change";

function jsonInput(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === null || value === undefined) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

/**
 * Park rows on negative sortOrder before writing final positions so the
 * (sessionId, sortOrder) unique index cannot collide mid-reorder.
 */
async function parkExerciseOrder(
  tx: Prisma.TransactionClient,
  orderedExerciseIds: readonly number[],
): Promise<void> {
  for (const [index, id] of orderedExerciseIds.entries()) {
    await tx.strengthSessionExercise.update({
      where: { id },
      data: { sortOrder: -(index + 1) },
    });
  }
}

async function writeExerciseOrder(
  tx: Prisma.TransactionClient,
  orderedExerciseIds: readonly number[],
  options: { skipExerciseId?: number } = {},
): Promise<void> {
  for (const [index, id] of orderedExerciseIds.entries()) {
    if (id === options.skipExerciseId) continue;
    await tx.strengthSessionExercise.update({ where: { id }, data: { sortOrder: index } });
  }
}

async function assertSessionExerciseIds(
  tx: Prisma.TransactionClient,
  sessionId: number,
  profileId: number,
  exerciseIds: readonly number[],
): Promise<void> {
  const requested = new Set(exerciseIds);
  const rows = await tx.strengthSessionExercise.findMany({
    where: { sessionId, session: { profileId } },
    select: { id: true },
  });
  if (requested.size !== exerciseIds.length || rows.length !== exerciseIds.length
      || rows.some(({ id }) => !requested.has(id))) {
    throw new TrainingConcurrentMutationError();
  }
}

function moveWithin(orderedIds: readonly number[], exerciseId: number, position: number): number[] {
  const without = orderedIds.filter((id) => id !== exerciseId);
  const target = Math.min(Math.max(position, 0), without.length);
  return [...without.slice(0, target), exerciseId, ...without.slice(target)];
}

/** Exercises of a session: their plan, order and program. */
export class TrainingSessionExerciseRepository {
  constructor(private readonly db: PrismaClient) {}

  async incrementSessionRevision(sessionId: number, profileId: number): Promise<number> {
    profileId = requireProfileId(profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const row = await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: sessionId } },
        data: { revision: { increment: 1 } },
        select: { revision: true },
      });
      await invalidateStrengthSessionActiveEnergyInTransaction(tx, sessionId);
      return row.revision;
    });
  }

  async findSessionExercise(sessionId: number, exerciseId: number, profileId: number) {
    profileId = requireProfileId(profileId);
    return this.db.strengthSessionExercise.findFirst({
      where: {
        id: exerciseId,
        sessionId,
        session: { profileId },
      },
      select: {
        id: true,
        sessionId: true,
        sourceExerciseCatalogId: true,
        snapshotExerciseName: true,
        resistanceType: true,
        session: {
          select: {
            id: true,
            status: true,
            entryMode: true,
            matchedWorkout: { select: { startAt: true } },
          },
        },
        sets: { select: { setNumber: true }, orderBy: { setNumber: "desc" }, take: 1 },
      },
    });
  }

  /**
   * Full editable view of one session exercise: snapshot fields plus every set's
   * load columns, so resistance-type changes can detect incompatible loads.
   */
  async findSessionExerciseDetail(
    sessionId: number,
    exerciseId: number,
    profileId: number,
  ) {
    profileId = requireProfileId(profileId);
    return this.db.strengthSessionExercise.findFirst({
      where: { id: exerciseId, sessionId, session: { profileId } },
      select: {
        id: true,
        sessionId: true,
        sortOrder: true,
        plannedSets: true,
        resistanceType: true,
        origin: true,
        sets: { select: { id: true, weightKg: true, bandNominalResistanceKg: true } },
      },
    });
  }

  /** Session shape needed to plan program reconciliation and exercise edits. */
  async findSessionForEdit(sessionId: number, profileId: number) {
    profileId = requireProfileId(profileId);
    return this.db.strengthDiarySession.findFirst({
      where: { id: sessionId, profileId },
      select: {
        id: true,
        status: true,
        entryMode: true,
        revision: true,
        accountingInputRevision: true,
        programId: true,
        programVersionId: true,
        webStartedAt: true,
        matchedWorkout: { select: { id: true, startAt: true } },
        exercises: {
          select: {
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
            _count: { select: { sets: true } },
          },
          orderBy: { sortOrder: "asc" },
        },
      },
    });
  }

  /**
   * Reassign a historical session to another program version.
   * Keeps every existing exercise (orphans become EXTRA), never deletes sets,
   * writes an audit row, and bumps the diary source revision.
   */
  async changeSessionProgram(input: {
    sessionId: number;
    profileId: number;
    fromProgramId: number;
    fromProgramVersionId: number;
    toProgramId: number;
    toProgramVersionId: number;
    plan: ProgramReconcilePlan;
  }): Promise<number> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const sourceSession = await tx.strengthDiarySession.findFirst({
        where: { id: input.sessionId, profileId },
        select: {
          id: true, profileId: true, status: true, programId: true,
          programVersionId: true, revision: true, matchedWorkoutId: true,
          effectiveAccountingAt: true, webStartedAt: true, createdAt: true,
          matchedWorkout: { select: { sourceIdentity: true, startAt: true } },
        },
      });
      if (!sourceSession || sourceSession.programId !== input.fromProgramId
          || sourceSession.programVersionId !== input.fromProgramVersionId) {
        throw new Error("session not found for program change");
      }
      const targetVersion = await tx.trainingProgramVersion.findFirst({
        where: { id: input.toProgramVersionId, programId: input.toProgramId, profileId },
        select: { id: true },
      });
      if (!targetVersion) throw new Error("target program version not found for profile");
      const oldExercises = await tx.strengthSessionExercise.findMany({
        where: { sessionId: input.sessionId, session: { profileId } },
        select: { id: true, sets: { select: { id: true } } },
      });
      const keepIds = input.plan.keep.map((keep) => keep.exerciseId);
      const ownedKeep = await tx.strengthSessionExercise.findMany({
        where: { sessionId: input.sessionId, id: { in: keepIds }, session: { profileId } },
        select: { id: true },
      });
      if (keepIds.length !== new Set(keepIds).size || ownedKeep.length !== keepIds.length) {
        throw new TrainingConcurrentMutationError();
      }
      const catalogIds = [...new Set(input.plan.add
        .map((exercise) => exercise.sourceExerciseCatalogId)
        .filter((id): id is number => id !== null))];
      const ownedCatalogIds = await tx.exerciseCatalog.findMany({
        where: { profileId, id: { in: catalogIds } }, select: { id: true },
      });
      if (ownedCatalogIds.length !== catalogIds.length) throw new TrainingConcurrentMutationError();
      await parkExerciseOrder(tx, input.plan.keep.map((keep) => keep.exerciseId));

      for (const added of input.plan.add) {
        await tx.strengthSessionExercise.create({
          data: {
            profileId,
            sessionId: input.sessionId,
            sourceExerciseCatalogId: added.sourceExerciseCatalogId,
            snapshotExerciseName: added.snapshotExerciseName,
            sortOrder: added.sortOrder,
            plannedSets: added.plannedSets,
            plannedRepsMin: added.plannedRepsMin,
            plannedRepsMax: added.plannedRepsMax,
            plannedRir: added.plannedRir,
            resistanceType: added.resistanceType,
            origin: added.origin,
            muscleMappingSnapshot: jsonInput(added.muscleMappingSnapshot),
            loadAccountingConfigSnapshot: nullableJsonInput(added.loadAccountingConfigSnapshot ?? null),
          },
        });
      }

      for (const keep of input.plan.keep) {
        await tx.strengthSessionExercise.update({
          where: { id: keep.exerciseId },
          data: {
            sortOrder: keep.sortOrder,
            plannedSets: keep.plannedSets,
            plannedRepsMin: keep.plannedRepsMin,
            plannedRepsMax: keep.plannedRepsMax,
            plannedRir: keep.plannedRir,
            origin: keep.origin,
          },
        });
      }

      await tx.strengthDiaryProgramChange.create({
        data: {
          sessionId: input.sessionId,
          fromProgramId: input.fromProgramId,
          fromProgramVersionId: input.fromProgramVersionId,
          toProgramId: input.toProgramId,
          toProgramVersionId: input.toProgramVersionId,
        },
      });

      const session = await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: input.sessionId } },
        data: {
          programId: input.toProgramId,
          programVersionId: input.toProgramVersionId,
          revision: { increment: 1 },
          accountingInputRevision: { increment: 1 },
          currentSnapshotRevision: null,
        },
        select: { revision: true },
      });
      await invalidateStrengthSessionActiveEnergyInTransaction(tx, input.sessionId);
      if (sourceSession.status === SESSION_STATUS.ACTIVE) {
        // ACTIVE sessions retain their transient training projection refresh
        // through the durable worker queue. It must share this source commit;
        // waiting for a synchronous model rebuild here would slow CRUD and a
        // fire-and-forget refresh could be lost on restart.
        const eventAt = sourceSession.matchedWorkout?.startAt
          ?? sourceSession.effectiveAccountingAt
          ?? sourceSession.webStartedAt
          ?? sourceSession.createdAt;
        const episodes = await tx.modelEpisode.findMany({
          where: { profileId: sourceSession.profileId },
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: { id: true, startDate: true, timezone: true, active: true },
        });
        const modelDate = episodeTimeContextForInstantV1(episodes, eventAt).date;
        const newExercises = await tx.strengthSessionExercise.findMany({
          where: { sessionId: input.sessionId, session: { profileId } },
          select: { id: true, sets: { select: { id: true } } },
        });
        const oldIdentity = {
          sessionId: sourceSession.id,
          status: sourceSession.status,
          revision: sourceSession.revision,
          programId: sourceSession.programId,
          programVersionId: sourceSession.programVersionId,
          matchedWorkoutId: sourceSession.matchedWorkoutId,
          workoutSourceIdentity: sourceSession.matchedWorkout?.sourceIdentity ?? null,
          eventAt: eventAt.toISOString(),
        } satisfies Prisma.InputJsonObject;
        const newIdentity = {
          ...oldIdentity,
          revision: session.revision,
          programId: input.toProgramId,
          programVersionId: input.toProgramVersionId,
        } satisfies Prisma.InputJsonObject;
        await enqueueTrainingSourceChangeInTransaction(tx, {
          profileId: sourceSession.profileId,
          operationKind: "training_active_session_program_changed",
          affectedSessionIds: [sourceSession.id],
          affectedExerciseIds: [...new Set([
            ...oldExercises.map(({ id }) => id),
            ...newExercises.map(({ id }) => id),
          ])],
          affectedSetIds: [...new Set(oldExercises.flatMap(({ sets }) => sets.map(({ id }) => id)))],
          oldSourceIdentity: oldIdentity,
          newSourceIdentity: newIdentity,
          oldEventInstants: [eventAt.toISOString()],
          newEventInstants: [eventAt.toISOString()],
          oldModelDates: [modelDate],
          newModelDates: [modelDate],
        });
      }
      return session.revision;
    });
  }

  /** Session-only exercise addition; the program template is never touched. */
  async addSessionExercise(input: {
    profileId: number;
    sessionId: number;
    sourceExerciseCatalogId: number;
    snapshotExerciseName: string;
    plannedSets: number;
    resistanceType: ResistanceType;
    origin?: ExerciseOrigin;
    muscleMappingSnapshot: unknown;
    loadAccountingConfigSnapshot: Prisma.InputJsonValue | null;
    /** Insert position; appended when omitted or past the end. */
    order?: number;
    orderedExerciseIds: readonly number[];
  }): Promise<{ exerciseId: number; revision: number }> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const ownedSession = await tx.strengthDiarySession.findFirst({
        where: { id: input.sessionId, profileId }, select: { id: true },
      });
      if (!ownedSession) throw new TrainingConcurrentMutationError();
      const ownedCatalog = await tx.exerciseCatalog.findFirst({
        where: { id: input.sourceExerciseCatalogId, profileId }, select: { id: true },
      });
      if (!ownedCatalog) throw new TrainingConcurrentMutationError();
      await assertSessionExerciseIds(tx, input.sessionId, profileId, input.orderedExerciseIds);
      const existing = [...input.orderedExerciseIds];
      const position = input.order === undefined
        ? existing.length
        : Math.min(Math.max(input.order, 0), existing.length);
      const appended = position === existing.length;

      if (!appended) await parkExerciseOrder(tx, existing);

      const created = await tx.strengthSessionExercise.create({
        data: {
          profileId,
          sessionId: input.sessionId,
          sourceExerciseCatalogId: input.sourceExerciseCatalogId,
          snapshotExerciseName: input.snapshotExerciseName,
          sortOrder: position,
          plannedSets: input.plannedSets,
          resistanceType: input.resistanceType,
          origin: input.origin ?? EXERCISE_ORIGIN.EXTRA,
          muscleMappingSnapshot: jsonInput(input.muscleMappingSnapshot),
          loadAccountingConfigSnapshot: nullableJsonInput(input.loadAccountingConfigSnapshot),
        },
        select: { id: true },
      });

      if (!appended) {
        await writeExerciseOrder(
          tx,
          [...existing.slice(0, position), created.id, ...existing.slice(position)],
          { skipExerciseId: created.id },
        );
      }

      const session = await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: input.sessionId } },
        data: {
          revision: { increment: 1 },
          accountingInputRevision: { increment: 1 },
          currentSnapshotRevision: null,
        },
        select: { revision: true },
      });
      await invalidateStrengthSessionActiveEnergyInTransaction(tx, input.sessionId);
      return { exerciseId: created.id, revision: session.revision };
    });
  }

  async updateSessionExercise(input: {
    profileId: number;
    sessionId: number;
    exerciseId: number;
    plannedSets?: number;
    resistanceType?: ResistanceType;
    /** Null out load columns made meaningless by a confirmed resistance change. */
    clearWeightKg?: boolean;
    clearBandNominalResistanceKg?: boolean;
    order?: number;
    expectedAccountingInputRevision: number;
    orderedExerciseIds: readonly number[];
  }): Promise<number> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const lockedSession = await tx.strengthDiarySession.findFirst({
        where: { id: input.sessionId, profileId },
        select: { accountingInputRevision: true, revision: true },
      });
      if (!lockedSession || lockedSession.accountingInputRevision !== input.expectedAccountingInputRevision) {
        throw new TrainingConcurrentMutationError();
      }
      const currentExercise = await tx.strengthSessionExercise.findFirst({
        where: { id: input.exerciseId, sessionId: input.sessionId, session: { profileId } },
        select: {
          plannedSets: true,
          resistanceType: true,
          sortOrder: true,
          sets: { select: { weightKg: true, bandNominalResistanceKg: true } },
        },
      });
      if (!currentExercise) throw new TrainingConcurrentMutationError();
      const clearsExistingLoad = currentExercise !== null && (
        input.clearWeightKg && currentExercise.sets.some((set) => set.weightKg !== null)
        || input.clearBandNominalResistanceKg && currentExercise.sets.some((set) => set.bandNominalResistanceKg !== null)
      );
      const sourceChanged = currentExercise !== null && (
        input.plannedSets !== undefined && input.plannedSets !== currentExercise.plannedSets
        || input.resistanceType !== undefined && input.resistanceType !== currentExercise.resistanceType
        || clearsExistingLoad
        || input.order !== undefined && input.order !== currentExercise.sortOrder
      );
      if (currentExercise !== null && !sourceChanged) return lockedSession.revision;
      if (input.plannedSets !== undefined || input.resistanceType !== undefined) {
        await tx.strengthSessionExercise.update({
          where: { id: input.exerciseId },
          data: {
            ...(input.plannedSets !== undefined ? { plannedSets: input.plannedSets } : {}),
            ...(input.resistanceType !== undefined ? { resistanceType: input.resistanceType } : {}),
          },
        });
      }

      if (input.clearWeightKg || input.clearBandNominalResistanceKg) {
        const ownedSetIds = await tx.strengthSet.findMany({
          where: { sessionExerciseId: input.exerciseId, sessionExercise: { session: { profileId } } },
          select: { id: true },
        });
        await tx.strengthSet.updateMany({
          where: { id: { in: ownedSetIds.map(({ id }) => id) }, sessionExerciseId: input.exerciseId },
          data: {
            ...(input.clearWeightKg ? { weightKg: null } : {}),
            ...(input.clearBandNominalResistanceKg ? { bandNominalResistanceKg: null } : {}),
          },
        });
      }

      if (input.order !== undefined) {
        await assertSessionExerciseIds(tx, input.sessionId, profileId, input.orderedExerciseIds);
        const reordered = moveWithin(input.orderedExerciseIds, input.exerciseId, input.order);
        await parkExerciseOrder(tx, reordered);
        await writeExerciseOrder(tx, reordered);
      }

      const session = await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: input.sessionId } },
        data: {
          revision: { increment: 1 },
          ...(input.resistanceType !== undefined || input.clearWeightKg || input.clearBandNominalResistanceKg
            ? { accountingInputRevision: { increment: 1 }, currentSnapshotRevision: null }
            : {}),
        },
        select: { revision: true },
      });
      await invalidateStrengthSessionActiveEnergyInTransaction(tx, input.sessionId);
      return session.revision;
    });
  }

  async deleteSessionExercise(input: {
    profileId: number;
    sessionId: number;
    exerciseId: number;
    orderedExerciseIds: readonly number[];
  }): Promise<number> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const ownedExercise = await tx.strengthSessionExercise.findFirst({
        where: { id: input.exerciseId, sessionId: input.sessionId, session: { profileId } },
        select: { id: true },
      });
      if (!ownedExercise) throw new TrainingConcurrentMutationError();
      const committedSetCount = await tx.strengthSet.count({
        where: { sessionExerciseId: input.exerciseId },
      });
      if (committedSetCount > 0) throw new ExerciseHasSetsError();
      await assertSessionExerciseIds(tx, input.sessionId, profileId, input.orderedExerciseIds);
      await tx.strengthSessionExercise.delete({ where: { id: input.exerciseId } });
      const remaining = input.orderedExerciseIds.filter((id) => id !== input.exerciseId);
      await parkExerciseOrder(tx, remaining);
      await writeExerciseOrder(tx, remaining);
      const session = await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: input.sessionId } },
        data: {
          revision: { increment: 1 },
          accountingInputRevision: { increment: 1 },
          currentSnapshotRevision: null,
        },
        select: { revision: true },
      });
      await invalidateStrengthSessionActiveEnergyInTransaction(
        tx,
        input.sessionId,
        trainingChildDeletionPublicationSourceKey("exercise", input.sessionId, input.exerciseId),
        {
          operationKind: "training_exercise_deleted",
          affectedSetIds: [],
        },
      );
      return session.revision;
    });
  }

  async reorderSessionExercises(input: {
    profileId: number;
    sessionId: number;
    orderedExerciseIds: readonly number[];
  }): Promise<number> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const [currentSession, exercises] = await Promise.all([
        tx.strengthDiarySession.findFirst({ where: { id: input.sessionId, profileId }, select: { id: true, revision: true } }),
        tx.strengthSessionExercise.findMany({
          where: { sessionId: input.sessionId, session: { profileId } },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
          select: { id: true },
        }),
      ]);
      if (currentSession && exercises.length === input.orderedExerciseIds.length
          && exercises.every((exercise, index) => exercise.id === input.orderedExerciseIds[index])) {
        return currentSession.revision;
      }
      const requestedIds = new Set(input.orderedExerciseIds);
      if (!currentSession || exercises.length !== input.orderedExerciseIds.length
          || requestedIds.size !== input.orderedExerciseIds.length
          || exercises.some((exercise) => !requestedIds.has(exercise.id))) {
        throw new TrainingConcurrentMutationError();
      }
      await parkExerciseOrder(tx, input.orderedExerciseIds);
      await writeExerciseOrder(tx, input.orderedExerciseIds);
      const session = await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: input.sessionId } },
        data: { revision: { increment: 1 } },
        select: { revision: true },
      });
      await invalidateStrengthSessionActiveEnergyInTransaction(tx, input.sessionId);
      return session.revision;
    });
  }
}
