import { EXERCISE_ORIGIN, RESISTANCE, SESSION_STATUS, type ExerciseOrigin, type ResistanceType } from "./training.constants";
import {
  CatalogExerciseNotFoundError,
  ExerciseHasSetsError,
  ProgramNotFoundError,
  ProgramVersionNotFoundError,
  ResistanceChangeBlockedError,
  SessionExerciseNotFoundError,
  SessionNotEditableError,
  SessionNotFoundError,
  SetValidationError,
} from "./training.errors";
import { planProgramExerciseReconcile } from "./training.program-reconcile";
import { trainingExerciseMappingSnapshotJsonV1 } from "./exercise-mapping-snapshot";
import type { TrainingRepository } from "./training.repository";
import type {
  ChangeSessionProgramInput,
  CreateSessionExerciseInput,
  DeleteSessionExerciseInput,
  ReorderSessionExercisesInput,
  UpdateSessionExerciseInput,
} from "./training.schema";
import { catalogLoadConfigV2ForStableKey, loadConfigV1Schema, type LoadConfigV1 } from "./load-accounting-v1";
import type { StrengthSessionDto } from "./training.types";
import {
  persistedJson,
  legacyConfigForStableKey,
  catalogResistanceType,
  validatedProgramSnapshot,
} from "./exercise-load-snapshot";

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

/** Changes of the exercises and the program of one session. */
export class TrainingSessionExerciseService {
  constructor(private readonly repo: TrainingRepository) {}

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

  private async requireSession(
    sessionId: number,
    profileId: number,
  ): Promise<StrengthSessionDto> {
    const session = await this.repo.getSession(sessionId, profileId);
    if (!session) throw new SessionNotFoundError();
    return session;
  }
}
