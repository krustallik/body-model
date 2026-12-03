import { describe, expect, it, vi } from "vitest";
import { RESISTANCE, TRAINING_LIMITS } from "@/modules/training/training.constants";
import {
  setExecutionOverrideWriteSchema,
  setExecutionOverrideWriteV1Schema,
  setOverrideMatchesResistanceCategory,
  StartSessionSchema,
  UpdateSessionExerciseSchema,
} from "@/modules/training/training.schema";
import { TrainingService } from "@/modules/training/training.service";
import { validateSetFields } from "@/modules/training/training.set-validation";

describe("training write validation contracts", () => {
  it("rejects write-only V1 load overrides above the limit while allowing the limit", () => {
    expect(setExecutionOverrideWriteV1Schema.safeParse({ additionalLoadKg: TRAINING_LIMITS.maxLoadKg }).success)
      .toBe(true);
    expect(setExecutionOverrideWriteV1Schema.safeParse({ additionalLoadKg: TRAINING_LIMITS.maxLoadKg + 1 }).success)
      .toBe(false);
    expect(setExecutionOverrideWriteV1Schema.safeParse({ assistanceLoadKg: TRAINING_LIMITS.maxLoadKg + 1 }).success)
      .toBe(false);
  });

  it("rejects excessive legacy and signed load overrides on writes", () => {
    expect(setExecutionOverrideWriteSchema.safeParse({}).success).toBe(true);
    expect(setExecutionOverrideWriteSchema.safeParse({ additionalLoadKg: TRAINING_LIMITS.maxLoadKg + 1 }).success)
      .toBe(false);
    expect(setExecutionOverrideWriteSchema.safeParse({ assistanceLoadKg: TRAINING_LIMITS.maxLoadKg + 1 }).success)
      .toBe(false);
    expect(setExecutionOverrideWriteSchema.safeParse({
      schemaVersion: 2,
      assistanceLoadKgSigned: -(TRAINING_LIMITS.maxLoadKg + 1),
    }).success)
      .toBe(false);
    expect(setExecutionOverrideWriteSchema.safeParse({
      schemaVersion: 2,
      assistanceLoadKgSigned: -TRAINING_LIMITS.maxLoadKg,
    }).success)
      .toBe(true);
    expect(setExecutionOverrideWriteSchema.safeParse({
      schemaVersion: 2,
      assistanceLoadKgSigned: undefined,
    }).success)
      .toBe(true);
  });

  it("accepts each supported exercise update field and rejects an empty patch", () => {
    for (const patch of [
      { plannedSets: 0 },
      { resistanceType: RESISTANCE.EXTERNAL_WEIGHT },
      { confirmResistanceChange: true },
      { order: 0 },
    ]) {
      expect(UpdateSessionExerciseSchema.safeParse(patch).success).toBe(true);
    }
    expect(UpdateSessionExerciseSchema.safeParse({}).success).toBe(false);
  });

  it("keeps bodyweight override semantics aligned with the selected resistance category", () => {
    expect(setOverrideMatchesResistanceCategory(
      { schemaVersion: 2, assistanceLoadKgSigned: -10 },
      RESISTANCE.BODYWEIGHT,
    )).toBe(false);
    expect(setOverrideMatchesResistanceCategory(
      { assistanceLoadKg: 10 },
      RESISTANCE.BODYWEIGHT,
    )).toBe(false);
    expect(setOverrideMatchesResistanceCategory(
      { additionalLoadKg: 10 },
      RESISTANCE.ASSISTANCE,
    )).toBe(false);
    expect(setOverrideMatchesResistanceCategory(
      { additionalLoadKg: 10 },
      RESISTANCE.EXTERNAL_WEIGHT,
    )).toBe(false);
  });

  it("allows per-side nominal loads only for resistance-band exercises", () => {
    expect(setOverrideMatchesResistanceCategory(
      { loadInput: "complete-setup-kg" },
      RESISTANCE.RESISTANCE_BAND,
    )).toBe(false);
    expect(setOverrideMatchesResistanceCategory(
      { loadInput: "nominal-kg-per-logged-side" },
      RESISTANCE.RESISTANCE_BAND,
    )).toBe(true);
    expect(setOverrideMatchesResistanceCategory(
      { loadInput: "nominal-kg-per-logged-side" },
      RESISTANCE.EXTERNAL_WEIGHT,
    )).toBe(false);
    expect(setOverrideMatchesResistanceCategory({}, RESISTANCE.EXTERNAL_WEIGHT)).toBe(true);
  });

  it("rejects an invalid session timezone while preserving the legacy omission", () => {
    expect(StartSessionSchema.safeParse({ programId: 1, timeZone: "Mars/Olympus" }).success).toBe(false);
  });

  it("rejects set reps and loads outside the validated input domain", () => {
    expect(validateSetFields(RESISTANCE.EXTERNAL_WEIGHT, { reps: 0 }).ok).toBe(false);
    expect(validateSetFields(RESISTANCE.EXTERNAL_WEIGHT, { reps: TRAINING_LIMITS.maxReps + 1 }).ok).toBe(false);
    expect(validateSetFields(RESISTANCE.EXTERNAL_WEIGHT, { reps: 1, weightKg: -1 }).ok).toBe(false);
    expect(validateSetFields(RESISTANCE.EXTERNAL_WEIGHT, {
      reps: 1,
      weightKg: TRAINING_LIMITS.maxLoadKg + 1,
    }).ok).toBe(false);
    expect(validateSetFields(RESISTANCE.RESISTANCE_BAND, { reps: 1, bandNominalResistanceKg: -1 }).ok).toBe(false);
    expect(validateSetFields(RESISTANCE.RESISTANCE_BAND, {
      reps: 1,
      bandNominalResistanceKg: TRAINING_LIMITS.maxLoadKg + 1,
    }).ok).toBe(false);
  });

  it("rejects load fields for assistance exercises and unknown resistance values", () => {
    expect(validateSetFields(RESISTANCE.ASSISTANCE, { reps: 5, weightKg: 10 }).ok).toBe(false);
    expect(validateSetFields("unknown" as typeof RESISTANCE.EXTERNAL_WEIGHT, { reps: 5 }).ok).toBe(false);
  });
});

describe("TrainingService catalog options", () => {
  it("passes the profile scope and active-only choice through to the repository", async () => {
    const listCatalog = vi.fn().mockResolvedValue([]);
    const service = new TrainingService({} as never, { listCatalog } as never);

    await service.listCatalog({ profileId: 42 });
    await service.listCatalog({ profileId: 42, includeInactive: true });

    expect(listCatalog).toHaveBeenNthCalledWith(1, { profileId: 42, activeOnly: true });
    expect(listCatalog).toHaveBeenNthCalledWith(2, { profileId: 42, activeOnly: false });
  });
});
