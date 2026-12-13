import { describe, expect, it } from "vitest";
import {
  accountingDecimalToNumber,
  buildAccountingInputFingerprintV1,
  buildAccountingSnapshotPayloadV2,
  buildSessionLoadAccountingCalculationV1,
  reusableMassReferenceV1,
  type AccountingExerciseSourceV1,
} from "@/modules/training/training-accounting-candidate";
import { PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1, PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2 } from "@/modules/training/persisted-load-accounting-v1";
import {
  LEGACY_LOAD_INTERPRETATION_V1,
  type BodyweightReferenceV1,
} from "@/modules/training/load-accounting-v1";

const resolveKey = (snapshot: unknown, catalogKey: string | null | undefined) =>
  (snapshot as { stableKey?: string } | null)?.stableKey ?? catalogKey ?? null;

function exercise(overrides: Partial<AccountingExerciseSourceV1> = {}): AccountingExerciseSourceV1 {
  return {
    id: 1,
    sourceExerciseCatalogId: null,
    snapshotExerciseName: "Custom row",
    sortOrder: 0,
    resistanceType: "EXTERNAL_WEIGHT",
    muscleMappingSnapshot: null,
    loadAccountingConfigSnapshot: null,
    sourceExerciseCatalog: null,
    sets: [
      { id: 11, setNumber: 2, reps: 8, weightKg: { toNumber: () => 40 }, bandNominalResistanceKg: null, loadAccountingOverride: null },
      { id: 10, setNumber: 1, reps: 10, weightKg: { toNumber: () => 35 }, bandNominalResistanceKg: null, loadAccountingOverride: null },
    ],
    ...overrides,
  } as AccountingExerciseSourceV1;
}

const fingerprintInput = {
  localDate: "2026-12-09",
  timeZone: "Europe/Kyiv",
  timeZoneProvenance: "session-snapshot",
  massResolutionIdentity: "identity-a",
  historicalStableKey: resolveKey,
};

const unavailableMass: BodyweightReferenceV1 = {
  status: "unavailable", valueKg: null, localDate: "2026-12-09", source: null, sourceId: null,
};

const validConfig = {
  schemaVersion: 1,
  configVersion: "bodycast-test-config-v1",
  accountingKind: "external-complete-setup-per-movement",
  resistanceType: "external",
  loadInput: "complete-setup-kg",
  repsMeaning: "per-movement",
  inventoryCount: 1,
  loadedSides: 1,
  execution: "simultaneous",
  equipment: { equipmentId: "barbell", setupId: "standard" },
};

