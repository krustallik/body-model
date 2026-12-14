import { describe, expect, it } from "vitest";
import { normalizeProgramExercises } from "@/modules/training/program-exercise-draft";

describe("normalizeProgramExercises", () => {
  it("keeps an omitted resistance type undefined so the catalog decides it", () => {
    const [row] = normalizeProgramExercises([{ catalogId: 7, plannedSets: 3 } as never]);
    expect(row?.resistanceType).toBeUndefined();
    expect(row?.exerciseCatalogId).toBe(7);
    expect(row?.plannedSets).toBe(3);
  });

  it("keeps a resistance type the client sent", () => {
    const [row] = normalizeProgramExercises([{ catalogId: 7, plannedSets: 3, resistanceType: "BODYWEIGHT" } as never]);
    expect(row?.resistanceType).toBe("BODYWEIGHT");
  });

  it("uses the array index as sort order and null for missing optional fields", () => {
    const rows = normalizeProgramExercises([
      { catalogId: 1, plannedSets: 2 } as never,
      { catalogId: 2, plannedSets: 4, order: 9, plannedRepsMin: 5 } as never,
    ]);
    expect(rows[0]?.sortOrder).toBe(0);
    expect(rows[0]?.plannedRepsMin).toBeNull();
    expect(rows[1]?.sortOrder).toBe(9);
    expect(rows[1]?.plannedRepsMin).toBe(5);
    expect(rows[1]?.loadAccountingConfigSnapshot).toBeNull();
  });
});
