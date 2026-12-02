import { describe, expect, it } from "vitest";
import { CreateSetSchema, UpdateSetSchema, setOverrideMatchesResistanceCategory } from "@/modules/training/training.schema";
import { RESISTANCE } from "@/modules/training/training.constants";
import { setExecutionOverrideV1Schema } from "@/modules/training/load-accounting-v1";

describe("Stage 02 set input compatibility", () => {
  it("keeps the legacy scalar reps value when asymmetric execution is explicitly supplied", () => {
    const parsed = CreateSetSchema.safeParse({
      reps: 12,
      weightKg: 10,
      loadAccountingOverride: {
        reps: { kind: "asymmetric-per-side", left: 12, right: 10 },
      },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.reps).toBe(12);
    expect(parsed.data.loadAccountingOverride?.reps).toEqual({
      kind: "asymmetric-per-side", left: 12, right: 10,
    });
  });

  it("leaves ordinary legacy input untouched and accepts explicit override clearing", () => {
    const legacy = CreateSetSchema.safeParse({ reps: 12, weightKg: 10 });
    expect(legacy.success).toBe(true);
    if (legacy.success) expect(legacy.data.reps).toBe(12);
    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: null }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: { reps: { kind: "asymmetric-per-side", left: -1, right: 2 } } }).success).toBe(false);
  });

  it("accepts optional recorded rest intervals and leaves legacy sets unknown", () => {
    expect(CreateSetSchema.safeParse({ reps: 8, weightKg: 20, restBeforeSeconds: 90 }).success).toBe(true);
    expect(CreateSetSchema.safeParse({ reps: 8, weightKg: 20 }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({ restBeforeSeconds: null }).success).toBe(true);
    for (const value of [-1, 1.5, 86_401, Number.POSITIVE_INFINITY]) {
      expect(CreateSetSchema.safeParse({ reps: 8, weightKg: 20, restBeforeSeconds: value }).success).toBe(false);
      expect(UpdateSetSchema.safeParse({ restBeforeSeconds: value }).success).toBe(false);
    }
  });

  it("accepts finite non-negative BODYWEIGHT additional load only through the existing override", () => {
    const create = CreateSetSchema.safeParse({
      reps: 10,
      weightKg: null,
      bandNominalResistanceKg: null,
      loadAccountingOverride: { additionalLoadKg: 15 },
    });
    expect(create.success).toBe(true);
    if (create.success) {
      expect(create.data.weightKg).toBeNull();
      expect(create.data.bandNominalResistanceKg).toBeNull();
      expect(create.data.loadAccountingOverride).toEqual({ additionalLoadKg: 15 });
    }

    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: { additionalLoadKg: 15 } }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: null }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: { additionalLoadKg: 0 } }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: { additionalLoadKg: -0.1 } }).success).toBe(false);
    expect(UpdateSetSchema.safeParse({ loadAccountingOverride: { additionalLoadKg: Number.POSITIVE_INFINITY } }).success).toBe(false);
    expect(UpdateSetSchema.safeParse({
      loadAccountingOverride: { additionalLoadKg: 15, assistanceLoadKg: 5 },
    }).success).toBe(false);
  });

  it("bounds override writes at the engineering limit while preserving historical read compatibility", () => {
    expect(CreateSetSchema.safeParse({
      reps: 10_000,
      weightKg: null,
      loadAccountingOverride: { additionalLoadKg: 2_000 },
    }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({
      loadAccountingOverride: { additionalLoadKg: 2_000 },
    }).success).toBe(true);

    for (const value of [2_000.01, 1e308, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(CreateSetSchema.safeParse({
        reps: 10,
        weightKg: null,
        loadAccountingOverride: { additionalLoadKg: value },
      }).success).toBe(false);
      expect(UpdateSetSchema.safeParse({
        loadAccountingOverride: { assistanceLoadKg: value },
      }).success).toBe(false);
    }

    expect(setExecutionOverrideV1Schema.safeParse({ additionalLoadKg: 1e308 }).success).toBe(true);
    expect(setExecutionOverrideV1Schema.safeParse({ assistanceLoadKg: 1e308 }).success).toBe(true);
  });

  it("accepts signed V2 assistance and preserves V1 positive-magnitude read compatibility", () => {
    expect(CreateSetSchema.safeParse({
      reps: 8,
      weightKg: null,
      bandNominalResistanceKg: null,
      loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -22 },
    }).success).toBe(true);
    expect(UpdateSetSchema.safeParse({
      loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: 0 },
    }).success).toBe(true);
    for (const value of [0.1, 2_000.01, Number.POSITIVE_INFINITY]) {
      expect(UpdateSetSchema.safeParse({ loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: value } }).success).toBe(false);
    }
    expect(UpdateSetSchema.safeParse({
      loadAccountingOverride: { schemaVersion: 2, additionalLoadKg: 4, assistanceLoadKgSigned: -2 },
    }).success).toBe(false);
    expect(setExecutionOverrideV1Schema.safeParse({ assistanceLoadKg: 20 }).success).toBe(true);
  });

  it("matches signed assistance and additional load only to their resistance categories", () => {
    const signedAssistance = CreateSetSchema.parse({
      reps: 8,
      weightKg: null,
      loadAccountingOverride: { schemaVersion: 2, assistanceLoadKgSigned: -22 },
    }).loadAccountingOverride!;
    const additionalZero = CreateSetSchema.parse({
      reps: 8,
      weightKg: null,
      loadAccountingOverride: { additionalLoadKg: 0 },
    }).loadAccountingOverride!;

    expect(setOverrideMatchesResistanceCategory(signedAssistance, RESISTANCE.ASSISTANCE)).toBe(true);
    expect(setOverrideMatchesResistanceCategory(signedAssistance, RESISTANCE.BODYWEIGHT)).toBe(false);
    expect(setOverrideMatchesResistanceCategory(additionalZero, RESISTANCE.BODYWEIGHT)).toBe(true);
    expect(setOverrideMatchesResistanceCategory(additionalZero, RESISTANCE.ASSISTANCE)).toBe(false);

    const legacy = setExecutionOverrideV1Schema.parse({ assistanceLoadKg: 20 });
    expect(setOverrideMatchesResistanceCategory(legacy, RESISTANCE.ASSISTANCE)).toBe(true);
    expect(setOverrideMatchesResistanceCategory(legacy, RESISTANCE.BODYWEIGHT)).toBe(false);
  });
});
