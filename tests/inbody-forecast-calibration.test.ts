import { beforeEach, describe, expect, it, vi } from "vitest";

const repositories = vi.hoisted(() => ({
  getActive: vi.fn(),
  getById: vi.fn(),
  loadSources: vi.fn(),
  loadCurrentEnsemble: vi.fn(),
}));

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    getActive = repositories.getActive;
    getById = repositories.getById;
    loadSources = repositories.loadSources;
  },
}));
vi.mock("@/modules/model-recovery/model-recovery.repository", () => ({
  ModelRecoveryRepository: class {
    loadCurrentEnsemble = repositories.loadCurrentEnsemble;
  },
}));

import { forecastModelEpisode } from "@/modules/model-forecast/model-forecast.service";
import {
  applyInBodyForecastBaseline,
  createInBodyWaterProjectionAnchor,
  projectInBodyWaterCompartments,
} from "@/modules/model-forecast/inbody-forecast-baseline";
import { toNoisyBodyCompositionReference } from "@/modules/body-composition/reference-measurement.adapter";
import { reconstructBodyWeightKg } from "@/model/body-composition/state";
import { persistedEpisodeFixture, sourceDay } from "./model-episode-fixtures";
import { UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION } from "@/model/unified-experimental-physiology-v1/contracts";

const episode = persistedEpisodeFixture("2026-08-22");
const now = new Date("2026-08-24T12:00:00.000Z");
const fixedRequest = {
  horizonDays: 7,
  seed: 17,
  scenario: {
    mode: "fixed" as const,
    schedule: {
      defaultDay: {
        nutrition: { caloriesKcal: 2_200, proteinG: 170, fatG: 70, carbsG: 230 },
        outsideWorkWalkingDistanceKm: 5,
        averageWalkingSpeedKmh: 5,
        strengthTrainingMinutes: 0,
        occupation: [],
      },
    },
  },
  config: { pathCount: 16 },
};

function clientWithInBody(reference: {
  id: number;
  measuredOn: string;
  bodyFatPercent: number;
  reportData?: {
    bodyComposition?: { totalBodyWaterL?: number };
    water?: {
      intracellularWaterL?: number;
      extracellularWaterL?: number;
      ecwToTbw?: number;
      segmentalEcwToTbw: Record<string, number>;
    };
  };
}) {
  return {
    profile: {
      findUnique: vi.fn().mockResolvedValue({
        sex: "male",
        dateOfBirth: new Date("1990-01-01T00:00:00.000Z"),
        heightCm: { toNumber: () => 180 },
      }),
    },
    dailyModelState: {
      findUnique: vi.fn().mockResolvedValue({
        status: "complete",
        modelVersion: episode.modelVersion,
        glycogenKg: episode.initialState.glycogenKg,
        extracellularFluidDeviationLiters: episode.initialState.extracellularFluidDeviationLiters,
        adaptiveThermogenesisKcalPerDay: episode.initialState.adaptiveThermogenesisKcalPerDay,
        filteredWeightKg: 80,
        weightFilterVarianceKg2: 0.5,
      }),
      update: vi.fn(),
    },
    bodyCompositionReferenceMeasurement: {
      findMany: vi.fn().mockResolvedValue([{
        id: reference.id,
        measuredOn: new Date(`${reference.measuredOn}T00:00:00.000Z`),
        enteredAt: new Date(`${reference.measuredOn}T10:00:00.000Z`),
        source: "INBODY",
        deviceModel: "InBody 580",
        protocolNotes: null,
        weightKg: { toNumber: () => 74.2 },
        bodyFatPercent: { toNumber: () => reference.bodyFatPercent },
        weightUncertaintyKg: null,
        bodyFatUncertaintyPercentagePoints: null,
        uncertaintyBasis: "unquantified",
        schemaVersion: reference.reportData ? 2 : 1,
        reportData: reference.reportData ?? null,
      }]),
    },
    physiologyV7Lifecycle: {
      findUnique: vi.fn().mockResolvedValue({
        invalidationGeneration: 8,
        staleFromDate: null,
        productionStaleFromDate: null,
        productionPublishedGeneration: 8,
        unifiedPublishedGeneration: 8,
        unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        unifiedPublicationBlockedFromDate: null,
        unifiedRolloutEpoch: 1,
        unifiedPublishedRolloutEpoch: 1,
      }),
    },
    unifiedExperimentalPhysiologyStateV2: {
      findFirst: vi.fn(async (args: { where: { date: { lte: string } } }) => ({
        date: args.where.date.lte,
        modelRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        resultFingerprint: "a".repeat(64),
        state: {
          glycogen: { physicalAvailability: "available", physicalKg: 0.5, physicalProvenance: "production-daily-model-state" },
          glycogenWater: { physicalKg: 1.35 },
          transientWater: { levelKg: { point: 0.4 } },
        },
      })),
      findUnique: vi.fn().mockResolvedValue({
        modelRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
        resultFingerprint: "a".repeat(64),
        state: {
          glycogen: { physicalAvailability: "available", physicalKg: 0.5, physicalProvenance: "production-daily-model-state" },
          glycogenWater: { physicalKg: 1.35 },
          transientWater: { levelKg: { point: 0.4 } },
        },
      }),
    },
  } as never;
}

