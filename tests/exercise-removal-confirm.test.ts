// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmExerciseRemoval } from "@/app/training/exercise-removal-confirm";

afterEach(() => vi.restoreAllMocks());

describe("confirmExerciseRemoval", () => {
  it("asks to delete an exercise without sets, in both languages, and returns the answer", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(confirmExerciseRemoval({ snapshotExerciseName: "Squat", sets: [] }, false)).toBe(false);
    expect(confirm).toHaveBeenLastCalledWith("Delete “Squat” from this workout?");
    confirm.mockReturnValue(true);
    expect(confirmExerciseRemoval({ snapshotExerciseName: "Присідання", sets: [] }, true)).toBe(true);
    expect(confirm).toHaveBeenLastCalledWith("Видалити вправу «Присідання» з тренування?");
  });

  it("asks to skip the remaining sets when sets were recorded", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    confirmExerciseRemoval({ snapshotExerciseName: "Squat", sets: [{}] }, false);
    expect(confirm).toHaveBeenLastCalledWith("Finish “Squat” and skip the remaining planned sets?");
    confirmExerciseRemoval({ snapshotExerciseName: "Присідання", sets: [{}] }, true);
    expect(confirm).toHaveBeenLastCalledWith("Завершити «Присідання» і пропустити решту запланованих підходів?");
  });
});