describe("training accounting candidate", () => {
  it("fingerprints sets independently of stored order and detects a changed load", () => {
    const base = buildAccountingInputFingerprintV1({ ...fingerprintInput, exercises: [exercise()] });
    const reordered = exercise({ sets: [...exercise().sets].reverse() });
    expect(buildAccountingInputFingerprintV1({ ...fingerprintInput, exercises: [reordered] })).toBe(base);

    const heavier = exercise({
      sets: exercise().sets.map((set) => ({ ...set, weightKg: { toNumber: () => 42.5 } })),
    });
    expect(buildAccountingInputFingerprintV1({ ...fingerprintInput, exercises: [heavier] })).not.toBe(base);
  });

  it("maps decimal-like values to numbers and keeps SQL nulls as null", () => {
    expect(accountingDecimalToNumber({ toNumber: () => 12.5 })).toBe(12.5);
    expect(accountingDecimalToNumber(null)).toBeNull();
  });

  it("builds ordered calculation rows with resolved identity, config provenance, resistance hints and set values", () => {
    const catalogExercise = exercise({
      id: 21,
      sourceExerciseCatalogId: 7,
      muscleMappingSnapshot: { stableKey: "flat_dumbbell_bench_press" },
      sourceExerciseCatalog: { stableKey: "flat_dumbbell_bench_press" },
      loadAccountingConfigSnapshot: validConfig,
      sortOrder: 3,
    });
    const legacyBandExercise = exercise({
      id: 22,
      sourceExerciseCatalogId: 8,
      muscleMappingSnapshot: null,
      sourceExerciseCatalog: { stableKey: "standing_hip_abduction_short_loop_band" },
      resistanceType: "EXTERNAL_WEIGHT",
      loadAccountingConfigSnapshot: {
        ...validConfig,
        configVersion: LEGACY_LOAD_INTERPRETATION_V1,
      },
      sets: [{ id: 23, setNumber: 1, reps: 6, weightKg: null,
        bandNominalResistanceKg: { toNumber: () => 9 }, loadAccountingOverride: null }],
    });
    const customBodyweightExercise = exercise({
      id: 24,
      sourceExerciseCatalogId: null,
      muscleMappingSnapshot: { legacy: true },
      sourceExerciseCatalog: null,
      resistanceType: "BODYWEIGHT",
      loadAccountingConfigSnapshot: { invalid: true },
      sets: [{ id: 25, setNumber: 1, reps: 3, weightKg: null,
        bandNominalResistanceKg: null, loadAccountingOverride: null }],
    });

    const calculation = buildSessionLoadAccountingCalculationV1({
      sessionId: 44,
      localDate: "2026-12-09",
      bodyweightReference: unavailableMass,
      exercises: [catalogExercise, legacyBandExercise, customBodyweightExercise],
      historicalStableKey: resolveKey,
    });

    expect(calculation.breakdown.rows).toHaveLength(4);
    expect(calculation.breakdown.rows.slice(0, 2)).toMatchObject([
      {
        sessionExerciseId: 21,
        exerciseOrder: 3,
        identityStatus: "canonical-snapshot",
        stableKey: "flat_dumbbell_bench_press",
        config: {
          sourceSnapshot: validConfig,
          provenance: { kind: "session-snapshot", version: "bodycast-test-config-v1", stableKey: "flat_dumbbell_bench_press" },
        },
        enteredLoad: { externalKg: 40, bandNominalKg: null },
      },
      {
        sessionExerciseId: 21,
        identityStatus: "canonical-snapshot",
        enteredLoad: { externalKg: 35, bandNominalKg: null },
      },
    ]);
    expect(calculation.breakdown.rows[2]).toMatchObject({
      identityStatus: "known-legacy",
      stableKey: "standing_hip_abduction_short_loop_band",
      config: { provenance: null, resolution: "unresolved" },
      enteredLoad: { externalKg: null, bandNominalKg: 9 },
    });
    expect(calculation.breakdown.rows[3]).toMatchObject({
      identityStatus: "ambiguous",
      stableKey: null,
      config: { sourceSnapshot: null, provenance: null, resolution: "unresolved" },
    });
  });

  it("reuses the newest previous bodyweight reference that is usable", () => {
    expect(reusableMassReferenceV1([])).toBeNull();
    expect(reusableMassReferenceV1([{ payloadVersion: "unknown-version", payload: {} }])).toBeNull();
    expect(reusableMassReferenceV1([
      { payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1, payload: null },
    ])).toBeNull();

    const result = buildSessionLoadAccountingCalculationV1({
      sessionId: 7, localDate: "2026-12-09", bodyweightReference: unavailableMass,
      exercises: [], historicalStableKey: resolveKey,
    });
    const reusableReference: BodyweightReferenceV1 = {
      status: "observed", valueKg: 72.4, localDate: "2026-12-09",
      source: "apple-health-shortcut", sourceId: "sample-1",
    };
    const validPayload = buildAccountingSnapshotPayloadV2({
      sessionId: 7,
      snapshotRevision: 1,
      accountingInputRevision: 1,
      effectiveAt: new Date("2026-12-09T10:00:00.000Z"),
      localDate: "2026-12-09",
      timeZone: "Europe/Kyiv",
      timeZoneProvenance: "session-snapshot",
      inputFingerprint: "a".repeat(64),
      massResolutionIdentity: "identity-a",
      massReference: reusableReference,
      result: result.result,
      breakdown: result.breakdown,
    });
    expect(reusableMassReferenceV1([
      { payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2, payload: validPayload },
      { payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1, payload: null },
    ])).toEqual(reusableReference);
    expect(reusableMassReferenceV1([
      { payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1, payload: validPayload },
    ])).toBeNull();
  });

  it("rejects a payload that fails strict validation instead of persisting it", () => {
    expect(() => buildAccountingSnapshotPayloadV2({
      sessionId: 1,
      snapshotRevision: 1,
      accountingInputRevision: 1,
      effectiveAt: new Date("2026-12-09T10:00:00.000Z"),
      localDate: "2026-12-09",
      timeZone: "Europe/Kyiv",
      timeZoneProvenance: "session-snapshot",
      inputFingerprint: "fp",
      massResolutionIdentity: "identity-a",
      massReference: {} as BodyweightReferenceV1,
      result: {} as never,
      breakdown: {} as never,
    })).toThrow("generated Stage 02 payload failed strict validation");
  });
});
