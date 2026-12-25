import { Prisma, type PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { RECALCULATION_WRITE_OPTIONS } from "@/lib/db/transaction-options";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { episodeTimeContextForInstantV1 } from "@/modules/model-episodes/episode-time-context-v1";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime, isValidTimeZone } from "@/model/time-zone";
import { SESSION_STATUS } from "./training.constants";
import { historicalExerciseStableKey } from "./exercise-mapping-snapshot";
import { LOAD_ACCOUNTING_METHOD_V1, type BodyweightReferenceV1 } from "./load-accounting-v1";
import { BODYWEIGHT_RESOLUTION_METHOD_V2 } from "./bodyweight-reference-v2";
import {
  buildAccountingInputFingerprintV1,
  buildAccountingSnapshotPayloadV2,
  buildSessionLoadAccountingCalculationV1,
  reusableMassReferenceV1,
} from "./training-accounting-candidate";
import {
  buildMassResolutionIdentity,
  PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
  sha256Canonical,
} from "./persisted-load-accounting-v1";
import { rebaseCurrentAccountingSnapshotTimestamp } from "./rebase-current-accounting-snapshot";
import { invalidateActiveEnergySourcesInTransactionV1 } from "@/modules/activity/active-energy-invalidation";
import { lockProfileLifecycle } from "@/modules/model-episodes/profile-lifecycle";
import { latestRecordedSetAt } from "./session-inactivity";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import { resolveTransientWaterV2CanonicalEventInstant } from "@/model/physiology-v7/experimental-transient-exercise-water-v2";
import { assertTrainingRefreshWorkerLeaseInTransaction, getTrainingRefreshWorkerLease } from "./training-refresh-worker-context";
import type { TrainingRefreshDeadlineMode } from "./training-refresh-queue";
import type { StrengthSessionDto } from "./training.types";
import {
  blockCompletedStrengthUnifiedInTransaction,
  invalidateStrengthSessionActiveEnergyInTransaction,
} from "./session-source-change";
import {
  sessionExerciseSelect,
  sessionDetailSelect,
  type SessionDetailRecord,
  effectiveAccountingInstant,
  currentSnapshotForRecord,
  toSessionDto,
} from "./session-records";
import { resolveSessionBodyweightReference } from "./session-energy-reader";

export class StaleAccountingCandidateError extends Error {
  constructor() {
    super("accounting inputs changed before the result could be published");
    this.name = "StaleAccountingCandidateError";
  }
}

/** The result an earlier request with the same key published. */
function publishedRevision(
  operation: { requestDigest: string; status: string; resultSnapshotRevision: number | null },
  requestDigest: string,
): number {
  if (operation.requestDigest !== requestDigest) throw new Error("idempotency key reused with a different request");
  if (operation.status === "COMPLETED" && operation.resultSnapshotRevision !== null) return operation.resultSnapshotRevision;
  throw new Error("accounting operation is not complete");
}

/** Load snapshots of a session: their inputs, calculation and publication. */
export class TrainingAccountingRepository {
  constructor(private readonly db: PrismaClient) {}

  /** Save a post-session answer separately from legacy pre-session intent. */
  async recordCompletedSessionLoadAssessment(input: {
    sessionId: number;
    profileId: number;
    assessment: "LIGHTER" | "NOT_LIGHTER";
  }): Promise<{ saved: boolean; assessment: "LIGHTER" | "NOT_LIGHTER" | null } | null> {
    const profileId = requireProfileId(input.profileId);
    const updated = await this.db.strengthDiarySession.updateMany({
      where: {
        id: input.sessionId,
        profileId,
        status: SESSION_STATUS.COMPLETED,
        sessionLoadAssessment: null,
      },
      data: { sessionLoadAssessment: input.assessment },
    });
    if (updated.count === 1) return { saved: true, assessment: input.assessment };

    const current = await this.db.strengthDiarySession.findFirst({
      where: { id: input.sessionId, profileId },
      select: { status: true, sessionLoadAssessment: true },
    });
    if (!current || current.status !== SESSION_STATUS.COMPLETED) return null;
    return {
      saved: false,
      assessment: (current.sessionLoadAssessment as "LIGHTER" | "NOT_LIGHTER" | null) ?? null,
    };
  }

