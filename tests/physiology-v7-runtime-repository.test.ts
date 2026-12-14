import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runtimeStateFromStructuralStateV7 } from "@/model/physiology-v7/daily-runtime-v7";
import { rebuildPhysiologyRangeV7 } from "@/model/physiology-v7/rebuild-v7";
import { PhysiologyV7RuntimeRepository } from "@/modules/model-episodes/physiology-v7-runtime.repository";

function emptyDelegate() {
  return { findMany: async () => [] };
}

function measurementRow(input: {
  id: number; measuredOn: string; enteredAt: string; weightKg: number; bodyFatPercent: number;
  deviceModel?: string; weightUncertaintyKg?: number | null;
  bodyFatUncertaintyPercentagePoints?: number | null; uncertaintyBasis?: string;
}) {
  const decimalValue = (value: number | null) => value === null ? null : ({ toNumber: () => value });
  return {
    id: input.id,
    measuredOn: new Date(`${input.measuredOn}T00:00:00.000Z`),
    enteredAt: new Date(input.enteredAt),
    source: "INBODY",
    deviceModel: input.deviceModel ?? "InBody 770",
    protocolNotes: null,
    weightKg: decimalValue(input.weightKg),
    bodyFatPercent: decimalValue(input.bodyFatPercent),
    weightUncertaintyKg: decimalValue(input.weightUncertaintyKg === undefined ? 0.2 : input.weightUncertaintyKg),
    bodyFatUncertaintyPercentagePoints: decimalValue(input.bodyFatUncertaintyPercentagePoints === undefined
      ? 2.8 : input.bodyFatUncertaintyPercentagePoints),
    uncertaintyBasis: input.uncertaintyBasis ?? "published-study",
    schemaVersion: 1,
  };
}