function sources(days: ReturnType<typeof sourceDay>[]) {
  return { days, snapshots: [], workIntervals: [] };
}

describe("dated InBody forecast calibration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositories.getActive.mockResolvedValue(episode);
    repositories.getById.mockResolvedValue(episode);
    repositories.loadSources.mockResolvedValue(sources([sourceDay("2026-08-22"), sourceDay("2026-08-23")]));
    repositories.loadCurrentEnsemble.mockResolvedValue(null);
  });

  it("replaces the as-of ECF estimate with reported ECW without double-counting mass", () => {
    const reportData = {
      bodyComposition: { totalBodyWaterL: 40, fatMassKg: 16.1 },
      water: { extracellularWaterL: 15, segmentalEcwToTbw: {} },
    };
    const reference = toNoisyBodyCompositionReference({
      id: 501,
      measuredOn: "2026-08-23",
      enteredAt: "2026-08-24T10:00:00.000Z",
      source: "INBODY",
      deviceModel: "InBody 580",
      protocolNotes: null,
      weightKg: 80,
      bodyFatPercent: 20,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
      schemaVersion: 2,
      reportData,
    });
    const result = applyInBodyForecastBaseline({
      state: {
        ...episode.initialState,
        baselineExtracellularFluidLiters: 18,
        extracellularFluidDeviationLiters: 1,
      },
      parameters: episode.simulatorParameters,
      reference,
      baselineDate: "2026-08-23",
      profile: { sex: "male", dateOfBirth: "1990-01-01", heightCm: 180 },
    });

    expect(result.state.baselineExtracellularFluidLiters).toBe(15);
    expect(result.state.extracellularFluidDeviationLiters).toBe(0);
    expect(result.state.fatMassKg).toBe(16.1);
    expect(reconstructBodyWeightKg(result.state)).toBeCloseTo(80, 10);
  });

  it("projects dated TBW and ICW through the existing glycogen-water and ECF transitions", () => {
    const reference = toNoisyBodyCompositionReference({
      id: 510,
      measuredOn: "2026-08-23",
      enteredAt: "2026-08-24T10:00:00.000Z",
      source: "INBODY",
      deviceModel: "InBody 580",
      protocolNotes: null,
      weightKg: 80,
      bodyFatPercent: 20,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
      schemaVersion: 2,
      reportData: {
        bodyComposition: { totalBodyWaterL: 40 },
        water: { intracellularWaterL: 25, extracellularWaterL: 15, ecwToTbw: 0.375, segmentalEcwToTbw: {} },
      },
    });
    const anchor = createInBodyWaterProjectionAnchor({ reference, baselineGlycogenKg: 0.5 });
    expect(anchor).toEqual({
      totalBodyWaterL: 40,
      intracellularWaterL: 25,
      extracellularWaterL: 15,
      baselineModelGlycogenKg: 0.5,
    });
    const projected = projectInBodyWaterCompartments({
      anchor: anchor!,
      state: {
        ...episode.initialState,
        glycogenKg: 0.6,
        baselineExtracellularFluidLiters: 15,
        extracellularFluidDeviationLiters: 0.2,
      },
    });
    expect(projected.intracellularWaterL).toBeCloseTo(25 + 0.27, 10);
    expect(projected.extracellularWaterL).toBeCloseTo(15.2, 10);
    expect(projected.totalBodyWaterL).toBeCloseTo(40.47, 10);
    expect(projected.ecwToTbw).toBeCloseTo(15.2 / 40.47, 10);
  });

  it("exposes InBody water inputs in future forecast dates without changing unrelated energy projections", async () => {
    const forecast = async (totalBodyWaterL: number, intracellularWaterL: number, ratio: number) => {
      const client = clientWithInBody({
        id: 511,
        measuredOn: "2026-08-23",
        bodyFatPercent: 21.5,
        reportData: {
          bodyComposition: { totalBodyWaterL },
          water: { intracellularWaterL, extracellularWaterL: 15, ecwToTbw: ratio, segmentalEcwToTbw: {} },
        },
      });
      return forecastModelEpisode({ profileId: 1, ...fixedRequest, now }, client as never);
    };
    const first = await forecast(40, 25, 0.375);
    const second = await forecast(42, 27, 0.357);
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    if (first.status !== "ok" || second.status !== "ok") return;
    expect(first.dates[0]?.inBodyWater).toBeDefined();
    expect(second.dates[0]?.inBodyWater).toBeDefined();
    expect(second.dates[0]!.inBodyWater!.totalBodyWaterL!.median
      - first.dates[0]!.inBodyWater!.totalBodyWaterL!.median).toBeCloseTo(2, 8);
    expect(second.dates[0]!.inBodyWater!.intracellularWaterL!.median
      - first.dates[0]!.inBodyWater!.intracellularWaterL!.median).toBeCloseTo(2, 8);
    expect(second.dates[0]!.inBodyWater!.extracellularWaterL.median)
      .toBeCloseTo(first.dates[0]!.inBodyWater!.extracellularWaterL.median, 8);
    expect(second.dates[0]!.physiologicalBodyWeightKg.median)
      .toBeCloseTo(first.dates[0]!.physiologicalBodyWeightKg.median, 8);
    expect(second.dates[0]!.tdeeKcalPerDay.median).toBeCloseTo(first.dates[0]!.tdeeKcalPerDay.median, 8);
  });

  it("changes future numerical fat-mass and TDEE forecasts without rewriting saved daily state", async () => {
    const withReferenceClient = clientWithInBody({
      id: 501, measuredOn: "2026-08-23", bodyFatPercent: 21.5,
    }) as unknown as {
      bodyCompositionReferenceMeasurement: { findMany: ReturnType<typeof vi.fn> };
      dailyModelState: { update: ReturnType<typeof vi.fn> };
    };
    const baseline = await forecastModelEpisode({ profileId: 1, ...fixedRequest, now }, withReferenceClient as never);
    const withoutReferenceClient = clientWithInBody({ id: 0, measuredOn: "2026-08-23", bodyFatPercent: 21.5 }) as unknown as {
      bodyCompositionReferenceMeasurement: { findMany: ReturnType<typeof vi.fn> };
      dailyModelState: { update: ReturnType<typeof vi.fn> };
    };
    withoutReferenceClient.bodyCompositionReferenceMeasurement.findMany.mockResolvedValue([]);
    const withoutReference = await forecastModelEpisode(
      { profileId: 1, ...fixedRequest, now }, withoutReferenceClient as never,
    );

    expect(baseline.status).toBe("ok");
    expect(withoutReference.status).toBe("ok");
    if (baseline.status !== "ok" || withoutReference.status !== "ok") return;
    expect(baseline.experimentalCurrent?.fatMassKg).toBeCloseTo(74.2 * 0.215, 8);
    expect(baseline.dates[0]!.fatMassKg.median).not.toBe(withoutReference.dates[0]!.fatMassKg.median);
    expect(baseline.dates[0]!.dynamicRmrKcalPerDay.median)
      .not.toBe(withoutReference.dates[0]!.dynamicRmrKcalPerDay.median);
    expect(baseline.dates[0]!.tdeeKcalPerDay.median).not.toBe(withoutReference.dates[0]!.tdeeKcalPerDay.median);
    expect(withReferenceClient.dailyModelState.update).not.toHaveBeenCalled();
    expect(withoutReferenceClient.dailyModelState.update).not.toHaveBeenCalled();
  });

  it("returns a typed block for a schema-valid point that cannot reconcile with modeled water compartments", async () => {
    const result = await forecastModelEpisode(
      { profileId: 1, ...fixedRequest, now },
      clientWithInBody({ id: 502, measuredOn: "2026-08-23", bodyFatPercent: 100 }),
    );
    expect(result).toMatchObject({
      status: "initial-state-unavailable",
      reasonCode: "inbody-baseline-unavailable",
    });
  });

  it("does not reinterpret a report from before the active episode as an episode-start measurement", async () => {
    const client = clientWithInBody({ id: 503, measuredOn: "2026-08-21", bodyFatPercent: 21.5 }) as unknown as {
      dailyModelState: { findUnique: ReturnType<typeof vi.fn> };
    };
    const result = await forecastModelEpisode({ profileId: 1, ...fixedRequest, now }, client as never);
    expect(result).toMatchObject({
      status: "initial-state-unavailable",
      reasonCode: "inbody-baseline-unavailable",
    });
    expect(client.dailyModelState.findUnique).not.toHaveBeenCalled();
  });
});
