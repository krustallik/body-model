import { describe, expect, it } from "vitest";
import {
  calculateLoadAccountingWithBreakdownV1,
  LEGACY_LOAD_CONFIGS_V1,
} from "@/modules/training/load-accounting-v1";
import {
  buildMassResolutionIdentity,
  PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1,
  PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
  persistedPayloadFromUnknown,
} from "@/modules/training/persisted-load-accounting-v1";
import { BODYWEIGHT_RESOLUTION_METHOD_V2 } from "@/modules/training/bodyweight-reference-v2";

function makeExternalPayload() {
  const localDate = "2026-09-24";
  const massReference = {
    status: "unavailable" as const,
    valueKg: null,
    localDate,
    source: null,
    sourceId: null,
  };
  const calculated = calculateLoadAccountingWithBreakdownV1({
    sessionId: 91,
    localDate,
    bodyweightReference: massReference,
    exercises: [{
      sessionExerciseId: 101,
      exerciseOrder: 0,
      exerciseName: "Hyperextension",
      identity: { status: "known-legacy", stableKey: "hyperextension" },
      resistanceHint: "external",
      configSnapshot: LEGACY_LOAD_CONFIGS_V1.hyperextension,
      sets: [{ strengthSetId: 201, setNumber: 1, reps: 2, weightKg: 5, bandNominalResistanceKg: null }],
    }],
  });
  return {
    schemaVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
    sessionId: 91,
    snapshotRevision: 1,
    accountingInputRevision: 1,
    effectiveAccountingAt: "2026-09-24T10:00:00.000Z",
    effectiveLocalDate: localDate,
    timeZone: "Europe/Bratislava",
    timeZoneProvenance: "user-selected",
    inputFingerprint: "a".repeat(64),
    accountingMethodVersion: calculated.result.methodVersion,
    massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
    massResolutionIdentity: buildMassResolutionIdentity({
      localDate,
      timeZone: "Europe/Bratislava",
      methodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
      reference: massReference,
    }),
    massReference,
    result: calculated.result,
    breakdown: calculated.breakdown,
  };
}