describe("Physiology V7 runtime observation loading", () => {
  it("causally applies late weigh-ins from receipt day onward without changing compartments", async () => {
    const snapshots = [
      { id: 1, date: "2033-04-01", receivedAt: new Date("2033-04-01T06:00:00.000Z"), syncedAt: null, steps: null, weightKg: 80 },
      { id: 2, date: "2033-04-02", receivedAt: new Date("2033-04-02T06:00:00.000Z"), syncedAt: null, steps: null, weightKg: 79.5 },
      { id: 3, date: "2033-04-03", receivedAt: new Date("2033-04-03T06:00:00.000Z"), syncedAt: null, steps: null, weightKg: 79.2 },
      // A correction at the exclusive Apr 4 cutoff is unavailable to Apr 3, but available Apr 4.
      { id: 4, date: "2033-04-02", receivedAt: new Date("2033-04-04T00:00:00.000Z"), syncedAt: null, steps: null, weightKg: 82 },
    ];
    const client = {
      dailyHealthData: emptyDelegate(),
      healthSyncSnapshot: { findMany: async () => snapshots },
      healthActivityInterval: emptyDelegate(),
      workout: emptyDelegate(),
      heartRateSample: emptyDelegate(),
      restingHeartRateSample: emptyDelegate(),
      sleepSegment: emptyDelegate(),
      strengthDiarySession: emptyDelegate(),
      bodyCompositionReferenceMeasurement: emptyDelegate(),
    } as unknown as PrismaClient;
    const repository = new PhysiologyV7RuntimeRepository(client);
    const common = {
      profileId: 1,
      fromDate: "2033-04-01",
      historyFromDate: "2033-04-01",
      timeZone: "UTC",
    };
    const throughApr3 = await repository.loadRangeSources({ ...common, toDate: "2033-04-03" });
    const throughApr4 = await repository.loadRangeSources({ ...common, toDate: "2033-04-04" });
    const priorApr3State = throughApr3.days.at(-1)!.weightFilterAsOf!.state;
    const fullApr3State = throughApr4.days.find((day) => day.date === "2033-04-03")!.weightFilterAsOf!.state;
    const fullApr4State = throughApr4.days.find((day) => day.date === "2033-04-04")!.weightFilterAsOf!.state;

    expect(fullApr3State).toEqual(priorApr3State);
    expect(fullApr4State).not.toEqual(priorApr3State);
    expect(throughApr4.days.find((day) => day.date === "2033-04-04")!.weightFilterAsOf)
      .toMatchObject({ observationCount: 3, latestObservationDate: "2033-04-03" });

    const initialState = runtimeStateFromStructuralStateV7({
      fatMassKg: 24,
      skeletalMuscleKg: 31,
      otherLeanTissueKg: 19,
      glycogenKg: 0.5,
      glycogenWaterKg: 1.35,
      ecfDeviationKg: 0,
      transientExerciseWaterKg: 0,
      adaptiveThermogenesisKcalPerDay: 0,
      weightFilterState: null,
    });
    const rebuilt = rebuildPhysiologyRangeV7({
      fromDate: common.fromDate,
      toDate: "2033-04-04",
      initialState,
      sources: throughApr4,
    });
    expect(rebuilt.days[3]!.resultingState.weightFilterState).toEqual(fullApr4State);
    expect(rebuilt.days[3]!.resultingState.compartments).toEqual(rebuilt.days[2]!.resultingState.compartments);
  });

  it("keeps noisy InBody references in forward-only, entry-time-aware V7 snapshots without changing physiology", async () => {
    const client = {
      dailyHealthData: emptyDelegate(),
      healthSyncSnapshot: emptyDelegate(),
      healthActivityInterval: emptyDelegate(),
      workout: emptyDelegate(),
      heartRateSample: emptyDelegate(),
      restingHeartRateSample: emptyDelegate(),
      sleepSegment: emptyDelegate(),
      strengthDiarySession: emptyDelegate(),
      bodyCompositionReferenceMeasurement: {
        findMany: async () => [
          measurementRow({
            id: 11,
            measuredOn: "2033-04-02",
            enteredAt: "2033-04-02T12:00:00.000Z",
            weightKg: 80,
            bodyFatPercent: 20,
            deviceModel: "InBody 580",
            weightUncertaintyKg: null,
            bodyFatUncertaintyPercentagePoints: null,
            uncertaintyBasis: "unquantified",
          }),
          // A retrospective entry must not leak into snapshots computed before it was entered.
          measurementRow({ id: 12, measuredOn: "2033-04-02", enteredAt: "2033-04-04T12:00:00.000Z", weightKg: 79.8, bodyFatPercent: 19.8 }),
          // A future measurement date is never visible to earlier model days.
          measurementRow({ id: 13, measuredOn: "2033-04-04", enteredAt: "2033-04-03T12:00:00.000Z", weightKg: 79.7, bodyFatPercent: 19.7 }),
        ],
      },
    } as unknown as PrismaClient;
    const repository = new PhysiologyV7RuntimeRepository(client);
    const sources = await repository.loadRangeSources({
      profileId: 1,
      fromDate: "2033-04-01",
      toDate: "2033-04-04",
      historyFromDate: "2033-04-01",
      timeZone: "UTC",
    });
    const referencesByDate = sources.days.map((day) => [day.date, day.bodyCompositionReferences ?? []] as const);
    expect(referencesByDate).toMatchObject([
      ["2033-04-01", []],
      ["2033-04-02", [{ measurementId: 11 }]],
      ["2033-04-03", [{ measurementId: 11 }]],
      ["2033-04-04", [{ measurementId: 11 }, { measurementId: 12 }, { measurementId: 13 }]],
    ]);

    const initialState = runtimeStateFromStructuralStateV7({
      fatMassKg: 24, skeletalMuscleKg: 31, otherLeanTissueKg: 19,
      glycogenKg: 0.5, glycogenWaterKg: 1.35, ecfDeviationKg: 0,
      transientExerciseWaterKg: 0, adaptiveThermogenesisKcalPerDay: 0, weightFilterState: null,
    });
    const rebuilt = rebuildPhysiologyRangeV7({
      fromDate: "2033-04-01", toDate: "2033-04-04", initialState, sources,
    });
    const withoutReferences = rebuildPhysiologyRangeV7({
      fromDate: "2033-04-01",
      toDate: "2033-04-04",
      initialState,
      sources: {
        ...sources,
        days: sources.days.map((day) => ({ ...day, bodyCompositionReferences: undefined })),
      },
    });
    expect(rebuilt.days[0]!.observations).not.toHaveProperty("bodyCompositionReferenceSnapshot");
    expect(rebuilt.days[1]!.observations.bodyCompositionReferenceSnapshot).toMatchObject({
      schemaVersion: 1,
      references: [{
        measurementId: 11,
        measuredOn: "2033-04-02",
        source: "INBODY",
        deviceModel: "InBody 580",
        weightKg: 80,
        bodyFatPercent: 20,
        uncertainty: {
          basis: "unquantified",
          weightStandardDeviationKg: null,
          bodyFatStandardDeviationPercentagePoints: null,
        },
        derived: { fatMassKg: 16, fatFreeMassKg: 64 },
      }],
    });
    expect(rebuilt.days.map(({ resultingState }) => resultingState.compartments))
      .toEqual(withoutReferences.days.map(({ resultingState }) => resultingState.compartments));
    expect(rebuilt.days[0]!.scientificFingerprint).toBe(withoutReferences.days[0]!.scientificFingerprint);
    expect(rebuilt.days[1]!.scientificFingerprint).not.toBe(withoutReferences.days[1]!.scientificFingerprint);
  });

  it("retains the prior observation filter when the as-of range has no immutable scale rows", async () => {
    const client = {
      dailyHealthData: emptyDelegate(),
      healthSyncSnapshot: emptyDelegate(),
      healthActivityInterval: emptyDelegate(),
      workout: emptyDelegate(),
      heartRateSample: emptyDelegate(),
      restingHeartRateSample: emptyDelegate(),
      sleepSegment: emptyDelegate(),
      strengthDiarySession: emptyDelegate(),
      bodyCompositionReferenceMeasurement: emptyDelegate(),
    } as unknown as PrismaClient;
    const repository = new PhysiologyV7RuntimeRepository(client);
    const result = await repository.loadRangeSources({
      profileId: 1,
      fromDate: "2033-04-01",
      toDate: "2033-04-01",
      historyFromDate: "2033-04-01",
      timeZone: "UTC",
    });
    expect(result.days[0]!.weightFilterAsOf).toBeNull();
    const rebuilt = rebuildPhysiologyRangeV7({
      fromDate: "2033-04-01",
      toDate: "2033-04-01",
      initialState: runtimeStateFromStructuralStateV7({
        fatMassKg: 24,
        skeletalMuscleKg: 31,
        otherLeanTissueKg: 19,
        glycogenKg: 0.5,
        glycogenWaterKg: 1.35,
        ecfDeviationKg: 0,
        transientExerciseWaterKg: 0,
        adaptiveThermogenesisKcalPerDay: 0,
        weightFilterState: { estimatedWeightKg: 80, varianceKg2: 0.2 },
      }),
      sources: result,
    });
    expect(rebuilt.finalState.weightFilterState?.estimatedWeightKg).toBe(80);
    expect(rebuilt.finalState.weightFilterState?.varianceKg2).toBeCloseTo(0.21, 12);
  });
});