  /** Complete, non-paginated source set for transient-water reconstruction. */
  async listCompletedTransientWaterSourcesV2(profileId: number): Promise<Array<{
    session: StrengthSessionDto;
    canonicalEventInstant: Date;
    sourceDependencyFingerprint: string;
  }>> {
    profileId = requireProfileId(profileId);
    return TrainingAccountingRepository.listCompletedTransientWaterSourcesV2FromClient(this.db, profileId);
  }

  static async listCompletedTransientWaterSourcesV2FromClient(
    db: Pick<PrismaClient, "strengthDiarySession"> | Prisma.TransactionClient,
    profileId: number,
  ): Promise<Array<{
    session: StrengthSessionDto;
    canonicalEventInstant: Date;
    sourceDependencyFingerprint: string;
  }>> {
    profileId = requireProfileId(profileId);
    const rows = await db.strengthDiarySession.findMany({
      where: { profileId, status: SESSION_STATUS.COMPLETED },
      orderBy: [{ id: "asc" }],
      select: sessionDetailSelect,
    });
    return rows.map((record) => {
      const canonicalEventInstant = resolveTransientWaterV2CanonicalEventInstant(record);
      const sourceDependencyFingerprint = stableSha256({
        session: {
          id: record.id,
          profileId: record.profileId,
          status: record.status,
          revision: record.revision,
          accountingInputRevision: record.accountingInputRevision,
          currentSnapshotRevision: record.currentSnapshotRevision,
          effectiveAccountingAt: record.effectiveAccountingAt,
          webStartedAt: record.webStartedAt,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          matchedWorkoutId: record.matchedWorkoutId,
          matchStatus: record.matchStatus,
          programVersionId: record.programVersionId,
          programVersionNumber: record.programVersion?.versionNumber ?? null,
          exercises: record.exercises.map((exercise) => ({
            id: exercise.id,
            order: exercise.sortOrder,
            origin: exercise.origin,
            resistanceType: exercise.resistanceType,
            mappingSnapshot: exercise.muscleMappingSnapshot,
            loadAccountingConfigSnapshot: exercise.loadAccountingConfigSnapshot,
            sets: exercise.sets.map((set) => ({
              id: set.id,
              setNumber: set.setNumber,
              reps: set.reps,
              rir: set.rir,
              weightKg: set.weightKg,
              bandNominalResistanceKg: set.bandNominalResistanceKg,
              completedAt: set.completedAt,
              createdAt: set.createdAt,
              updatedAt: set.updatedAt,
              loadAccountingOverride: set.loadAccountingOverride,
            })),
          })),
        },
        matchedWorkout: record.matchedWorkout === null ? null : {
          id: record.matchedWorkout.id,
          startAt: record.matchedWorkout.startAt,
          endAt: record.matchedWorkout.endAt,
          updatedAt: record.matchedWorkout.updatedAt,
          sourceIdentity: record.matchedWorkout.sourceIdentity,
          externalId: record.matchedWorkout.externalId,
          type: record.matchedWorkout.type,
        },
      });
      return {
        session: toSessionDto(record),
        canonicalEventInstant,
        sourceDependencyFingerprint,
      };
    });
  }

