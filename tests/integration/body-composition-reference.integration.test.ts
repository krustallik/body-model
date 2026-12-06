import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runtimeStateFromStructuralStateV7 } from "@/model/physiology-v7/daily-runtime-v7";
import { rebuildPhysiologyRangeV7 } from "@/model/physiology-v7/rebuild-v7";
import { BodyCompositionReferenceConflictError, BodyCompositionReferenceMeasurementRepository } from "@/modules/body-composition/reference-measurement.repository";
import { deserializePhysiologyDayResultV7, serializePhysiologyDayResultV7 } from "@/modules/model-episodes/physiology-v7-persistence";
import { PhysiologyV7RuntimeRepository } from "@/modules/model-episodes/physiology-v7-runtime.repository";

const EXPECTED_DATABASE = "bodycast_i1_reference_test";
const EXPECTED_ROLE = "bodycast_i1_test";
const EXPECTED_PORT = "55443";
const enabled = process.env.BODYCAST_I1_REFERENCE_TEST === "1";

function requireDisposableLoopbackDatabase(): void {
  let url: URL;
  try {
    url = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("I1 integration tests require an explicit disposable DATABASE_URL.");
  }
  if (url.protocol !== "postgresql:"
    || url.hostname !== "127.0.0.1"
    || url.port !== EXPECTED_PORT
    || decodeURIComponent(url.username) !== EXPECTED_ROLE
    || decodeURIComponent(url.pathname.slice(1)) !== EXPECTED_DATABASE
    || url.search
    || url.hash) {
    throw new Error("I1 integration tests accept only the exact disposable loopback test database.");
  }
}

if (enabled) requireDisposableLoopbackDatabase();
const { PrismaClient } = await import("@prisma/client");
const prisma = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
const suite = enabled ? describe : describe.skip;
let profileIds: number[] = [];

const payload = {
  measuredOn: "2030-01-03",
  source: "INBODY" as const,
  deviceModel: "InBody 580",
  protocolNotes: "integration fixture",
  weightKg: 80.125,
  bodyFatPercent: 20,
  weightUncertaintyKg: null,
  bodyFatUncertaintyPercentagePoints: null,
  uncertaintyBasis: "unquantified" as const,
  reportData: {
    reportTime: "09:00",
    demographics: { heightCm: 180, ageYears: 30, sex: "male" as const },
    bodyComposition: {
      totalBodyWaterL: 40,
      fatMassKg: 16.025,
      fatFreeMassKg: 64.1,
      bodyCellMassKg: 39,
      bmi: 24.7,
      proteinKg: 14,
      mineralsKg: 10,
      softLeanMassKg: 50,
      skeletalMuscleMassKg: 25,
      boneMineralContentKg: 7,
      visceralFatAreaCm2: 80,
    },
    water: {
      intracellularWaterL: 25,
      extracellularWaterL: 15,
      ecwToTbw: 0.375,
      segmentalEcwToTbw: { rightArm: 0.375, leftArm: 0.374, trunk: 0.375, rightLeg: 0.376, leftLeg: 0.375 },
    },
    segmentalLean: {
      massKg: { rightArm: 2, leftArm: 2, trunk: 25, rightLeg: 8, leftLeg: 8 },
      referencePercent: { rightArm: 100, leftArm: 100, trunk: 100, rightLeg: 100, leftLeg: 100 },
    },
    segmentalFat: {
      massKg: { rightArm: 0.5, leftArm: 0.5, trunk: 8, rightLeg: 1, leftLeg: 1 },
      referencePercent: { rightArm: 100, leftArm: 100, trunk: 120, rightLeg: 100, leftLeg: 100 },
    },
    phaseAngleDegrees: { wholeBody: 6.7, segments: { rightArm: 6.7, leftArm: 6.8, trunk: 7, rightLeg: 6.5, leftLeg: 6.6 } },
    metrics: { bmrKcalPerDay: 1_600, smiKgPerM2: 8.2, waistHipRatio: 0.85, obesityDegreePercent: 100,
      inBodyScore: 80, targetWeightKg: 75, weightControlKg: -5, fatControlKg: -5, muscleControlKg: 0,
      bodyBalanceAssessment: "balanced" },
    impedanceReadings: [
      { frequencyKHz: 5 as const, segment: "rightArm" as const, impedanceOhms: 250 },
      { frequencyKHz: 50 as const, segment: "trunk" as const, impedanceOhms: 33.25 },
    ],
  },
};