describe("Physiology V7 runtime heart rate switch", () => {
  function clientWith(preferences: unknown) {
    const heartRateFindMany = vi.fn(async () => [{ date: "2033-04-02", timestamp: new Date("2033-04-02T10:00:00.000Z"), bpm: 120, source: "watch" }]);
    const restingFindMany = vi.fn(async () => [{ date: "2033-04-02" }]);
    const client = {
      profile: { findUnique: async () => ({ healthSyncPreferences: preferences, stepLengthCm: null }) },
      dailyHealthData: emptyDelegate(),
      healthSyncSnapshot: emptyDelegate(),
      healthActivityInterval: emptyDelegate(),
      workout: emptyDelegate(),
      heartRateSample: { findMany: heartRateFindMany },
      restingHeartRateSample: { findMany: restingFindMany },
      sleepSegment: emptyDelegate(),
      strengthDiarySession: emptyDelegate(),
      bodyCompositionReferenceMeasurement: emptyDelegate(),
    } as unknown as PrismaClient;
    return { client, heartRateFindMany, restingFindMany };
  }
  const range = { profileId: 1, fromDate: "2033-04-01", toDate: "2033-04-03", historyFromDate: "2033-04-01", timeZone: "UTC" };

  it("loads the sources without reading heart rate when the switch is off", async () => {
    const { client, heartRateFindMany, restingFindMany } = clientWith({ heartRate: false });
    const sources = await new PhysiologyV7RuntimeRepository(client).loadRangeSources(range);
    expect(heartRateFindMany).not.toHaveBeenCalled();
    // Resting heart rate cannot be on without heart rate, so it is not read either.
    expect(restingFindMany).not.toHaveBeenCalled();
    expect(sources.days).toHaveLength(3);
  });

  it("loads and rebuilds the model with every optional switch off", async () => {
    const { client, heartRateFindMany, restingFindMany } = clientWith({
      watchForStrengthTraining: false, stepperSync: false, heartRate: false, restingHeartRate: false,
      sleepDuration: false, sleepPhases: false, walkingDistance: false,
    });
    const sources = await new PhysiologyV7RuntimeRepository(client).loadRangeSources(range);
    expect(heartRateFindMany).not.toHaveBeenCalled();
    expect(restingFindMany).not.toHaveBeenCalled();
    const rebuilt = rebuildPhysiologyRangeV7({
      fromDate: range.fromDate,
      toDate: range.toDate,
      initialState: runtimeStateFromStructuralStateV7({
        fatMassKg: 24, skeletalMuscleKg: 31, otherLeanTissueKg: 19, glycogenKg: 0.5, glycogenWaterKg: 1.35,
        ecfDeviationKg: 0, transientExerciseWaterKg: 0, adaptiveThermogenesisKcalPerDay: 0, weightFilterState: null,
      }),
      sources,
    });
    expect(rebuilt.days).toHaveLength(3);
    // With no pulse, sleep or resting heart rate the model still produces a state for every day.
    for (const day of rebuilt.days) expect(day.resultingState.compartments.fatMassKg.availability).toBe("available");
  });

  it("still reads heart rate when the switch is on, and reads resting heart rate only when its own switch is on", async () => {
    const on = clientWith({});
    await new PhysiologyV7RuntimeRepository(on.client).loadRangeSources(range);
    expect(on.heartRateFindMany).toHaveBeenCalled();
    expect(on.restingFindMany).toHaveBeenCalled();

    const restingOff = clientWith({ restingHeartRate: false });
    await new PhysiologyV7RuntimeRepository(restingOff.client).loadRangeSources(range);
    expect(restingOff.heartRateFindMany).toHaveBeenCalled();
    expect(restingOff.restingFindMany).not.toHaveBeenCalled();
  });
});