  async updateAccountingContext(input: {
    sessionId: number;
    profileId: number;
    effectiveAccountingAt?: Date | null;
    timeZone?: string;
  }): Promise<void> {
    const profileId = requireProfileId(input.profileId);
    await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "StrengthDiarySession"
        WHERE "id" = ${input.sessionId} AND "profileId" = ${profileId}
        FOR UPDATE
      `;
      const session = await tx.strengthDiarySession.findFirst({
        where: { id: input.sessionId, profileId },
        select: {
          effectiveAccountingAt: true, webStartedAt: true, createdAt: true,
          status: true,
          accountingTimeZone: true, accountingTimeZoneProvenance: true,
          matchedWorkoutId: true, matchStatus: true, matchMethod: true, matchedAt: true,
          matchedWorkout: { select: { id: true, sourceIdentity: true, startAt: true, endAt: true } },
        },
      });
      if (!session) throw new Error("session not found for accounting context update");
      const effectiveAt = input.effectiveAccountingAt
        ?? session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
      const timeZone = input.timeZone ?? session.accountingTimeZone ?? DEFAULT_TIME_ZONE;
      const timeZoneProvenance = input.timeZone
        ? "client-session"
        : session.accountingTimeZoneProvenance ?? "legacy-default";
      const oldEffectiveAt = session.effectiveAccountingAt ?? session.webStartedAt ?? session.createdAt;
      const oldTimeZone = session.accountingTimeZone ?? DEFAULT_TIME_ZONE;
      const oldProvenance = session.accountingTimeZoneProvenance ?? "legacy-default";
      if (effectiveAt.getTime() === oldEffectiveAt.getTime()
          && timeZone === oldTimeZone && timeZoneProvenance === oldProvenance) return;
      const effectiveLocalDate = instantToLocalDateTime(effectiveAt, timeZone).date;
      const sameAccountingDay = timeZone === oldTimeZone
        && timeZoneProvenance === oldProvenance
        && effectiveLocalDate === instantToLocalDateTime(oldEffectiveAt, oldTimeZone).date;
      if (session.status === SESSION_STATUS.COMPLETED) {
        // Persist the old occurrence boundary before the event timestamp is
        // replaced. The post-write fence below adds the new boundary; the
        // durable block keeps the earliest date until all shadows are rebuilt.
        await blockCompletedStrengthUnifiedInTransaction(tx, input.sessionId, undefined, {
          recordSourceChange: false,
        });
      }
      await tx.strengthDiarySession.update({
        where: { id: input.sessionId },
        data: {
          effectiveAccountingAt: effectiveAt,
          accountingTimeZone: timeZone,
          accountingTimeZoneProvenance: timeZoneProvenance,
          ...(sameAccountingDay ? {} : {
            accountingInputRevision: { increment: 1 },
            currentSnapshotRevision: null,
          }),
        },
      });
      if (sameAccountingDay && effectiveAt.getTime() !== oldEffectiveAt.getTime()) {
        await rebaseCurrentAccountingSnapshotTimestamp(tx, {
          sessionId: input.sessionId,
          effectiveAccountingAt: effectiveAt,
          effectiveLocalDate,
          timeZone,
          timeZoneProvenance,
        });
      }
      // Only completed sessions are materialized into production Active
      // Energy and its Unified consumers. Editing an active session's planned
      // accounting context must not stale a published production generation
      // that does not yet include that session.
      if (session.status === SESSION_STATUS.COMPLETED) {
        await invalidateActiveEnergySourcesInTransactionV1({
          tx,
          profileId,
          aliases: [
            { sourceType: "strength-session", sourceId: String(input.sessionId) },
            ...(session.matchedWorkoutId === null ? [] : [{
              sourceType: "workout" as const,
              sourceId: String(session.matchedWorkoutId),
            }]),
          ],
          affectedInstants: [
            oldEffectiveAt,
            effectiveAt,
            session.matchedWorkout?.startAt ?? oldEffectiveAt,
            session.matchedWorkout?.endAt,
          ],
          staleMatchingAliasesOnly: true,
        });
        const episodes = await tx.modelEpisode.findMany({
          where: { profileId },
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: { id: true, startDate: true, timezone: true, active: true },
        });
        const oldEventAt = session.matchedWorkout?.startAt ?? oldEffectiveAt;
        const newEventAt = session.matchedWorkout?.startAt ?? effectiveAt;
        const oldModelDate = episodeTimeContextForInstantV1(episodes, oldEventAt).date;
        const newModelDate = episodeTimeContextForInstantV1(episodes, newEventAt).date;
        const oldSourceIdentity = {
          sessionId: input.sessionId,
          matchedWorkoutId: session.matchedWorkoutId,
          workoutSourceIdentity: session.matchedWorkout?.sourceIdentity ?? null,
          effectiveAccountingAt: oldEffectiveAt.toISOString(),
          accountingTimeZone: oldTimeZone,
          matchStatus: session.matchStatus,
          matchMethod: session.matchMethod,
          matchedAt: session.matchedAt?.toISOString() ?? null,
        } satisfies Prisma.InputJsonObject;
        const newSourceIdentity = {
          sessionId: input.sessionId,
          matchedWorkoutId: session.matchedWorkoutId,
          workoutSourceIdentity: session.matchedWorkout?.sourceIdentity ?? null,
          effectiveAccountingAt: effectiveAt.toISOString(),
          accountingTimeZone: timeZone,
          matchStatus: session.matchStatus,
          matchMethod: session.matchMethod,
          matchedAt: session.matchedAt?.toISOString() ?? null,
        } satisfies Prisma.InputJsonObject;
        await blockCompletedStrengthUnifiedInTransaction(tx, input.sessionId, undefined, {
          operationKind: "accounting_context_relocated",
          oldSourceIdentity,
          newSourceIdentity,
          oldEventInstants: [oldEventAt.toISOString()],
          newEventInstants: [newEventAt.toISOString()],
          oldModelDates: [oldModelDate],
          newModelDates: [newModelDate],
        });
      }
    });
  }

  /** Controlled Stage 02 write path. GET never calls this method. */
  async materializeAccounting(input: {
    sessionId: number;
    profileId: number;
    mode?: "ordinary" | "refresh";
    idempotencyKey?: string;
    finalizeAt?: Date;
    /** Inactivity candidates finalize only if the last set is still unchanged. */
    expectedLastSetAt?: Date;
    /** Source context for any durable replay evidence emitted by a completed snapshot refresh. */
    deadlineMode?: TrainingRefreshDeadlineMode;
    /** Health day whose changed bodyweight caused this completed snapshot refresh. */
    dependentHealthDate?: string;
  }): Promise<number> {
    const profileId = requireProfileId(input.profileId);
    const mode = input.mode ?? "ordinary";
    const record = await this.db.strengthDiarySession.findFirst({
      where: { id: input.sessionId, profileId },
      select: sessionDetailSelect,
    });
    if (!record) throw new Error("session not found for accounting materialization");

    const timeZone = record.accountingTimeZone ?? DEFAULT_TIME_ZONE;
    if (!isValidTimeZone(timeZone)) throw new Error("stored session timezone is invalid");
    const timeZoneProvenance = record.accountingTimeZoneProvenance ?? "legacy-default";
    const effectiveAt = effectiveAccountingInstant(record);
    const localDate = instantToLocalDateTime(effectiveAt, timeZone).date;
    const operationKey = input.idempotencyKey
      ?? `${mode}:${record.id}:${record.accountingInputRevision}:${randomUUID()}`;
    const requestDigest = sha256Canonical({ sessionId: record.id, mode });
    const refreshEvidence = {
      ...(input.deadlineMode === undefined ? {} : { deadlineMode: input.deadlineMode }),
      ...(input.dependentHealthDate === undefined ? {} : {
        operationKind: "health_weight_accounting_refresh",
        oldModelDates: [input.dependentHealthDate],
        newModelDates: [input.dependentHealthDate],
      }),
    };

    // Fast ordinary no-op: take the session lock and verify the persisted
    // pointer before returning, so GET/reopen paths never replay physiology.
    // Finalization must use one profile-lock acquisition for its status decision.
    // The ordinary fast-path probe can return "not current" and release that lock
    // before snapshot calculation, allowing a set writer to slip in after expiry
    // appeared to win the lock race. Finalization therefore goes directly to the
    // transaction below, which rechecks the latest set and commits snapshot/status
    // together under the same lock.
    const alreadyCurrent = mode === "ordinary" && input.finalizeAt === undefined ? await this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "StrengthDiarySession"
        WHERE "id" = ${record.id} AND "profileId" = ${profileId}
        FOR UPDATE
      `;
      const locked = await tx.strengthDiarySession.findFirst({
        where: { id: record.id, profileId }, select: sessionDetailSelect,
      });
      if (!locked) throw new Error("session missing during accounting materialization");
      const duplicate = await tx.strengthSessionAccountingOperation.findUnique({
        where: { sessionId_idempotencyKey: { sessionId: record.id, idempotencyKey: operationKey } },
        select: { requestDigest: true, status: true, resultSnapshotRevision: true },
      });
      if (duplicate) return publishedRevision(duplicate, requestDigest);
      const fresh = currentSnapshotForRecord(locked);
      if (fresh.state !== "current" || locked.currentSnapshotRevision === null) return null;
      // A generated key can never be asked for again, so an unchanged session leaves no record.
      if (input.idempotencyKey !== undefined) await tx.strengthSessionAccountingOperation.create({
        data: {
          sessionId: record.id, idempotencyKey: operationKey, requestDigest,
          status: "COMPLETED", resultSnapshotRevision: locked.currentSnapshotRevision,
        },
      });
      return locked.currentSnapshotRevision;
    }, RECALCULATION_WRITE_OPTIONS) : null;
    if (alreadyCurrent !== null) return alreadyCurrent;

    let massReference: BodyweightReferenceV1 | null = null;
    if (mode === "ordinary") {
      const previous = await this.db.strengthSessionAccountingSnapshot.findMany({
        where: {
          sessionId: record.id,
          effectiveLocalDate: localDate,
          timeZone,
          timeZoneProvenance,
          massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
        },
        orderBy: { snapshotRevision: "desc" },
        take: 20,
        select: { payloadVersion: true, payload: true },
      });
      massReference = reusableMassReferenceV1(previous);
    }
    if (!massReference) {
      massReference = await resolveSessionBodyweightReference(
        profileId,
        this.db,
        record,
        localDate,
        timeZone,
      );
    }

    const accounting = buildSessionLoadAccountingCalculationV1({
      sessionId: record.id,
      localDate,
      bodyweightReference: massReference,
      exercises: record.exercises,
      historicalStableKey: historicalExerciseStableKey,
    });
    const result = accounting.result;
    const breakdown = accounting.breakdown;
    const massResolutionIdentity = buildMassResolutionIdentity({
      localDate,
      timeZone,
      methodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
      reference: massReference,
    });
    const inputFingerprint = buildAccountingInputFingerprintV1({
      localDate,
      timeZone,
      timeZoneProvenance,
      massResolutionIdentity,
      exercises: record.exercises,
      historicalStableKey: historicalExerciseStableKey,
    });
    return this.db.$transaction(async (tx) => {
      await lockProfileLifecycle(tx, profileId);
      await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id" FROM "StrengthDiarySession"
        WHERE "id" = ${record.id} AND "profileId" = ${profileId}
        FOR UPDATE
      `;
      const duplicate = await tx.strengthSessionAccountingOperation.findUnique({
        where: { sessionId_idempotencyKey: { sessionId: record.id, idempotencyKey: operationKey } },
        select: { requestDigest: true, status: true, resultSnapshotRevision: true },
      });
      if (duplicate) return publishedRevision(duplicate, requestDigest);

      const locked = await tx.strengthDiarySession.findFirst({
        where: { id: record.id, profileId },
        select: {
          accountingInputRevision: true,
          effectiveAccountingAt: true,
          accountingTimeZone: true,
          accountingTimeZoneProvenance: true,
          webStartedAt: true,
          createdAt: true,
          matchedWorkout: { select: { startAt: true } },
          currentSnapshotRevision: true,
          currentAccountingSnapshot: { select: {
            snapshotRevision: true, accountingInputRevision: true, inputFingerprint: true,
            effectiveLocalDate: true, timeZone: true, timeZoneProvenance: true,
            accountingMethodVersion: true, massResolutionMethodVersion: true,
            massResolutionIdentity: true, payloadVersion: true, payload: true,
          } },
          accountingOperations: { where: { status: "PENDING" }, take: 1, select: { id: true } },
          id: true,
          profileId: true,
          revision: true,
          status: true,
          entryMode: true,
          programId: true,
          programVersionId: true,
          webEndedAt: true,
          matchStatus: true,
          matchMethod: true,
          matchedAt: true,
          matchedWorkoutId: true,
          updatedAt: true,
          program: { select: { id: true, name: true } },
          profile: { select: { autoAdvanceExercises: true } },
          programVersion: { select: { id: true, versionNumber: true } },
          exercises: { select: sessionExerciseSelect, orderBy: { sortOrder: "asc" } },
        },
      });
      if (!locked) throw new Error("session missing during accounting materialization");
      const completionAt = input.finalizeAt
        ? latestRecordedSetAt(locked.exercises.flatMap((exercise) => exercise.sets))
        : null;
      if (input.finalizeAt && completionAt === null) throw new StaleAccountingCandidateError();
      if (input.expectedLastSetAt && completionAt?.getTime() !== input.expectedLastSetAt.getTime()) {
        throw new StaleAccountingCandidateError();
      }
      const lockedEffectiveAt = locked.effectiveAccountingAt
        ?? locked.matchedWorkout?.startAt
        ?? locked.webStartedAt
        ?? locked.createdAt;
      const lockedTimeZone = locked.accountingTimeZone ?? DEFAULT_TIME_ZONE;
      if (locked.accountingInputRevision !== record.accountingInputRevision
          || lockedEffectiveAt.getTime() !== effectiveAt.getTime()
          || lockedTimeZone !== timeZone
          || (locked.accountingTimeZoneProvenance ?? "legacy-default") !== timeZoneProvenance) {
        throw new StaleAccountingCandidateError();
      }

      const currentLocked = currentSnapshotForRecord(locked as SessionDetailRecord);
      if (mode === "ordinary" && currentLocked.state === "current"
          && locked.currentSnapshotRevision !== null) {
        if (input.finalizeAt) {
          const finalized = await tx.strengthDiarySession.updateMany({
            where: { id: record.id, profileId, status: SESSION_STATUS.ACTIVE },
            data: { status: SESSION_STATUS.COMPLETED, webEndedAt: completionAt! },
          });
          if (finalized.count > 0) {
            await invalidateStrengthSessionActiveEnergyInTransaction(tx, record.id, undefined, refreshEvidence);
          }
        }
        await tx.strengthSessionAccountingOperation.create({
          data: {
            sessionId: record.id,
            idempotencyKey: operationKey,
            requestDigest,
            status: "COMPLETED",
            resultSnapshotRevision: locked.currentSnapshotRevision,
          },
        });
        return locked.currentSnapshotRevision;
      }

      const aggregate = await tx.strengthSessionAccountingSnapshot.aggregate({
        where: { sessionId: record.id },
        _max: { snapshotRevision: true },
      });
      const snapshotRevision = (aggregate._max.snapshotRevision ?? 0) + 1;
      const parsedPayload = buildAccountingSnapshotPayloadV2({
        sessionId: record.id,
        snapshotRevision,
        accountingInputRevision: record.accountingInputRevision,
        effectiveAt,
        localDate,
        timeZone,
        timeZoneProvenance,
        inputFingerprint,
        massResolutionIdentity,
        massReference,
        result,
        breakdown,
      });

      await tx.strengthSessionAccountingSnapshot.create({
        data: {
          sessionId: record.id,
          snapshotRevision,
          accountingInputRevision: record.accountingInputRevision,
          inputFingerprint,
          effectiveLocalDate: localDate,
          timeZone,
          timeZoneProvenance,
          accountingMethodVersion: LOAD_ACCOUNTING_METHOD_V1,
          massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
          massResolutionIdentity,
          payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
          payload: JSON.parse(JSON.stringify(parsedPayload)) as Prisma.InputJsonValue,
        },
      });
      await tx.strengthDiarySession.update({
        where: { profileId_id: { profileId, id: record.id } },
        data: {
          effectiveAccountingAt: locked.effectiveAccountingAt ?? effectiveAt,
          accountingTimeZone: locked.accountingTimeZone ?? timeZone,
          accountingTimeZoneProvenance: locked.accountingTimeZoneProvenance ?? timeZoneProvenance,
          currentSnapshotRevision: snapshotRevision,
          ...(input.finalizeAt ? {
            status: SESSION_STATUS.COMPLETED,
            webEndedAt: completionAt!,
          } : {}),
        },
      });
      if (input.finalizeAt || locked.status === SESSION_STATUS.COMPLETED) {
        // Active diary snapshots are not model inputs. Invalidate only after
        // a real completion transition or when refreshing a completed source.
        const workerOwnedHealthRefresh = input.dependentHealthDate !== undefined
          && getTrainingRefreshWorkerLease() !== undefined;
        if (workerOwnedHealthRefresh) {
          await assertTrainingRefreshWorkerLeaseInTransaction(tx, profileId);
        }
        await invalidateStrengthSessionActiveEnergyInTransaction(tx, record.id, undefined, {
          ...(workerOwnedHealthRefresh ? { recordSourceChange: false } : {}),
          ...refreshEvidence,
        });
      }
      await tx.strengthSessionAccountingOperation.create({
        data: {
          sessionId: record.id,
          idempotencyKey: operationKey,
          requestDigest,
          status: "COMPLETED",
          resultSnapshotRevision: snapshotRevision,
        },
      });
      return snapshotRevision;
    }, RECALCULATION_WRITE_OPTIONS);
  }
}