describe("versioned persisted load-accounting breakdown", () => {
  it("requires persisted session, exercise, and set identities before producing a breakdown", () => {
    const validExercise = {
      sessionExerciseId: 101,
      exerciseOrder: 0,
      exerciseName: "Hyperextension",
      identity: { status: "known-legacy" as const, stableKey: "hyperextension" },
      resistanceHint: "external" as const,
      configSnapshot: LEGACY_LOAD_CONFIGS_V1.hyperextension,
      sets: [{ strengthSetId: 201, setNumber: 1, reps: 2, weightKg: 5, bandNominalResistanceKg: null }],
    };
    const run = (sessionId: number, exercise = validExercise) => calculateLoadAccountingWithBreakdownV1({
      sessionId,
      localDate: "2026-09-24",
      exercises: [exercise],
    });

    expect(() => run(0)).toThrow("Stage 02 breakdown requires a persisted session id");
    expect(() => run(91.5)).toThrow("Stage 02 breakdown requires a persisted session id");
    expect(() => run(91, { ...validExercise, sessionExerciseId: 0 })).toThrow("Stage 02 breakdown requires persisted exercise identity and order");
    expect(() => run(91, { ...validExercise, exerciseOrder: -1 })).toThrow("Stage 02 breakdown requires persisted exercise identity and order");
    expect(() => run(91, { ...validExercise, exerciseName: "   " })).toThrow("Stage 02 breakdown requires persisted exercise identity and order");
    expect(() => run(91, { ...validExercise, sets: [{ ...validExercise.sets[0]!, strengthSetId: 0 }] }))
      .toThrow("Stage 02 breakdown requires persisted set identity and order");
    expect(() => run(91, { ...validExercise, sets: [{ ...validExercise.sets[0]!, setNumber: 0 }] }))
      .toThrow("Stage 02 breakdown requires persisted set identity and order");
  });

  it("preserves as-of model reference provenance and whether its uncertainty was reported", () => {
    const localDate = "2026-09-24";
    const reference = {
      status: "model-estimated" as const,
      valueKg: 81,
      localDate,
      source: "bodycast-as-of-model" as const,
      sourceId: "model-result-42",
      modelVersion: "bodyweight-reference-v2",
      uncertainty: { standardDeviationKg: 2.5 },
    };
    const calculate = (uncertainty: unknown | null) => calculateLoadAccountingWithBreakdownV1({
      sessionId: 92,
      localDate,
      bodyweightReference: { ...reference, uncertainty },
      exercises: [{
        sessionExerciseId: 102,
        exerciseOrder: 0,
        exerciseName: "Pull Up",
        identity: { status: "known-legacy", stableKey: "pull_up" },
        resistanceHint: "bodyweight",
        configSnapshot: LEGACY_LOAD_CONFIGS_V1.pull_up,
        sets: [{ strengthSetId: 202, setNumber: 1, reps: 6, weightKg: null, bandNominalResistanceKg: null }],
      }],
    });

    for (const [uncertainty, uncertaintyStatus] of [[reference.uncertainty, "reported"], [null, "not-reported"]] as const) {
      const result = calculate(uncertainty);
      expect(result.result.bodyweight.referenceVolume.provenance).toContainEqual(expect.objectContaining({
        kind: "bodycast-as-of-model",
        version: "bodyweight-reference-v2",
        sourceId: "model-result-42",
        localDate,
        uncertaintyStatus,
        stableKey: "pull_up",
      }));
      expect(result.breakdown.rows[0]?.contributions).toContainEqual(expect.objectContaining({
        category: "bodyweightReferenceVolume",
        availability: "available",
        value: 486,
      }));
    }
  });

  it("marks overflowing legacy additional load unavailable in both the aggregate and per-set breakdown", () => {
    const legacyOverride = { additionalLoadKg: 1e308 };
    const calculated = calculateLoadAccountingWithBreakdownV1({
      sessionId: 90,
      localDate: "2026-09-24",
      exercises: [{
        sessionExerciseId: 100,
        exerciseOrder: 0,
        exerciseName: "Pull Up",
        identity: { status: "known-legacy", stableKey: "pull_up" },
        resistanceHint: "bodyweight",
        configSnapshot: LEGACY_LOAD_CONFIGS_V1.pull_up,
        sets: [{
          strengthSetId: 200,
          setNumber: 1,
          reps: 10_000,
          weightKg: null,
          bandNominalResistanceKg: null,
          override: legacyOverride,
        }],
      }],
    });

    expect(calculated.result.additionalLoad).toMatchObject({
      value: null,
      availability: "unavailable",
      coverage: { omittedReasons: { "invalid-load": 1 } },
    });
    expect(calculated.breakdown.rows[0]?.contributions).toContainEqual(expect.objectContaining({
      category: "additionalLoad",
      value: null,
      availability: "unavailable",
      unavailableReason: "invalid-load",
    }));
    expect(legacyOverride).toEqual({ additionalLoadKg: 1e308 });
  });

  it("captures per-set category facts and keeps legacy aggregate payloads readable", () => {
    const localDate = "2026-09-24";
    const massReference = {
      status: "observed" as const,
      valueKg: 87,
      localDate,
      source: "apple-health-shortcut" as const,
      sourceId: "sample-87kg",
    };
    const calculated = calculateLoadAccountingWithBreakdownV1({
      sessionId: 91,
      localDate,
      bodyweightReference: massReference,
      exercises: [
        {
          sessionExerciseId: 101,
          exerciseOrder: 0,
          exerciseName: "Hyperextension",
          identity: { status: "known-legacy", stableKey: "hyperextension" },
          resistanceHint: "external",
          configSnapshot: LEGACY_LOAD_CONFIGS_V1.hyperextension,
          sets: [{ strengthSetId: 201, setNumber: 1, reps: 14, weightKg: 110, bandNominalResistanceKg: null }],
        },
        {
          sessionExerciseId: 102,
          exerciseOrder: 1,
          exerciseName: "Flat Dumbbell Fly",
          identity: { status: "known-legacy", stableKey: "flat_dumbbell_fly" },
          resistanceHint: "external",
          configSnapshot: LEGACY_LOAD_CONFIGS_V1.flat_dumbbell_fly,
          sets: [{
            strengthSetId: 202,
            setNumber: 1,
            reps: 12,
            weightKg: 10,
            bandNominalResistanceKg: null,
            override: { reps: { kind: "asymmetric-per-side", left: 12, right: 10 } },
          }],
        },
        {
          sessionExerciseId: 103,
          exerciseOrder: 2,
          exerciseName: "One Arm Seated Cable Row",
          identity: { status: "known-legacy", stableKey: "one_arm_seated_cable_row" },
          resistanceHint: "band-nominal",
          configSnapshot: LEGACY_LOAD_CONFIGS_V1.one_arm_seated_cable_row,
          sets: [{ strengthSetId: 203, setNumber: 1, reps: 30, weightKg: null, bandNominalResistanceKg: 92.34 }],
        },
        {
          sessionExerciseId: 104,
          exerciseOrder: 3,
          exerciseName: "Pull Up",
          identity: { status: "known-legacy", stableKey: "pull_up" },
          resistanceHint: "bodyweight",
          configSnapshot: LEGACY_LOAD_CONFIGS_V1.pull_up,
          sets: [{ strengthSetId: 204, setNumber: 1, reps: 18, weightKg: null, bandNominalResistanceKg: null }],
        },
      ],
    });

    expect(calculated.result.externalLoadVolume.value).toBe(1760);
    expect(calculated.result.bandNominalIndex.perLoggedSide.value).toBeCloseTo(2770.2, 10);
    expect(calculated.result.bodyweight.referenceVolume.value).toBe(1566);

    const rows = calculated.breakdown.rows;
    const hyperextension = rows.find(({ stableKey }) => stableKey === "hyperextension")!;
    expect(hyperextension).toMatchObject({
      sessionId: 91,
      sessionExerciseId: 101,
      exerciseOrder: 0,
      strengthSetId: 201,
      setNumber: 1,
      scalarReps: 14,
      enteredLoad: { externalKg: 110, bandNominalKg: null },
      config: { resolved: { implementsPerMovement: 1 }, provenance: { version: "bodycast-historical-load-entry-v1" } },
      mechanics: { inventoryCount: 1, loadedSides: 2, effectiveMultiplier: 1 },
      contributions: [{
        category: "externalLoadVolume",
        basis: "per-implement-kg",
        value: 1540,
        effectiveMultiplier: 1,
        availability: "available",
      }],
    });

    const asymmetric = rows.find(({ stableKey }) => stableKey === "flat_dumbbell_fly")!;
    expect(asymmetric.scalarReps).toBe(12);
    expect(asymmetric.effectiveReps).toBe(22);
    expect(asymmetric.asymmetricReps).toEqual({ left: 12, right: 10 });
    expect(asymmetric.contributions).toContainEqual(expect.objectContaining({
      category: "externalLoadVolume",
      basis: "per-implement-kg",
      value: 220,
      availability: "available",
    }));

    const band = rows.find(({ stableKey }) => stableKey === "one_arm_seated_cable_row")!;
    expect(band).toMatchObject({
      enteredLoad: { externalKg: null, bandNominalKg: 92.34 },
      mechanics: { loadedSides: 2, effectiveMultiplier: 1 },
      config: { resolved: { loadInput: "nominal-kg-per-logged-side" } },
    });
    expect(band.contributions.find(({ category }) => category === "bandNominalPerLoggedSide"))
      .toMatchObject({ basis: "nominal-kg-per-logged-side", availability: "available" });
    expect(band.contributions.find(({ category }) => category === "bandNominalPerLoggedSide")?.value)
      .toBeCloseTo(2770.2, 10);

    const pullUp = rows.find(({ stableKey }) => stableKey === "pull_up")!;
    expect(pullUp.contributions).toContainEqual(expect.objectContaining({
      category: "bodyweightReferenceVolume",
      basis: "bodyweight-reference",
      value: 1566,
      effectiveMultiplier: 1,
      availability: "available",
      provenance: expect.arrayContaining([expect.objectContaining({
        kind: "bodyweight-observation",
        version: "apple-health-shortcut",
        sourceId: "sample-87kg",
        localDate,
      })]),
    }));
    expect(pullUp.contributions).toContainEqual(expect.objectContaining({
      category: "bodyweightSets",
      basis: "sets",
      value: 1,
      unit: "sets",
    }));
    expect(pullUp.contributions).toContainEqual(expect.objectContaining({
      category: "additionalLoad",
      basis: "additional-load-kg",
      value: null,
      availability: "unavailable",
      unavailableReason: "missing-load",
    }));

    const massResolutionIdentity = buildMassResolutionIdentity({
      localDate,
      timeZone: "Europe/Bratislava",
      methodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
      reference: massReference,
    });
    const payload = {
      schemaVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
      sessionId: 91,
      snapshotRevision: 1,
      accountingInputRevision: 1,
      effectiveAccountingAt: "2026-09-24T10:00:00.000Z",
      effectiveLocalDate: localDate,
      timeZone: "Europe/Bratislava",
      timeZoneProvenance: "user-selected",
      inputFingerprint: "a".repeat(64),
      accountingMethodVersion: calculated.result.methodVersion,
      massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
      massResolutionIdentity,
      massReference,
      result: calculated.result,
      breakdown: calculated.breakdown,
    };
    expect(persistedPayloadFromUnknown(payload)).toEqual(payload);

    const legacyPayload = Object.fromEntries(Object.entries(payload).filter(([key]) => key !== "breakdown"));
    expect(persistedPayloadFromUnknown({
      ...legacyPayload,
      schemaVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1,
    })).toEqual({
      ...legacyPayload,
      schemaVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V1,
    });
    expect(persistedPayloadFromUnknown(payload)).not.toBeNull();
  });

  it("persists symmetric band reps as separate left and right contributions", () => {
    const localDate = "2026-09-24";
    const config = {
      ...LEGACY_LOAD_CONFIGS_V1.one_arm_seated_cable_row,
      configVersion: "band-per-side-symmetric-reps-v1",
      accountingKind: "band-nominal-per-side" as const,
      repsMeaning: "per-side" as const,
    };
    const calculated = calculateLoadAccountingWithBreakdownV1({
      sessionId: 92,
      localDate,
      exercises: [{
        sessionExerciseId: 102,
        exerciseOrder: 0,
        exerciseName: "One Arm Seated Cable Row",
        identity: { status: "known-legacy", stableKey: "one_arm_seated_cable_row" },
        resistanceHint: "band-nominal",
        configSnapshot: config,
        sets: [{ strengthSetId: 202, setNumber: 1, reps: 12, weightKg: null, bandNominalResistanceKg: 20 }],
      }],
    });
    const row = calculated.breakdown.rows[0]!;
    expect(row.scalarReps).toBe(12);
    expect(row.effectiveReps).toBe(24);
    expect(row.asymmetricReps).toBeNull();
    expect(row.contributions).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "bandNominalLeftSide", value: 240, availability: "available" }),
      expect.objectContaining({ category: "bandNominalRightSide", value: 240, availability: "available" }),
    ]));
    expect(row.contributions.some(({ category }) => category === "bandNominalPerLoggedSide")).toBe(false);
    expect(calculated.result.bandNominalIndex.leftSide.value! + calculated.result.bandNominalIndex.rightSide.value!)
      .toBe(480);
  });

  it("keeps asymmetric band contributions and marks missing reps unavailable", () => {
    const config = LEGACY_LOAD_CONFIGS_V1.cable_leg_curl;
    const calculated = calculateLoadAccountingWithBreakdownV1({
      sessionId: 93,
      localDate: "2026-09-24",
      exercises: [{
        sessionExerciseId: 103,
        exerciseOrder: 0,
        exerciseName: "Cable Leg Curl",
        identity: { status: "known-legacy", stableKey: "cable_leg_curl" },
        resistanceHint: "band-nominal",
        configSnapshot: config,
        sets: [
          {
            strengthSetId: 203,
            setNumber: 1,
            reps: 12,
            weightKg: null,
            bandNominalResistanceKg: 20,
            override: {
              repsMeaning: "per-side",
              reps: { kind: "asymmetric-per-side", left: 12, right: 10 },
            },
          },
          {
            strengthSetId: 204,
            setNumber: 2,
            reps: null,
            weightKg: null,
            bandNominalResistanceKg: 20,
          },
        ],
      }],
    });

    expect(calculated.result.bandNominalIndex.leftSide.value).toBe(240);
    expect(calculated.result.bandNominalIndex.rightSide.value).toBe(200);
    expect(calculated.breakdown.rows[0]?.contributions).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "bandNominalLeftSide", value: 240, availability: "available" }),
      expect.objectContaining({ category: "bandNominalRightSide", value: 200, availability: "available" }),
    ]));
    expect(calculated.breakdown.rows[1]?.contributions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        category: "bandNominalPerLoggedSide",
        value: null,
        availability: "unavailable",
        unavailableReason: "missing-repetitions",
      }),
    ]));
    expect(calculated.result.bandNominalIndex.perLoggedSide.coverage.omittedReasons)
      .toEqual({ "asymmetric-side-breakdown": 1, "missing-repetitions": 1 });
    expect(calculated.result.bandNominalIndex.leftSide.coverage.omittedReasons).toEqual({});
    expect(calculated.result.bandNominalIndex.rightSide.coverage.omittedReasons).toEqual({});
  });

  it.each([
    { name: "category and basis mismatch", patch: { basis: "sets", unit: "sets" } },
    { name: "category and unit mismatch", patch: { unit: "sets" } },
    { name: "basis and unit mismatch", patch: { basis: "bodyweight-reference" } },
    { name: "unknown category", patch: { category: "mixedTotal" } },
    { name: "unknown basis", patch: { basis: "ordinaryTonnageKg" } },
    { name: "unknown unit", patch: { unit: "kilograms" } },
  ])("rejects V2 $name", ({ patch }) => {
    const candidate = structuredClone(makeExternalPayload()) as unknown as {
      breakdown: { rows: Array<{ contributions: Array<{ category: string; basis: string; unit: string }> }> };
    };
    const external = candidate.breakdown.rows[0]!.contributions.find(({ category }) =>
      category === "externalLoadVolume");
    if (!external) throw new Error("parser fixture is missing its external contribution");
    Object.assign(external, patch);

    expect(persistedPayloadFromUnknown(candidate)).toBeNull();
  });
});
