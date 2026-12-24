export class TrainingError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "TrainingError";
  }
}

export class ActiveSessionExistsError extends TrainingError {
  constructor(readonly activeSessionId: number) {
    super("an active strength diary session already exists", "active_session_exists");
    this.name = "ActiveSessionExistsError";
  }
}

export class ProgramNotFoundError extends TrainingError {
  constructor() {
    super("training program not found", "program_not_found");
    this.name = "ProgramNotFoundError";
  }
}

/** The program got a newer version while this one was edited in another window. */
export class ProgramChangedError extends TrainingError {
  constructor(readonly currentVersionId: number) {
    super("training program was changed meanwhile", "program_changed");
    this.name = "ProgramChangedError";
  }
}

export class ProgramArchivedError extends TrainingError {
  constructor() {
    super("training program is archived", "program_archived");
    this.name = "ProgramArchivedError";
  }
}

export class SessionNotFoundError extends TrainingError {
  constructor() {
    super("strength diary session not found", "session_not_found");
    this.name = "SessionNotFoundError";
  }
}

export class SessionNotActiveError extends TrainingError {
  constructor() {
    super("strength diary session is not active", "session_not_active");
    this.name = "SessionNotActiveError";
  }
}

export class SessionExerciseNotFoundError extends TrainingError {
  constructor() {
    super("session exercise not found", "session_exercise_not_found");
    this.name = "SessionExerciseNotFoundError";
  }
}

export class SetNotFoundError extends TrainingError {
  constructor() {
    super("strength set not found", "set_not_found");
    this.name = "SetNotFoundError";
  }
}

export class SetValidationError extends TrainingError {
  constructor(message: string) {
    super(message, "set_validation_error");
    this.name = "SetValidationError";
  }
}

export class SetCreateOperationConflictError extends TrainingError {
  constructor() {
    super("operation ID was already used for a different set create", "set_create_operation_conflict");
    this.name = "SetCreateOperationConflictError";
  }
}

export class SetCreateOperationTombstonedError extends TrainingError {
  constructor() {
    super("the set created by this operation was deleted", "set_create_operation_tombstoned");
    this.name = "SetCreateOperationTombstonedError";
  }
}

export class SetCreateOperationUnresolvedError extends TrainingError {
  constructor() {
    super("the set create operation is not yet resolved", "set_create_operation_unresolved");
    this.name = "SetCreateOperationUnresolvedError";
  }
}

export class WorkoutNotEligibleError extends TrainingError {
  constructor(message = "workout is not an eligible strength match candidate") {
    super(message, "workout_not_eligible");
    this.name = "WorkoutNotEligibleError";
  }
}

export class WorkoutAlreadyMatchedError extends TrainingError {
  constructor() {
    super("workout is already matched to another diary session", "workout_already_matched");
    this.name = "WorkoutAlreadyMatchedError";
  }
}

export class CatalogExerciseNotFoundError extends TrainingError {
  constructor() {
    super("exercise catalog entry not found", "catalog_not_found");
    this.name = "CatalogExerciseNotFoundError";
  }
}

export class SnapshotImmutableError extends TrainingError {
  constructor() {
    super("session exercise snapshot fields are immutable", "snapshot_immutable");
    this.name = "SnapshotImmutableError";
  }
}

export class WorkoutNotFoundError extends TrainingError {
  constructor() {
    super("workout not found", "workout_not_found");
    this.name = "WorkoutNotFoundError";
  }
}

export class ProgramVersionNotFoundError extends TrainingError {
  constructor() {
    super("training program version not found", "program_version_not_found");
    this.name = "ProgramVersionNotFoundError";
  }
}

export class ExerciseHasSetsError extends TrainingError {
  constructor() {
    super("session exercise has actual sets and cannot be deleted", "exercise_has_sets");
    this.name = "ExerciseHasSetsError";
  }
}

export class TrainingConcurrentMutationError extends TrainingError {
  constructor() {
    super("Training inputs changed while this request was being prepared", "training_concurrent_mutation");
    this.name = "TrainingConcurrentMutationError";
  }
}

export class ResistanceChangeBlockedError extends TrainingError {
  constructor() {
    super(
      "resistance category is catalog-owned; recorded set loads cannot be cleared",
      "resistance_change_blocked",
    );
    this.name = "ResistanceChangeBlockedError";
  }
}

export class SessionNotEditableError extends TrainingError {
  constructor() {
    super("strength diary session is not editable", "session_not_editable");
    this.name = "SessionNotEditableError";
  }
}

/** A dependent strength-energy candidate lost its source CAS and was not published. */
export class StaleStrengthEnergySourceError extends TrainingError {
  constructor() {
    super("strength source changed before its energy shadow could be published", "strength_energy_source_stale");
    this.name = "StaleStrengthEnergySourceError";
  }
}

/** Two manual entries of one time are one workout entered twice; its calories would double. */
export class StepperTimeOverlapError extends Error {
  readonly name = "StepperTimeOverlapError";
  constructor(readonly startAt: Date, readonly endAt: Date) {
    super("Another manual stepper workout already covers this time.");
  }
}