suite("BodyCompositionReferenceMeasurement PostgreSQL integration", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity[0]?.databaseName !== EXPECTED_DATABASE || identity[0]?.databaseUser !== EXPECTED_ROLE) {
      throw new Error("I1 integration test connected outside its exact disposable database identity.");
    }
    const profiles = await Promise.all([prisma.profile.create({ data: {} }), prisma.profile.create({ data: {} })]);
    profileIds = profiles.map(({ id }) => id);
  }, 30_000);

  afterAll(async () => {
    try {
      if (profileIds.length > 0) await prisma.profile.deleteMany({ where: { id: { in: profileIds } } });
    } finally {
      await prisma.$disconnect();
    }
  }, 30_000);

  it("persists isolated history, prevents conflicting duplicates, and respects both as-of cutoffs", async () => {
    const repository = new BodyCompositionReferenceMeasurementRepository(prisma);
    const [profileId, otherProfileId] = profileIds;
    const created = await repository.create(profileId!, payload);
    expect(created.created).toBe(true);
    await expect(repository.list(profileId!)).resolves.toMatchObject([{
      weightKg: 80.125,
      bodyFatPercent: 20,
      schemaVersion: 2,
      reportData: payload.reportData,
    }]);

    await expect(repository.create(profileId!, payload)).resolves.toMatchObject({
      created: false,
      measurement: { id: created.measurement.id },
    });
    await expect(repository.create(profileId!, { ...payload, weightKg: 79.9 }))
      .rejects.toBeInstanceOf(BodyCompositionReferenceConflictError);

    const beforeEntry = await repository.list(profileId!, {
      measuredOnThrough: "2030-01-03",
      enteredBefore: created.measurement.enteredAt,
    });
    expect(beforeEntry).toEqual([]);
    await expect(repository.list(profileId!, {
      measuredOnThrough: "2030-01-03",
      enteredBefore: new Date(Date.parse(created.measurement.enteredAt) + 1).toISOString(),
    })).resolves.toHaveLength(1);
    await expect(repository.list(otherProfileId!)).resolves.toEqual([]);

    const sources = await new PhysiologyV7RuntimeRepository(prisma).loadRangeSources({
      profileId: profileId!,
      fromDate: "2030-01-02",
      toDate: "2030-01-04",
      historyFromDate: "2030-01-02",
      timeZone: "UTC",
    });
    expect(sources.days.map(({ date, bodyCompositionReferences }) => [date, bodyCompositionReferences ?? []]))
      .toMatchObject([
        ["2030-01-02", []],
        ["2030-01-03", [{ measurementId: created.measurement.id }]],
        ["2030-01-04", [{ measurementId: created.measurement.id }]],
      ]);
    const rebuilt = rebuildPhysiologyRangeV7({
      fromDate: "2030-01-02",
      toDate: "2030-01-04",
      initialState: runtimeStateFromStructuralStateV7({
        fatMassKg: 24, skeletalMuscleKg: 31, otherLeanTissueKg: 19, glycogenKg: 0.5,
        glycogenWaterKg: 1.35, ecfDeviationKg: 0, transientExerciseWaterKg: 0,
        adaptiveThermogenesisKcalPerDay: 0, weightFilterState: null,
      }),
      sources,
    });
    const persistedSnapshot = deserializePhysiologyDayResultV7(serializePhysiologyDayResultV7(rebuilt.days[1]!));
    expect(persistedSnapshot.observations.bodyCompositionReferenceSnapshot).toMatchObject({
      schemaVersion: 1,
      references: [{ measurementId: created.measurement.id, source: "INBODY", measuredOn: "2030-01-03",
        enteredAt: created.measurement.enteredAt, deviceModel: "InBody 580",
        schemaVersion: 2,
        reportData: payload.reportData,
        uncertainty: {
          basis: "unquantified",
          weightStandardDeviationKg: null,
          bodyFatStandardDeviationPercentagePoints: null,
        } }],
    });

    const dailyRows = await prisma.dailyHealthData.count({ where: { profileId: profileId! } });
    expect(dailyRows).toBe(0);
  }, 30_000);
});
