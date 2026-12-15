/** The question asked before an exercise leaves a live-session edit: deleting it, or skipping its remaining planned sets. */
export function confirmExerciseRemoval(exercise: { snapshotExerciseName: string; sets: readonly unknown[] }, uk: boolean): boolean {
  const name = exercise.snapshotExerciseName;
  const message = exercise.sets.length > 0
    ? (uk ? `Завершити «${name}» і пропустити решту запланованих підходів?` : `Finish “${name}” and skip the remaining planned sets?`)
    : (uk ? `Видалити вправу «${name}» з тренування?` : `Delete “${name}” from this workout?`);
  return window.confirm(message);
}
