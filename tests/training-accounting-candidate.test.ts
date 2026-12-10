import { describe, expect, it } from "vitest";
import {
  accountingDecimalToNumber,
  buildAccountingInputFingerprintV1,
  buildAccountingSnapshotPayloadV2,
  reusableMassReferenceV1,
  type AccountingExerciseSourceV1,
} from "@/modules/training/training-accounting-candidate";
import { PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1 } from "@/modules/training/persisted-load-accounting-v1";
import type { BodyweightReferenceV1 } from "@/modules/training/load-accounting-v1";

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

  it("reuses the newest previous bodyweight reference that is usable", () => {
    expect(reusableMassReferenceV1([])).toBeNull();
    expect(reusableMassReferenceV1([{ payloadVersion: "unknown-version", payload: {} }])).toBeNull();
    expect(reusableMassReferenceV1([
      { payloadVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1, payload: null },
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
