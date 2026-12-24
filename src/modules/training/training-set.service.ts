import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { isUniqueViolation } from "@/lib/db/unique-violation";
import { ENTRY_MODE, SESSION_STATUS, type ResistanceType } from "./training.constants";
import {
  SessionExerciseNotFoundError,
  SessionNotFoundError,
  SetNotFoundError,
  SetCreateOperationTombstonedError,
  SetCreateOperationUnresolvedError,
  SetValidationError,
  TrainingConcurrentMutationError,
} from "./training.errors";
import type { TrainingRepository } from "./training.repository";
import {
  type CreateSetInput,
  type UpdateSetInput,
  setExecutionOverrideWriteSchema,
  setOverrideMatchesResistanceCategory,
} from "./training.schema";
import { validateSetFields } from "./training.set-validation";
import { sha256Canonical } from "./persisted-load-accounting-v1";
import type { StrengthSetDto } from "./training.types";

/** The set an earlier request with the same key made; null when there was no such request. */
function setOf(operation: Awaited<ReturnType<TrainingRepository["resolveSetCreateOperation"]>>): StrengthSetDto | null {
  if (operation.state === "COMMITTED") return operation.set;
  if (operation.state === "TOMBSTONED") throw new SetCreateOperationTombstonedError();
  if (operation.state === "REJECTED") throw new TrainingConcurrentMutationError();
  if (operation.state === "PENDING") throw new SetCreateOperationUnresolvedError();
  return null;
}

/** Sets of a running, finished or cancelled session can be changed; an unknown status is not a session of ours. */
function assertKnownStatus(status: string): void {
  if (status !== SESSION_STATUS.ACTIVE && status !== SESSION_STATUS.COMPLETED && status !== SESSION_STATUS.CANCELLED) throw new SessionNotFoundError();
}

/** Recording, changing and reading the sets of a session. */
export class TrainingSetService {
  constructor(private readonly repo: TrainingRepository) {}

  async getSetCreateOperation(
    operationId: string,
    profileId: number,
    payloadDigest?: string,
  ) {
    return this.repo.resolveSetCreateOperation({ profileId, operationId, payloadDigest });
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
    const made = setOf(prior);
    if (made) return made;

    const exercise = await this.repo.findSessionExercise(sessionId, exerciseId, profileId);
    if (!exercise) throw new SessionExerciseNotFoundError();
    assertKnownStatus(exercise.session.status);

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
        const earlier = rejection.state === "REJECTED" ? null : setOf(rejection);
        if (earlier) return earlier;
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
        const other = setOf(resolved);
        if (other) return other;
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
    assertKnownStatus(existing.sessionExercise.session.status);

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
      throw session ? new SetNotFoundError() : new SessionNotFoundError();
    }
    assertKnownStatus(existing.sessionExercise.session.status);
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
}
