import { Prisma, type PrismaClient } from "@prisma/client";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { SESSION_STATUS, type ResistanceType } from "./training.constants";
import { nullableJsonInput } from "./training-program.repository";
import {
  SetCreateOperationConflictError,
  SetCreateOperationTombstonedError,
  SetCreateOperationUnresolvedError,
  TrainingConcurrentMutationError,
} from "./training.errors";
import { lockProfileLifecycle } from "@/modules/model-episodes/profile-lifecycle";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import type { ExerciseHistoryEntryDto, StrengthSetDto } from "./training.types";
import {
  bumpAccountingInputRevision,
  trainingChildDeletionPublicationSourceKey,
  invalidateStrengthSessionActiveEnergyInTransaction,
  invalidateCompletedStrengthUnifiedInTransaction,
} from "./session-source-change";
import { setSelect, decimalToNumber, toSetDto } from "./session-records";

/** Sets of a session and the evidence of their creation. */
export class TrainingSetRepository {
  constructor(private readonly db: PrismaClient) {}

  async createSet(input: {
    profileId: number;
    operationId: string;
    payloadDigest: string;
    sessionId: number;
    sessionExerciseId: number;
    expectedSessionStatus?: string;
    expectedEntryMode?: string;
    expectedResistanceType: ResistanceType;
    reps: number;
    weightKg: number | null;
    bandNominalResistanceKg: number | null;
    rir?: number | null;
    restBeforeSeconds?: number | null;
    comment?: string | null;
    completedAt: Date | null;
    loadAccountingOverride?: Prisma.InputJsonValue | null;
  }): Promise<StrengthSetDto | { state: "REJECTED" } | null> {
    return this.db.$transaction(async (tx) => {
      const profileId = requireProfileId(input.profileId);
      await lockProfileLifecycle(tx, profileId);
      const existing = await tx.trainingSetCreateOperation.findUnique({
        where: { profileId_operationId: { profileId, operationId: input.operationId } },
      });
      if (existing) {
        if (existing.payloadVersion !== 1 || existing.payloadDigest !== input.payloadDigest
            || existing.sessionId !== input.sessionId || existing.exerciseId !== input.sessionExerciseId) {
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
            sessionExercise: { id: input.sessionExerciseId, session: { id: input.sessionId, profileId } },
          },
          select: setSelect,
        });
        if (!canonical) {
          await tx.trainingSetCreateOperation.update({
            where: { profileId_operationId: { profileId, operationId: input.operationId } },
            data: { state: "TOMBSTONED" },
          });
          return null;
        }
        return toSetDto(canonical);
      }
      const exercise = await tx.strengthSessionExercise.findFirst({
        where: { id: input.sessionExerciseId, sessionId: input.sessionId, session: { profileId } },
        select: {
          id: true,
          sessionId: true,
          resistanceType: true,
          session: { select: { status: true, entryMode: true } },
        },
      });
      if (!exercise) throw new Error("session exercise not found while creating set");
      if ((input.expectedSessionStatus !== undefined
            && exercise.session.status !== input.expectedSessionStatus)
          || (input.expectedEntryMode !== undefined
            && exercise.session.entryMode !== input.expectedEntryMode)) {
        // Expiry/manual finish and set creation share the profile lock. If the
        // lifecycle transition won, make this operation key a durable rejection
        // so an identical retry cannot add a set after the session completed.
        await tx.trainingSetCreateOperation.create({
          data: {
            profileId,
            operationId: input.operationId,
            payloadVersion: 1,
            payloadDigest: input.payloadDigest,
            sessionId: input.sessionId,
            exerciseId: input.sessionExerciseId,
            state: "REJECTED",
          },
        });
        return { state: "REJECTED" };
      }
      if (exercise.resistanceType !== input.expectedResistanceType) {
        // Persist the definitive pre-write rejection under the same key. A
        // second tab may still be retrying this ID after observing the 409;
        // once this row commits, every same-key POST resolves to rejection.
        await tx.trainingSetCreateOperation.create({
          data: {
            profileId,
            operationId: input.operationId,
            payloadVersion: 1,
            payloadDigest: input.payloadDigest,
            sessionId: input.sessionId,
            exerciseId: input.sessionExerciseId,
            state: "REJECTED",
          },
        });
        return { state: "REJECTED" };
      }
      await tx.trainingSetCreateOperation.create({
        data: {
          profileId,
          operationId: input.operationId,
          payloadVersion: 1,
          payloadDigest: input.payloadDigest,
          sessionId: input.sessionId,
          exerciseId: input.sessionExerciseId,
          state: "PENDING",
        },
      });
      const lastSet = await tx.strengthSet.aggregate({
        where: { sessionExerciseId: input.sessionExerciseId },
        _max: { setNumber: true },
      });
      const row = await tx.strengthSet.create({
        data: {
          sessionExerciseId: input.sessionExerciseId,
          setNumber: (lastSet._max.setNumber ?? 0) + 1,
          reps: input.reps,
          weightKg: input.weightKg,
          bandNominalResistanceKg: input.bandNominalResistanceKg,
          rir: input.rir === undefined ? null : input.rir,
          restBeforeSeconds: input.restBeforeSeconds === undefined ? null : input.restBeforeSeconds,
          comment: input.comment === undefined
            ? undefined
            : (input.comment?.trim() ? input.comment.trim() : null),
          completedAt: input.completedAt,
          loadAccountingOverride: nullableJsonInput(input.loadAccountingOverride ?? null),
        },
        select: setSelect,
      });
      await bumpAccountingInputRevision(tx, exercise.sessionId);
      await tx.trainingSetCreateOperation.update({
        where: { profileId_operationId: { profileId, operationId: input.operationId } },
        data: { state: "COMMITTED", canonicalSetId: row.id },
      });
      return toSetDto(row);
    });
  }

  /**
   * Store a known pre-write validation rejection for an explicit client key.
   * This serializes with createSet under the same profile lock so a stale tab
   * cannot later turn the rejected key into a successful create.
   */
  async rejectSetCreateOperation(input: {
    profileId: number;
    operationId: string;
    payloadDigest: string;
    sessionId: number;
    exerciseId: number;
  }): Promise<
    | { state: "NOT_FOUND" }
    | { state: "REJECTED" }
    | { state: "TOMBSTONED" }
    | { state: "PENDING" }
    | { state: "COMMITTED"; set: StrengthSetDto }
  > {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const existing = await tx.trainingSetCreateOperation.findUnique({
        where: { profileId_operationId: { profileId, operationId: input.operationId } },
      });
      if (existing) {
        if (existing.payloadVersion !== 1 || existing.payloadDigest !== input.payloadDigest
            || existing.sessionId !== input.sessionId || existing.exerciseId !== input.exerciseId) {
          throw new SetCreateOperationConflictError();
        }
        if (existing.state === "TOMBSTONED") return { state: "TOMBSTONED" };
        if (existing.state === "REJECTED") return { state: "REJECTED" };
        if (existing.state !== "COMMITTED" || existing.canonicalSetId === null) return { state: "PENDING" };
        const canonical = await tx.strengthSet.findFirst({
          where: {
            id: existing.canonicalSetId,
            sessionExercise: { id: input.exerciseId, session: { id: input.sessionId, profileId } },
          },
          select: setSelect,
        });
        if (!canonical) {
          await tx.trainingSetCreateOperation.update({
            where: { profileId_operationId: { profileId, operationId: input.operationId } },
            data: { state: "TOMBSTONED" },
          });
          return { state: "TOMBSTONED" };
        }
        return { state: "COMMITTED", set: toSetDto(canonical) };
      }

      const exercise = await tx.strengthSessionExercise.findFirst({
        where: { id: input.exerciseId, sessionId: input.sessionId, session: { profileId } },
        select: { id: true },
      });
      if (!exercise) return { state: "NOT_FOUND" };
      await tx.trainingSetCreateOperation.create({
        data: {
          profileId,
          operationId: input.operationId,
          payloadVersion: 1,
          payloadDigest: input.payloadDigest,
          sessionId: input.sessionId,
          exerciseId: input.exerciseId,
          state: "REJECTED",
        },
      });
      return { state: "REJECTED" };
    });
  }

  async resolveSetCreateOperation(input: {
    profileId: number;
    operationId: string;
    payloadDigest?: string;
    sessionId?: number;
    exerciseId?: number;
  }): Promise<{ state: "NOT_FOUND" } | { state: "COMMITTED"; set: StrengthSetDto } | { state: "TOMBSTONED" } | { state: "REJECTED" } | { state: "PENDING" }> {
    const profileId = requireProfileId(input.profileId);
    const operation = await this.db.trainingSetCreateOperation.findUnique({
      where: { profileId_operationId: { profileId, operationId: input.operationId } },
    });
    if (!operation) return { state: "NOT_FOUND" };
    if (input.payloadDigest !== undefined && (
      operation.payloadVersion !== 1
      || operation.payloadDigest !== input.payloadDigest
      || (input.sessionId !== undefined && operation.sessionId !== input.sessionId)
      || (input.exerciseId !== undefined && operation.exerciseId !== input.exerciseId)
    )) throw new SetCreateOperationConflictError();
    if (operation.state === "TOMBSTONED") return { state: "TOMBSTONED" };
    if (operation.state === "REJECTED") return { state: "REJECTED" };
    if (operation.state !== "COMMITTED" || operation.canonicalSetId === null) return { state: "PENDING" };
    const row = await this.db.strengthSet.findFirst({
      where: {
        id: operation.canonicalSetId,
        sessionExercise: { id: operation.exerciseId, session: { id: operation.sessionId, profileId } },
      },
      select: setSelect,
    });
    if (!row) {
      await this.db.trainingSetCreateOperation.updateMany({
        where: { profileId, operationId: input.operationId, state: "COMMITTED" },
        data: { state: "TOMBSTONED" },
      });
      return { state: "TOMBSTONED" };
    }
    return { state: "COMMITTED", set: toSetDto(row) };
  }

  async updateSet(input: {
    setId: number;
    sessionId: number;
    profileId: number;
    reps?: number;
    weightKg?: number | null;
    bandNominalResistanceKg?: number | null;
    rir?: number | null;
    restBeforeSeconds?: number | null;
    comment?: string | null;
    completedAt?: Date | null;
    loadAccountingOverride?: Prisma.InputJsonValue | null;
  }): Promise<StrengthSetDto | null> {
    const profileId = requireProfileId(input.profileId);
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const existing = await tx.strengthSet.findFirst({
        where: {
          id: input.setId,
          sessionExercise: { sessionId: input.sessionId, session: { profileId } },
        },
        select: { ...setSelect, sessionExercise: { select: { sessionId: true } } },
      });
      if (!existing) return null;
      const nextComment = input.comment === undefined
        ? existing.comment
        : input.comment?.trim() ? input.comment.trim() : null;
      const unchanged = (input.reps === undefined || input.reps === existing.reps)
        && (input.weightKg === undefined || input.weightKg === existing.weightKg?.toNumber()
          || input.weightKg === null && existing.weightKg === null)
        && (input.bandNominalResistanceKg === undefined
          || input.bandNominalResistanceKg === existing.bandNominalResistanceKg?.toNumber()
          || input.bandNominalResistanceKg === null && existing.bandNominalResistanceKg === null)
        && (input.rir === undefined || input.rir === existing.rir)
        && (input.restBeforeSeconds === undefined || input.restBeforeSeconds === existing.restBeforeSeconds)
        && (input.comment === undefined || nextComment === existing.comment)
        && (input.completedAt === undefined
          || (input.completedAt?.getTime() ?? null) === (existing.completedAt?.getTime() ?? null))
        && (input.loadAccountingOverride === undefined
          || stableSha256(input.loadAccountingOverride) === stableSha256(existing.loadAccountingOverride));
      if (unchanged) return toSetDto(existing);
      const accountingChanged = (input.reps !== undefined && input.reps !== existing.reps)
        || (input.weightKg !== undefined && input.weightKg !== existing.weightKg?.toNumber() && !(input.weightKg === null && existing.weightKg === null))
        || (input.bandNominalResistanceKg !== undefined
          && input.bandNominalResistanceKg !== existing.bandNominalResistanceKg?.toNumber()
          && !(input.bandNominalResistanceKg === null && existing.bandNominalResistanceKg === null))
        || (input.loadAccountingOverride !== undefined
          && stableSha256(input.loadAccountingOverride) !== stableSha256(existing.loadAccountingOverride));
      const activeEnergyChanged = input.completedAt !== undefined
        && (input.completedAt?.getTime() ?? null) !== (existing.completedAt?.getTime() ?? null);
      const row = await tx.strengthSet.update({
        where: { id: input.setId },
        data: {
          ...(input.reps !== undefined ? { reps: input.reps } : {}),
          ...(input.weightKg !== undefined ? { weightKg: input.weightKg } : {}),
          ...(input.bandNominalResistanceKg !== undefined
            ? { bandNominalResistanceKg: input.bandNominalResistanceKg }
            : {}),
          ...(input.rir !== undefined ? { rir: input.rir } : {}),
          ...(input.restBeforeSeconds !== undefined ? { restBeforeSeconds: input.restBeforeSeconds } : {}),
          ...(input.comment !== undefined
            ? { comment: input.comment?.trim() ? input.comment.trim() : null }
            : {}),
          ...(input.completedAt !== undefined ? { completedAt: input.completedAt } : {}),
          ...(input.loadAccountingOverride !== undefined
            ? { loadAccountingOverride: nullableJsonInput(input.loadAccountingOverride) }
            : {}),
        },
        select: setSelect,
      });
      if (accountingChanged) await bumpAccountingInputRevision(tx, existing.sessionExercise.sessionId);
      else if (activeEnergyChanged) await invalidateStrengthSessionActiveEnergyInTransaction(tx, existing.sessionExercise.sessionId);
      else if (input.rir !== undefined && input.rir !== existing.rir) {
        await invalidateCompletedStrengthUnifiedInTransaction(tx, existing.sessionExercise.sessionId);
      }
      return toSetDto(row);
    });
  }

  async deleteSet(
    setId: number,
    sessionId: number,
    profileId: number,
  ): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      const existing = await tx.strengthSet.findFirst({
        where: { id: setId, sessionExercise: { sessionId, session: { profileId } } },
        select: { id: true },
      });
      if (!existing) return false;
      await tx.strengthSet.delete({ where: { id: setId } });
      await tx.trainingSetCreateOperation.updateMany({
        where: { profileId, canonicalSetId: setId, state: "COMMITTED" },
        data: { state: "TOMBSTONED" },
      });
      await bumpAccountingInputRevision(
        tx,
        sessionId,
        trainingChildDeletionPublicationSourceKey("set", sessionId, setId),
      );
      return true;
    });
  }

  /**
   * Prior completed sessions for the same catalog exercise (or snapshot name fallback).
   * Newest first. Excludes the current session and empty set lists.
   */
  async listExerciseHistory(input: {
    profileId: number;
    excludeSessionId: number;
    catalogId: number | null;
    snapshotExerciseName: string;
    limit?: number;
  }): Promise<ExerciseHistoryEntryDto[]> {
    const profileId = requireProfileId(input.profileId);
    const limit = Math.min(Math.max(input.limit ?? 8, 1), 20);
    const identityFilter = input.catalogId != null
      ? { sourceExerciseCatalogId: input.catalogId }
      : { snapshotExerciseName: input.snapshotExerciseName };

    const rows = await this.db.strengthSessionExercise.findMany({
      where: {
        ...identityFilter,
        sessionId: { not: input.excludeSessionId },
        session: {
          profileId,
          status: SESSION_STATUS.COMPLETED,
        },
        sets: { some: {} },
      },
      // Page by durable ids; occurrence order is applied in memory so nullable
      // matchedWorkout.startAt cannot steal the top-N window via NULLS FIRST.
      orderBy: [{ sessionId: "desc" }, { id: "desc" }],
      take: Math.min(limit * 8, 160),
      select: {
        resistanceType: true,
        sessionId: true,
        session: {
          select: {
            webStartedAt: true,
            createdAt: true,
            program: { select: { name: true } },
            matchedWorkout: { select: { startAt: true } },
          },
        },
        sets: {
          orderBy: { setNumber: "desc" },
          select: {
            id: true,
            setNumber: true,
            reps: true,
            weightKg: true,
            bandNominalResistanceKg: true,
            rir: true,
            restBeforeSeconds: true,
            comment: true,
            completedAt: true,
            loadAccountingOverride: true,
          },
        },
      },
    });

    return rows.map((row) => {
      const occurredAt = (
        row.session.matchedWorkout?.startAt
        ?? row.session.webStartedAt
        ?? row.session.createdAt
      ).toISOString();
      return {
        sessionId: row.sessionId,
        occurredAt,
        programName: row.session.program?.name ?? null,
        resistanceType: row.resistanceType as ResistanceType,
        sets: row.sets.map((set) => ({
          id: set.id,
          setNumber: set.setNumber,
          reps: set.reps,
          weightKg: decimalToNumber(set.weightKg),
          bandNominalResistanceKg: decimalToNumber(set.bandNominalResistanceKg),
          rir: set.rir,
          restBeforeSeconds: set.restBeforeSeconds,
          comment: set.comment ?? null,
          completedAt: set.completedAt?.toISOString() ?? null,
          loadAccountingOverride: set.loadAccountingOverride,
        })),
      };
    }).sort((left, right) => {
      const leftMs = Date.parse(left.occurredAt);
      const rightMs = Date.parse(right.occurredAt);
      const leftOk = Number.isFinite(leftMs);
      const rightOk = Number.isFinite(rightMs);
      if (leftOk && rightOk && leftMs !== rightMs) return rightMs - leftMs;
      if (leftOk !== rightOk) return leftOk ? -1 : 1;
      return right.sessionId - left.sessionId;
    }).slice(0, limit);
  }

  async findSetForSession(setId: number, sessionId: number, profileId: number) {
    profileId = requireProfileId(profileId);
    return this.db.strengthSet.findFirst({
      where: {
        id: setId,
        sessionExercise: { sessionId, session: { profileId } },
      },
      select: {
        id: true,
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
        sessionExercise: {
          select: {
            id: true,
            resistanceType: true,
            session: {
              select: {
                id: true,
                status: true,
                entryMode: true,
                matchedWorkout: { select: { startAt: true } },
              },
            },
          },
        },
      },
    });
  }
}
