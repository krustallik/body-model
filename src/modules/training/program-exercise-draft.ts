import type { CreateProgramInput } from "./training.schema";
import type { OrderedProgramExerciseWrite } from "./training-program.repository";
import type { ResistanceType } from "./training.constants";

/**
 * Catalog-owned category is resolved when a program snapshot is created.
 * A client category is kept only when sent; omitting it must not default to a
 * category, or a bodyweight/band catalog entry fails its own catalog check.
 */
export type ProgramExerciseDraft = Omit<OrderedProgramExerciseWrite, "resistanceType"> & {
  resistanceType?: ResistanceType;
};

export function normalizeProgramExercises(
  exercises: CreateProgramInput["exercises"],
): ProgramExerciseDraft[] {
  return exercises.map((exercise, index) => ({
    exerciseCatalogId: exercise.catalogId,
    sortOrder: exercise.order ?? index,
    plannedSets: exercise.plannedSets,
    plannedRepsMin: exercise.plannedRepsMin ?? null,
    plannedRepsMax: exercise.plannedRepsMax ?? null,
    plannedRir: exercise.plannedRir ?? null,
    resistanceType: exercise.resistanceType,
    loadAccountingConfigSnapshot: null,
  }));
}
