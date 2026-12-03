import { spawn, spawnSync } from "node:child_process";
import { createServer, request as createHttpRequest } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getModelHistory,
  getModelStatus,
  initializeNewModelEpisode,
  recalculateModelEpisode,
} from "@/modules/model-episodes/model-episode.service";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import {
  getModelRecoveryStatus,
  recoverModelEpisode,
} from "@/modules/model-recovery/model-recovery.service";
import { forecastModelEpisode } from "@/modules/model-forecast/model-forecast.service";
import { serializeGoalPlanningResult } from "@/modules/model-goal-planning/goal-planning";
import type { GoalPlanningRequest } from "@/modules/model-goal-planning/goal-planning.schema";
import { solveModelEpisodeTarget } from "@/modules/model-target-solver/model-target-solver.service";
import { getModelDiagnostics } from "@/modules/model-diagnostics/model-diagnostics.service";
import { calculateStrengthActivity } from "@/model/activity/strength";
import { POST as postForecastAction } from "@/app/api/forecast/action/route";
import { experimentalForecastModelEpisode } from "@/modules/experimental-forecast-v1/service";
import { rebuildUnifiedExperimentalPhysiologyStateV1 } from "@/modules/model-episodes/unified-experimental-physiology-state.service";
import {
  activateAndReplayUnifiedV4,
  verifyAndPublishUnifiedV3Postflight,
} from "@/modules/model-episodes/unified-rollout-v4.service";
import { UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION } from "@/model/unified-experimental-physiology-v1/contracts";
import {
  ActiveEnergyConvergenceBusyError,
  PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE,
  PhysiologyV7PersistenceRepository,
} from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { isProductionGenerationCurrentV1, isUnifiedGenerationCurrentV1 } from "@/modules/model-episodes/publication-generation-v1";
import { STAIR_CLIMBING_TYPE, TRADITIONAL_STRENGTH_TRAINING_TYPE } from "@/modules/health/expand-training-workouts";
import { recordExperimentalStepperActiveEnergyShadow } from "@/modules/profile/experimental-stepper-active-energy-shadow.service";
import { materializeActiveEnergyCandidatesV1, refreshCandidatesAfterProductionV1 } from "@/modules/activity/active-energy-materialization";
import * as stepperActiveEnergyEstimator from "@/model/activity/experimental-stepper-active-energy-v1";
import { stableSha256 } from "@/modules/model-recovery/recovery-fingerprint";
import { stepperActiveEnergyCandidateFingerprintV1 } from "@/model/activity/stepper-historical-mass-v1";
import { DailyMetricRepository } from "@/modules/days/day.repository";
import { ModelEpisodeRepository } from "@/modules/model-episodes/model-episode.repository";
import { calculateHistoricalBodyweightAsOfV1 } from "@/modules/model-episodes/historical-bodyweight-asof-v1";
import { trainingRepository } from "@/modules/training/training.repository";
import { trainingService, recordExperimentalStrengthShadowsForWeightDates } from "@/modules/training/training.service";
import * as activeEnergyPublication from "@/modules/activity/active-energy-publication";
import { WorkIntervalRepository } from "@/modules/work-intervals/work-interval.repository";
import { processNextTrainingRefreshJob } from "@/modules/training/training-refresh-worker";
import { RESISTANCE } from "@/modules/training/training.constants";
import { verifyUnifiedV4ReadyForTraffic } from "@/modules/model-episodes/unified-rollout-v4.service";
import { clearUnifiedPublicationBlockFixtures } from "../helpers/clear-unified-publication-blocks";
import { runWithHealthSyncRefreshWorkerLease } from "@/modules/health/health-sync-worker-context";
import { inventoryV4RecoveryRawSourcesV1 } from "../../scripts/production-v4-recovery-evidence";

vi.mock("@/modules/auth/access", async () => (await import("../helpers/mock-verified-profile-auth")).mockProfileAuth);

const prisma = new PrismaClient();
const episodeStart = "2041-03-20";
const finalDate = "2041-03-30";
const testRangeStart = addCalendarDays(finalDate, -99);
const now = new Date("2041-03-31T10:00:00.000Z");
const workDate = "2041-03-25";
let originalProfile: Awaited<ReturnType<typeof prisma.profile.findUnique>>;
let originalLifecycle: Awaited<ReturnType<typeof prisma.physiologyV7Lifecycle.findUnique>>;
let originalActiveIds: number[] = [];
let episodeId = 0;

const fixedForecastScenario = {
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
};

function targetRequest(targetValueKg: number, goalDate: string, requestNow: Date) {
  return {
    profileId: 1,
    episodeId, goal: { metric: "weightKg" as const, targetValueKg, goalDate },
    control: { type: "daily-calorie-center" as const,
      constraints: { minCaloriesKcal: 1_800, maxCaloriesKcal: 3_000 },
      nutritionAdjustmentPolicy: { type: "proportional-template" as const } },
    scenarioTemplate: fixedForecastScenario, seed: 1601,
    solverConfig: { searchPathCount: 8, finalPathCount: 32, coarseGridPoints: 3, maxEvaluations: 10 },
    now: requestNow,
  };
}

function goalPlanningRequest(targetValueKg: number, goalDate: string): GoalPlanningRequest {
  return {
    episodeId,
    goal: { metric: "weightKg", targetValueKg, goalDate },
    constraints: { minCaloriesKcal: 1_800, maxCaloriesKcal: 3_000 },
    scenarioTemplate: fixedForecastScenario,
    seed: 1601,
  };
}

async function removeTestData(): Promise<void> {
  // This suite owns profile 1 in its isolated database. Training queue evidence
  // is durable by design, so fixture cleanup must explicitly clear it between
  // cases before deleting the synthetic profile.
  await prisma.trainingSourceChange.deleteMany({ where: { profileId: 1 } });
  await prisma.trainingRefreshJob.deleteMany({ where: { profileId: 1 } });
  await prisma.trainingSetCreateOperation.deleteMany({ where: { profileId: 1 } });
  await prisma.stepperCreateOperation.deleteMany({ where: { profileId: 1 } });
  const fixtureBlocks = await prisma.unifiedPublicationBlock.findMany({
    where: { profileId: 1, fromDate: { gte: testRangeStart, lte: finalDate } },
    select: { profileId: true, source: true, sourceKey: true },
  });
  await clearUnifiedPublicationBlockFixtures(prisma, fixtureBlocks as Array<{
    profileId: number;
    source: "health" | "training" | "day" | "stepper";
    sourceKey: string;
  }>);
  await prisma.unifiedPublicationBlock.deleteMany({
    where: { profileId: 1, source: "active_energy", sourceKey: "convergence" },
  });
  const fixtureEpisodes = await prisma.modelEpisode.findMany({
    where: { startDate: { gte: testRangeStart, lte: finalDate } }, select: { id: true },
  });
  await prisma.unifiedExperimentalPhysiologyStateV2.deleteMany({
    where: { modelEpisodeId: { in: fixtureEpisodes.map(({ id }) => id) } },
  });
  await prisma.activeEnergyCanonicalEvent.deleteMany({
    where: { profileId: 1, modelDate: { gte: testRangeStart, lte: finalDate } },
  });
  await prisma.experimentalSkeletalMuscleDeltaShadow.deleteMany({
    where: { profileId: 1, date: { gte: testRangeStart, lte: finalDate } },
  });
  await prisma.experimentalCessationDetrainingShadow.deleteMany({
    where: { profileId: 1, date: { gte: testRangeStart, lte: finalDate } },
  });
  await prisma.healthActivityInterval.deleteMany({ where: { date: { gte: testRangeStart, lte: finalDate } } });
  await prisma.healthMetricSample.deleteMany({ where: { date: { gte: testRangeStart, lte: finalDate } } });
  await prisma.modelEpisode.deleteMany({
    where: { startDate: { gte: testRangeStart, lte: finalDate } },
  });
  await prisma.healthSyncSnapshot.deleteMany({
    where: { date: { gte: testRangeStart, lte: finalDate } },
  });
  await prisma.workInterval.deleteMany({
    where: { date: { gte: testRangeStart, lte: finalDate } },
  });
  await prisma.workout.deleteMany({
    where: { dailyHealthData: { date: { gte: testRangeStart, lte: finalDate } } },
  });
  await prisma.dailyHealthData.deleteMany({
    where: { date: { gte: testRangeStart, lte: finalDate } },
  });
}

async function seedSources(options: { includeHistoricalAsOfAnchorBia?: boolean } = {}): Promise<void> {
  const biaStart = addCalendarDays(episodeStart, -6);
  const asOfAnchorDate = "2041-01-10";
  const asOfAnchorBiaStart = addCalendarDays(asOfAnchorDate, -6);
  for (let index = 0; index < 100; index += 1) {
    const date = addCalendarDays(testRangeStart, index);
    const hasEpisodeBia = date >= biaStart && date <= episodeStart;
    const hasAsOfAnchorBia = options.includeHistoricalAsOfAnchorBia === true
      && date >= asOfAnchorBiaStart && date <= asOfAnchorDate;
    const bodyFatPercent = hasEpisodeBia || hasAsOfAnchorBia
      ? 20 + [0, 0.2, -0.1][index % 3]
      : null;
    await prisma.dailyHealthData.create({
      data: { profileId: 1,
        date,
        weightKg: 80 + [0, 0.05, -0.04, 0.02][index % 4],
        bodyFatPercent,
        caloriesKcal: 2_450 + [0, 50, -50][index % 3],
        proteinG: 150,
        fatG: 75,
        carbsG: 240 + [0, 10, -10][index % 3],
        steps: 8_000,
        averageWalkingSpeedKmh: 5,
        walkingDistanceKm: date === workDate ? 5.1 : 5,
        strengthTrainingMinutes: 30,
        rawPayload: { source: "model-episode-integration" },
      },
    });
  }
  await prisma.workInterval.create({
    data: { profileId: 1,
      date: workDate,
      startAt: new Date("2041-03-25T07:00:00.000Z"),
      endAt: new Date("2041-03-25T15:00:00.000Z"),
      timezone: "Europe/Bratislava",
      category: "manualModerate",
      breakMinutes: 30,
    },
  });
  await prisma.healthSyncSnapshot.createMany({
    data: [
      { profileId: 1,
        date: workDate,
        receivedAt: new Date("2041-03-25T07:00:00.000Z"),
        timezone: "Europe/Bratislava",
        steps: 1_200,
        walkingDistanceKm: 0.8,
        rawPayload: { source: "model-episode-integration" },
      },
      { profileId: 1,
        date: workDate,
        receivedAt: new Date("2041-03-25T15:00:00.000Z"),
        timezone: "Europe/Bratislava",
        steps: 4_700,
        walkingDistanceKm: 3.3,
        rawPayload: { source: "model-episode-integration" },
      },
    ],
  });
}

async function initializeTestEpisode(): Promise<void> {
  const episode = await initializeNewModelEpisode({ profileId: 1, startDate: episodeStart, now });
  episodeId = episode.id;
}

async function prepareCurrentForecastV2(requestNow: Date): Promise<void> {
  await recalculateModelEpisode({ profileId: 1, episodeId, now: requestNow });
  const lifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
  if (lifecycle.unifiedTargetRevision === UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION) {
    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: episodeStart });
    await verifyAndPublishUnifiedV3Postflight({ profileId: 1 });
  }
  await activateAndReplayUnifiedV4({ profileId: 1 });
}

async function completePendingTrainingRefresh(): Promise<void> {
  const job = await prisma.trainingRefreshJob.findUnique({ where: { profileId: 1 } });
  if (!job || job.completedGeneration >= job.requestedGeneration) return;
  await prisma.trainingRefreshJob.update({
    where: { profileId: 1 },
    data: { dueAt: new Date(0), nextAttemptAt: new Date(0), leaseToken: null, leaseUntil: null },
  });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await processNextTrainingRefreshJob();
    const current = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
    if (current.completedGeneration >= current.requestedGeneration) return;
    await prisma.trainingRefreshJob.update({
      where: { profileId: 1 },
      data: { dueAt: new Date(0), nextAttemptAt: new Date(0), leaseToken: null, leaseUntil: null },
    });
  }
  const unresolved = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
  throw new Error(`Training refresh fixture remained pending: ${unresolved.lastErrorType ?? "unknown"}`);
}

async function resetForecastRolloutFixtureToV3(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const lifecycle = new PhysiologyV7PersistenceRepository(tx);
    await lifecycle.lockProfile(1);
    await tx.physiologyV7Lifecycle.update({
      where: { profileId: 1 },
      data: {
        unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
        unifiedRolloutEpoch: 0,
        unifiedPublishedRolloutEpoch: null,
        unifiedPublishedGeneration: null,
      },
    });
  });
}

describe.sequential("model episode lifecycle with PostgreSQL", () => {
  beforeAll(async () => {
    originalProfile = await prisma.profile.findUnique({ where: { id: 1 } });
    originalLifecycle = await prisma.physiologyV7Lifecycle.findUnique({ where: { profileId: 1 } });
    originalActiveIds = (await prisma.modelEpisode.findMany({
      where: { active: true }, select: { id: true },
    })).map(({ id }) => id);
    if (originalActiveIds.length > 0) {
      await prisma.modelEpisode.updateMany({
        where: { id: { in: originalActiveIds } },
        data: { active: false, deactivatedAt: new Date() },
      });
    }
  });

  beforeEach(async ({ task }) => {
    await removeTestData();
    await prisma.profile.upsert({
      where: { id: 1 },
      create: {
        id: 1, sex: "male", dateOfBirth: new Date("1990-05-10T00:00:00.000Z"),
        heightCm: 180,
      },
      update: {
        sex: "male", dateOfBirth: new Date("1990-05-10T00:00:00.000Z"),
        heightCm: 180, targetWeightKg: null, targetDate: null,
      },
    });
    await seedSources({
      includeHistoricalAsOfAnchorBia: task.name === "refreshes historical model-estimated bodyweight references beyond seven days after a raw weight correction",
    });
    await initializeTestEpisode();
    await resetForecastRolloutFixtureToV3();
  });

  it("keeps production readers stale between passes and only exposes stable convergence under concurrent replay", async () => {
    let enterFirst!: () => void;
    let releaseFirst!: () => void;
    const firstAtBoundary = new Promise<void>((resolve) => { enterFirst = resolve; });
    const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const firstReplay = recalculateModelEpisode({ profileId: 1,
      episodeId,
      now,
      afterProductionPassBeforeCandidateRefresh: async () => {
        enterFirst();
        await holdFirst;
      },
    });
    await firstAtBoundary;
    expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: false, recoveryRequired: true });
    expect((await getModelHistory({ profileId: 1, episodeId, from: episodeStart, to: finalDate, limit: 200, offset: 0 })).days).toEqual([]);

    try {
      await expect(recalculateModelEpisode({ profileId: 1, episodeId, now }))
        .rejects.toBeInstanceOf(ActiveEnergyConvergenceBusyError);
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: false });
    } finally {
      releaseFirst();
    }
    await firstReplay;
    expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: true });
  }, 60_000);

  it("publishes owned production after a heartbeat between candidate persistence and the final lease lock", async () => {
    const before = await prisma.healthSyncRefreshJob.findUnique({ where: { profileId: 1 } });
    const leaseToken = "00000000-0000-4000-8000-000000000098";
    const data = { requestedGeneration: 90001, completedGeneration: 90000, leaseToken,
      leaseUntil: new Date(Date.now() + 300000) };
    await prisma.healthSyncRefreshJob.upsert({ where: { profileId: 1 }, create: { profileId: 1, ...data }, update: data });
    const persist = ModelEpisodeRepository.prototype.persistCalculation;
    let heartbeats = 0;
    const spy = vi.spyOn(ModelEpisodeRepository.prototype, "persistCalculation").mockImplementation(async function (this: ModelEpisodeRepository, ...args) {
      await persist.apply(this, args);
      await prisma.healthSyncRefreshJob.update({ where: { profileId: 1 }, data: {
        leaseUntil: new Date(Date.now() + 310000),
      } });
      heartbeats += 1;
    });
    try {
      await runWithHealthSyncRefreshWorkerLease({ profileId: 1, requestedGeneration: 90001, leaseToken },
        () => recalculateModelEpisode({ profileId: 1, episodeId, now }));
      expect(heartbeats).toBeGreaterThan(0);
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: true });
      expect(await prisma.healthSyncRefreshJob.findUnique({ where: { profileId: 1 } }))
        .toMatchObject({ requestedGeneration: 90001, completedGeneration: 90000, leaseToken });
    } finally {
      spy.mockRestore();
      if (before) await prisma.healthSyncRefreshJob.update({ where: { profileId: 1 }, data: before });
      else await prisma.healthSyncRefreshJob.delete({ where: { profileId: 1 } });
    }
  }, 60000);

  it("rolls back owned production candidates when a source generation changes before final publication", async () => {
    const persist = ModelEpisodeRepository.prototype.persistCalculation;
    const spy = vi.spyOn(ModelEpisodeRepository.prototype, "persistCalculation").mockImplementation(async function (this: ModelEpisodeRepository, ...args) {
      await persist.apply(this, args);
      await prisma.$transaction(async (tx) => {
        // A source writer updates raw inputs and invalidation atomically.
        await tx.dailyHealthData.update({ where: { profileId_date: { profileId: 1, date: finalDate } }, data: { caloriesKcal: 2401 } });
        await new PhysiologyV7PersistenceRepository(tx).invalidate(1, finalDate);
      });
    });
    try {
      await expect(recalculateModelEpisode({ profileId: 1, episodeId, now }))
        .rejects.toThrow("v7 durable sources changed during rebuild");
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: false });
      expect(await prisma.dailyHealthData.findUnique({ where: { profileId_date: { profileId: 1, date: finalDate } } }))
        .toMatchObject({ caloriesKcal: 2401 });
    } finally {
      spy.mockRestore();
    }
  }, 60000);

  it("fences concurrent occupational CRUD, preserves the edit, and recovers CURRENT", async () => {
    const work = new WorkIntervalRepository(prisma);
    const created = await work.create(1, { date: finalDate, startTime: "08:00", endTime: "09:00",
      timezone: "Europe/Bratislava", category: "standingLight", breakMinutes: 0 });
    const persist = ModelEpisodeRepository.prototype.persistCalculation;
    const spy = vi.spyOn(ModelEpisodeRepository.prototype, "persistCalculation").mockImplementationOnce(async function (this: ModelEpisodeRepository, ...args) {
      await persist.apply(this, args);
      await work.update(1, created.id, { category: "manualModerate" });
    });
    try {
      await expect(recalculateModelEpisode({ profileId: 1, episodeId, now })).rejects.toThrow("v7 durable sources changed during rebuild");
      expect(await prisma.workInterval.findUnique({ where: { id: created.id } })).toMatchObject({ category: "manualModerate" });
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: false });
      spy.mockRestore();
      await recalculateModelEpisode({ profileId: 1, episodeId, now });
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: true });
      const generation = (await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } })).invalidationGeneration;
      await work.delete(1, created.id);
      expect((await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } })).invalidationGeneration).toBeGreaterThan(generation);
      await recalculateModelEpisode({ profileId: 1, episodeId, now });
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: true });
    } finally {
      spy.mockRestore();
      await prisma.workInterval.deleteMany({ where: { id: created.id } });
    }
  }, 60000);

  it("refreshes historical model-estimated bodyweight references beyond seven days after a raw weight correction", async () => {
    await prepareCurrentForecastV2(now);
    await trainingRepository.ensureCanonicalExerciseCatalog(1);
    const bodyweightExercise = await prisma.exerciseCatalog.findUniqueOrThrow({
      where: { profileId_stableKey: { profileId: 1, stableKey: "pushup_handles" } },
    });
    const program = await trainingService.createProgram({
      name: "model-episode-weight-asof-refresh",
      exercises: [{ catalogId: bodyweightExercise.id, plannedSets: 1, resistanceType: RESISTANCE.BODYWEIGHT }],
    }, 1);
    const sessionAt = new Date(`${addCalendarDays(episodeStart, 8)}T12:00:00.000Z`);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(sessionAt);
    let sessionId: number | null = null;
    try {
      const session = await trainingService.startSession(program.id, 1, "Europe/Bratislava");
      sessionId = session.id;
      await trainingService.createSet(session.id, session.exercises[0]!.id, {
        reps: 10,
        weightKg: null,
        bandNominalResistanceKg: null,
        rir: 2,
        completedAt: sessionAt.toISOString(),
      }, 1);
      await trainingService.finishSession(session.id, 1);
      await completePendingTrainingRefresh();

      const asOfEpisode = await new ModelEpisodeRepository(1, prisma).getAsOf(addCalendarDays(episodeStart, 8));
      expect(asOfEpisode, "the fixture must have an active episode for the session date").not.toBeNull();
      const asOfEstimate = calculateHistoricalBodyweightAsOfV1({
        episode: asOfEpisode!,
        sources: await new ModelEpisodeRepository(1, prisma).loadSources(asOfEpisode!.startDate, addCalendarDays(episodeStart, 8)),
        localDate: addCalendarDays(episodeStart, 8),
      });
      expect(asOfEstimate, `historical as-of model estimate unavailable: ${asOfEstimate.reason ?? "no reason"}; initialization=${asOfEpisode!.initializationStatus}`).toMatchObject({ status: "available" });

      const before = await trainingService.getSession(session.id, 1);
      expect(before?.activeEnergyMassReference?.reference).toMatchObject({
        status: "model-estimated",
        source: "bodycast-as-of-model",
      });
      const beforeSnapshotRevision = before!.activeEnergyMassReference!.snapshotRevision;
      const beforeBodyweightKg = before!.activeEnergyMassReference!.reference.valueKg;
      const rawSetsBefore = await prisma.strengthSet.findMany({
        where: { sessionExercise: { sessionId: session.id } },
        orderBy: [{ setNumber: "asc" }, { id: "asc" }],
        select: { id: true, reps: true, weightKg: true, bandNominalResistanceKg: true },
      });

      const updated = await new DailyMetricRepository(1).update(episodeStart, { weightKg: 95 });
      const lifecycleAfterWeightChange = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({
        where: { profileId: 1 },
        select: {
          invalidationGeneration: true, productionPublishedGeneration: true, productionStaleFromDate: true,
          unifiedPublishedGeneration: true, unifiedPublishedRolloutEpoch: true,
          unifiedRolloutEpoch: true, unifiedPublicationBlockedFromDate: true,
        },
      });
      const blocksAfterWeightChange = await prisma.unifiedPublicationBlock.findMany({
        where: { profileId: 1 }, select: { source: true, sourceKey: true, fromDate: true },
      });
      expect(updated).toMatchObject({ date: episodeStart, weightKg: 95 });
      // Refreshing the completed session's bodyweight accounting snapshot is a
      // derived Training source change. It is durably queued with Health-fast
      // semantics; until that generation finishes, the correct read is stale.
      expect(updated!.modelPublicationStatus, JSON.stringify({ lifecycleAfterWeightChange, blocksAfterWeightChange }))
        .toBe("stale");
      expect(blocksAfterWeightChange.some(({ source }) => source === "training")).toBe(true);
      await completePendingTrainingRefresh();
      expect(await getModelStatus(1, episodeId)).toMatchObject({ productionCurrent: true });
      expect(await prisma.unifiedPublicationBlock.findMany({ where: { profileId: 1 } })).toEqual([]);

      const after = await trainingService.getSession(session.id, 1);
      expect(after?.activeEnergyMassReference?.reference).toMatchObject({
        status: "model-estimated",
        source: "bodycast-as-of-model",
      });
      expect(after!.activeEnergyMassReference!.snapshotRevision).toBeGreaterThan(beforeSnapshotRevision);
      expect(after!.activeEnergyMassReference!.reference.valueKg).not.toBe(beforeBodyweightKg);
      const canonicalBeforeBatch = await prisma.activeEnergyCanonicalEvent.findMany({
        where: { profileId: 1 }, orderBy: { id: "asc" },
        select: { id: true, currentSource: true, currentKcal: true, resolutionRevision: true },
      });
      const replay = vi.spyOn(activeEnergyPublication, "recalculateActiveEnergyChangesV1");
      try {
        // Overlapping weight dates must select this session once and share one
        // production replay. Repeating the batch must preserve canonical kcal.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          replay.mockClear();
          await recordExperimentalStrengthShadowsForWeightDates({ profileId: 1, dates: [
            { date: addCalendarDays(episodeStart, 8) },
            { date: addCalendarDays(episodeStart, 9) },
          ] });
          expect(replay).toHaveBeenCalledTimes(1);
          expect(await prisma.activeEnergyCanonicalEvent.findMany({
            where: { profileId: 1 }, orderBy: { id: "asc" },
            select: { id: true, currentSource: true, currentKcal: true, resolutionRevision: true },
          })).toEqual(canonicalBeforeBatch);
        }
      } finally { replay.mockRestore(); }
      await activeEnergyPublication.publishActiveEnergyChangesV1({ profileId: 1, now, reuseCurrentProduction: true });
      expect(await prisma.strengthSet.findMany({
        where: { sessionExercise: { sessionId: session.id } },
        orderBy: [{ setNumber: "asc" }, { id: "asc" }],
        select: { id: true, reps: true, weightKg: true, bandNominalResistanceKg: true },
      })).toEqual(rawSetsBefore);
      expect(await prisma.dailyHealthData.findUniqueOrThrow({
        where: { profileId_date: { profileId: 1, date: episodeStart } }, select: { weightKg: true },
      })).toMatchObject({ weightKg: 95 });
      await expect(verifyUnifiedV4ReadyForTraffic({ profileId: 1 })).resolves.toMatchObject({ rolloutEpoch: 1 });
      const lifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
      expect(lifecycle.unifiedRolloutEpoch).toBe(1);
    } finally {
      vi.useRealTimers();
      if (sessionId !== null) await prisma.strengthDiarySession.deleteMany({ where: { id: sessionId } });
      await prisma.trainingProgram.deleteMany({ where: { id: program.id } });
    }
  }, 120_000);

  afterAll(async () => {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "model_episode_test_failure" ON "DailyModelState"');
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS "model_episode_test_failure"()');
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "transient_partition_test_failure" ON "ModelEpisode"');
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS "transient_partition_test_failure"()');
    await removeTestData();
    if (originalLifecycle) {
      await prisma.physiologyV7Lifecycle.update({
        where: { profileId: 1 },
        data: {
          staleFromDate: originalLifecycle.staleFromDate,
          invalidationGeneration: originalLifecycle.invalidationGeneration,
          currentThroughDate: originalLifecycle.currentThroughDate,
          productionStaleFromDate: originalLifecycle.productionStaleFromDate,
          productionPublishedGeneration: originalLifecycle.productionPublishedGeneration,
          unifiedPublishedGeneration: originalLifecycle.unifiedPublishedGeneration,
          unifiedTargetRevision: originalLifecycle.unifiedTargetRevision,
          unifiedRolloutEpoch: originalLifecycle.unifiedRolloutEpoch,
          unifiedPublishedRolloutEpoch: originalLifecycle.unifiedPublishedRolloutEpoch,
          stateVersion: originalLifecycle.stateVersion,
          sourceNormalizationVersion: originalLifecycle.sourceNormalizationVersion,
          dailyRuntimeVersion: originalLifecycle.dailyRuntimeVersion,
          rangeRebuildVersion: originalLifecycle.rangeRebuildVersion,
          rebuildServiceVersion: originalLifecycle.rebuildServiceVersion,
          createdAt: originalLifecycle.createdAt,
          updatedAt: originalLifecycle.updatedAt,
        },
      });
    } else {
      await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: 1 } });
    }
    if (originalProfile) {
      await prisma.profile.update({
        where: { id: 1 },
        data: {
          sex: originalProfile.sex,
          dateOfBirth: originalProfile.dateOfBirth,
          heightCm: originalProfile.heightCm,
          targetWeightKg: originalProfile.targetWeightKg,
          targetDate: originalProfile.targetDate,
        },
      });
    } else {
      await prisma.profile.deleteMany({ where: { id: 1 } });
    }
    if (originalActiveIds.length > 0) {
      await prisma.modelEpisode.updateMany({
        where: { id: { in: originalActiveIds } },
        data: { active: true, deactivatedAt: null },
      });
    }
    await prisma.$disconnect();
  });

  it("initializes frozen baselines and enforces one active episode", async () => {
    const episode = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(episode).toMatchObject({
      active: true,
      timezone: "Europe/Bratislava",
      modelVersion: "bodycast-physiology-v7",
      ecfPolicy: "hold-ecf",
      baselineEnergyIntakeKcalPerDay: 2_450,
      baselineCarbIntakeG: 240,
      calibrationStatus: "insufficient-history",
    });
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: episode.baselineWindowEndDate } }, data: { caloriesKcal: 3_500 },
    });
    expect((await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }))
      .baselineEnergyIntakeKcalPerDay).toBe(2_450);

    const replacement = await initializeNewModelEpisode({ profileId: 1, startDate: episodeStart, now });
    expect(replacement.id).not.toBe(episodeId);
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: episodeStart } }, data: { workoutFeedObserved: true },
    });
    await prisma.healthSyncSnapshot.create({
      data: { profileId: 1,
        date: episodeStart,
        receivedAt: new Date(`${episodeStart}T12:00:00.000Z`),
        timezone: "Europe/Bratislava",
        rawPayload: { source: "verified-relative-muscle-rest-day" },
      },
    });
    await recalculateModelEpisode({ profileId: 1, episodeId: replacement.id, now });
    const episodeLocalDiagnostic = await prisma.experimentalCessationDetrainingShadow.findUnique({
      where: { profileId_modelEpisodeId_date: { profileId: 1, modelEpisodeId: replacement.id, date: episodeStart } },
    });
    expect(episodeLocalDiagnostic?.isStale).toBe(false);
    expect((episodeLocalDiagnostic?.result as { state?: { relativeCumulativeDeltaKg?: unknown } } | undefined)
      ?.state?.relativeCumulativeDeltaKg).toBe(0);
    expect((await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } })).active)
      .toBe(false);
    await expect(prisma.modelEpisode.update({
      where: { id: episodeId }, data: { active: true, deactivatedAt: null },
    })).rejects.toThrow();
  });

  it("invalidates only Unified currentness when initializeNewModelEpisode changes the partition", async () => {
    // Use the same post-commit orchestration as production so the persisted
    // FatWeight child output exists before Unified/Forecast read it.
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const currentRelativeState = await prisma.experimentalCessationDetrainingShadow.findFirst({
      where: { profileId: 1, modelEpisodeId: episodeId, isStale: false },
      orderBy: { date: "desc" },
    });
    expect(currentRelativeState).not.toBeNull();
    expect(currentRelativeState?.modelEpisodeId).toBe(episodeId);
    expect((currentRelativeState?.result as { state?: { relativeCumulativeDeltaKg?: unknown } } | undefined)
      ?.state?.relativeCumulativeDeltaKg).not.toBeUndefined();
    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: episodeStart, toDate: finalDate });
    const request = { profileId: 1, episodeId, horizonDays: 7, seed: 443, scenario: fixedForecastScenario, now };
    expect(await experimentalForecastModelEpisode(request, prisma)).not.toBeNull();
    const beforeLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({
      where: { profileId: 1 },
      select: {
        invalidationGeneration: true, currentThroughDate: true, productionStaleFromDate: true,
        productionPublishedGeneration: true, unifiedPublishedGeneration: true,
        unifiedPublicationBlockedFromDate: true,
      },
    });
    expect(isUnifiedGenerationCurrentV1(beforeLifecycle)).toBe(true);
    const beforeProductionRows = await prisma.physiologyV7DailyResult.findMany({
      where: { profileId: 1 }, orderBy: { date: "asc" }, select: { date: true, resultFingerprint: true, updatedAt: true },
    });

    const replacement = await initializeNewModelEpisode({ profileId: 1, startDate: finalDate, now });

    const afterLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({
      where: { profileId: 1 },
      select: {
        invalidationGeneration: true, currentThroughDate: true, productionStaleFromDate: true,
        productionPublishedGeneration: true, unifiedPublishedGeneration: true,
        unifiedPublicationBlockedFromDate: true,
      },
    });
    expect(afterLifecycle).toEqual({ ...beforeLifecycle, unifiedPublishedGeneration: null });
    expect(isProductionGenerationCurrentV1(afterLifecycle)).toBe(true);
    expect(isUnifiedGenerationCurrentV1(afterLifecycle)).toBe(false);
    expect(await prisma.physiologyV7DailyResult.findMany({
      where: { profileId: 1 }, orderBy: { date: "asc" }, select: { date: true, resultFingerprint: true, updatedAt: true },
    })).toEqual(beforeProductionRows);
    expect(await experimentalForecastModelEpisode(request, prisma)).toBeNull();

    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: episodeStart, toDate: finalDate });
    const republished = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(isUnifiedGenerationCurrentV1(republished)).toBe(true);
    expect(await experimentalForecastModelEpisode({ ...request, episodeId: replacement.id }, prisma)).not.toBeNull();
  }, 60_000);

  it("rolls back Unified invalidation when initializeNewModelEpisode partition mutation fails", async () => {
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: episodeStart, toDate: finalDate });
    const request = { profileId: 1, episodeId, horizonDays: 7, seed: 443, scenario: fixedForecastScenario, now };
    expect(await experimentalForecastModelEpisode(request, prisma)).not.toBeNull();
    const beforeLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    const beforePartition = await prisma.modelEpisode.findMany({
      where: { profileId: 1, startDate: { gte: testRangeStart, lte: finalDate } },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
    });
    const beforeProductionRows = await prisma.physiologyV7DailyResult.findMany({
      where: { profileId: 1 }, orderBy: { date: "asc" },
    });

    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION "transient_partition_test_failure"() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'forced ModelEpisode partition mutation rollback'; END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "transient_partition_test_failure"
      BEFORE UPDATE OF "active" ON "ModelEpisode"
      FOR EACH ROW WHEN (OLD."active" IS TRUE AND NEW."active" IS FALSE)
      EXECUTE FUNCTION "transient_partition_test_failure"()
    `);
    try {
      await expect(initializeNewModelEpisode({ profileId: 1, startDate: finalDate, now })).rejects.toThrow(/forced ModelEpisode partition mutation rollback/);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "transient_partition_test_failure" ON "ModelEpisode"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS "transient_partition_test_failure"()');
    }

    expect(await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } })).toEqual(beforeLifecycle);
    expect(isUnifiedGenerationCurrentV1(beforeLifecycle)).toBe(true);
    expect(await prisma.modelEpisode.findMany({
      where: { profileId: 1, startDate: { gte: testRangeStart, lte: finalDate } },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
    })).toEqual(beforePartition);
    expect(await prisma.physiologyV7DailyResult.findMany({
      where: { profileId: 1 }, orderBy: { date: "asc" },
    })).toEqual(beforeProductionRows);
    expect(await experimentalForecastModelEpisode(request, prisma)).not.toBeNull();
  }, 60_000);

  it("invalidates Unified currentness on the automatic restart path without staling production", async () => {
    // The first publication ends before the later BIA-backed run. Advancing
    // the model horizon then gives the real automatic restart a later boundary
    // while keeping the resulting episode partition chronological.
    const initialNow = new Date("2041-03-25T10:00:00.000Z");
    const initialThroughDate = "2041-03-24";
    await prisma.dailyHealthData.updateMany({
      where: { date: { gte: "2041-03-14", lte: episodeStart } },
      data: { bodyFatPercent: null },
    });
    await prisma.dailyHealthData.updateMany({
      where: { date: { gte: "2041-03-25", lte: finalDate } },
      data: { bodyFatPercent: 20 },
    });

    await recalculateModelEpisode({ profileId: 1, episodeId, now: initialNow });
    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: episodeStart, toDate: initialThroughDate });
    const beforeLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(isUnifiedGenerationCurrentV1(beforeLifecycle)).toBe(true);
    const request = { profileId: 1, episodeId, horizonDays: 7, seed: 443, scenario: fixedForecastScenario, now: initialNow };
    expect(await experimentalForecastModelEpisode(request, prisma)).not.toBeNull();
    const beforeProductionPrefix = await prisma.physiologyV7DailyResult.findMany({
      where: { profileId: 1, date: { lte: initialThroughDate } }, orderBy: { date: "asc" },
    });

    // The optional client deliberately exercises the production service's
    // automatic-restart branch directly; the standard wrapper uses an
    // explicit active episode id while coordinating Active Energy refreshes.
    const result = await recalculateModelEpisode({ profileId: 1, now }, prisma);

    expect(result.episodeId).not.toBe(episodeId);
    const afterLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(afterLifecycle.invalidationGeneration).toBe(beforeLifecycle.invalidationGeneration);
    expect(afterLifecycle.productionStaleFromDate).toBe(beforeLifecycle.productionStaleFromDate);
    expect(afterLifecycle.productionPublishedGeneration).toBe(afterLifecycle.invalidationGeneration);
    expect(afterLifecycle.unifiedPublishedGeneration).toBeNull();
    expect(isProductionGenerationCurrentV1(afterLifecycle)).toBe(true);
    expect(isUnifiedGenerationCurrentV1(afterLifecycle)).toBe(false);
    expect(await prisma.physiologyV7DailyResult.findMany({
      where: { profileId: 1, date: { lte: initialThroughDate } }, orderBy: { date: "asc" },
    })).toEqual(beforeProductionPrefix);
    expect(await experimentalForecastModelEpisode(request, prisma)).toBeNull();
    const restartedRequest = { ...request, episodeId: result.episodeId, now };
    expect(await experimentalForecastModelEpisode(restartedRequest, prisma)).toBeNull();

    // Re-run the restarted episode through normal orchestration to materialize
    // its post-commit child shadows before Unified V2 consumes them.
    await recalculateModelEpisode({ profileId: 1, episodeId: result.episodeId, now });
    const productionRepublished = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(isProductionGenerationCurrentV1(productionRepublished)).toBe(true);
    expect(isUnifiedGenerationCurrentV1(productionRepublished)).toBe(false);
    expect(await experimentalForecastModelEpisode(restartedRequest, prisma)).toBeNull();

    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: episodeStart, toDate: finalDate });
    const republished = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(isProductionGenerationCurrentV1(republished)).toBe(true);
    expect(isUnifiedGenerationCurrentV1(republished)).toBe(true);
    expect(republished.unifiedPublishedGeneration).toBe(republished.invalidationGeneration);
    expect(await experimentalForecastModelEpisode(restartedRequest, prisma)).not.toBeNull();
  }, 60_000);

  it("fails closed when Diagnostics has no current incumbent baseline for a 4-day candidate", async () => {
    const baselineNow = new Date("2041-03-30T10:00:00.000Z");
    const candidateNow = new Date("2041-03-31T10:00:00.000Z");
    await prisma.modelEpisode.update({ where: { id: episodeId }, data: { startDate: "2041-03-02" } });
    const baseline = await recalculateModelEpisode({ profileId: 1, episodeId, now: baselineNow }, prisma);
    expect(baseline).toMatchObject({ latestModeledDate: "2041-03-29", completeDays: 28 });
    const baselineDiagnostics = await getModelDiagnostics(1, prisma);
    expect(baselineDiagnostics.currentState.status).toBe("available");
    expect(baselineDiagnostics.dataContinuity.completeDayCount).toBe(28);

    await prisma.dailyHealthData.updateMany({
      where: { date: { gte: "2041-03-02", lte: "2041-03-25" } },
      data: { steps: null, walkingDistanceKm: null },
    });
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-26" } }, data: { bodyFatPercent: 20 },
    });
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-30" } }, data: { steps: null, walkingDistanceKm: null },
    });
    await prisma.physiologyV7Lifecycle.update({
      where: { profileId: 1 },
      data: { invalidationGeneration: { increment: 1 }, productionStaleFromDate: null },
    });
    const staleDiagnostics = await getModelDiagnostics(1, prisma);
    expect(staleDiagnostics.currentState.status).toBe("unavailable");
    expect(staleDiagnostics.dataContinuity.completeDayCount).toBe(0);
    expect(staleDiagnostics.episode.latestModeledDate).toBeNull();

    const before = {
      episode: await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }),
      states: await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } }),
      intervals: await prisma.modelUnknownInterval.findMany({ where: { episodeId }, orderBy: { startDate: "asc" } }),
      episodes: await prisma.modelEpisode.count({ where: { startDate: { gte: testRangeStart, lte: finalDate } } }),
    };

    const first = await recalculateModelEpisode({ profileId: 1, now: candidateNow }, prisma);
    expect(first.episodeId).toBe(episodeId);
    if (first.current === null) throw new Error("Expected current status for stale incumbent result");
    expect(first.current.productionCurrent).toBe(false);
    expect(first.current).toMatchObject({ latestModeledDate: null, daysModeled: 0 });
    const afterFirst = {
      episode: await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }),
      states: await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } }),
      intervals: await prisma.modelUnknownInterval.findMany({ where: { episodeId }, orderBy: { startDate: "asc" } }),
      episodes: await prisma.modelEpisode.count({ where: { startDate: { gte: testRangeStart, lte: finalDate } } }),
    };
    expect(afterFirst).toEqual(before);
    const afterDiagnostics = await getModelDiagnostics(1, prisma);
    expect(afterDiagnostics.episode.latestModeledDate).toBeNull();
    expect(afterDiagnostics.dataContinuity.completeDayCount).toBe(0);

    const repeated = await recalculateModelEpisode({ profileId: 1, now: candidateNow }, prisma);
    expect(repeated.episodeId).toBe(episodeId);
    expect(repeated.current).toMatchObject({ productionCurrent: false, latestModeledDate: null, daysModeled: 0 });
    expect(await prisma.modelEpisode.count({ where: { startDate: { gte: testRangeStart, lte: finalDate } } }))
      .toBe(before.episodes);
    expect(await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } }))
      .toEqual(before.states);
  });

  it("publishes a non-empty incumbent replay before reconsidering a candidate", async () => {
    const baselineNow = new Date("2041-03-30T10:00:00.000Z");
    const candidateNow = new Date("2041-03-31T10:00:00.000Z");
    await prisma.modelEpisode.update({ where: { id: episodeId }, data: { startDate: "2041-03-02" } });
    await recalculateModelEpisode({ profileId: 1, episodeId, now: baselineNow }, prisma);

    await prisma.dailyHealthData.updateMany({
      where: { date: { gte: "2041-03-22", lte: "2041-03-25" } },
      data: { steps: null, walkingDistanceKm: null },
    });
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-26" } }, data: { bodyFatPercent: 20 },
    });
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-30" } }, data: { steps: null, walkingDistanceKm: null },
    });
    await prisma.physiologyV7Lifecycle.update({
      where: { profileId: 1 },
      data: { invalidationGeneration: { increment: 1 }, productionStaleFromDate: null },
    });

    const staleDiagnostics = await getModelDiagnostics(1, prisma);
    expect(staleDiagnostics.episode.latestModeledDate).toBeNull();
    expect(staleDiagnostics.dataContinuity.completeDayCount).toBe(0);

    const episodeCount = await prisma.modelEpisode.count({
      where: { startDate: { gte: testRangeStart, lte: finalDate } },
    });
    const rebuilt = await recalculateModelEpisode({ profileId: 1, now: candidateNow }, prisma);
    expect(rebuilt.episodeId).toBe(episodeId);
    if (rebuilt.current === null) throw new Error("Expected current status after incumbent replay");
    expect(rebuilt.current.productionCurrent).toBe(true);
    expect(rebuilt.current.latestModeledDate).not.toBeNull();
    const currentDiagnostics = await getModelDiagnostics(1, prisma);
    expect(currentDiagnostics.episode.latestModeledDate).toBe(rebuilt.current.latestModeledDate);
    expect(currentDiagnostics.dataContinuity.completeDayCount).toBeGreaterThan(0);
    expect(await prisma.modelEpisode.count({
      where: { startDate: { gte: testRangeStart, lte: finalDate } },
    })).toBe(episodeCount);

    const repeated = await recalculateModelEpisode({ profileId: 1, now: candidateNow }, prisma);
    expect(repeated.episodeId).toBe(episodeId);
  });

  it("queues recalculation on the existing active episode when recovery is required", async () => {
    const candidateNow = new Date("2041-03-31T10:00:00.000Z");
    await prisma.modelEpisode.update({ where: { id: episodeId }, data: { startDate: "2041-03-02" } });
    await recalculateModelEpisode({ profileId: 1, episodeId, now: candidateNow }, prisma);
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-30" } }, data: { steps: null, walkingDistanceKm: null },
    });
    const current = await recalculateModelEpisode({ profileId: 1, episodeId, now: candidateNow }, prisma);
    expect(current).toMatchObject({ episodeId, recoveryRequired: true });

    const before = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    const episodeCount = await prisma.modelEpisode.count({
      where: { startDate: { gte: testRangeStart, lte: finalDate } },
    });
    const previousQaMode = process.env.BODYCAST_QA_MODE;
    const previousQaNow = process.env.BODYCAST_QA_NOW;
    process.env.BODYCAST_QA_MODE = "1";
    process.env.BODYCAST_QA_NOW = candidateNow.toISOString();

    let response: Response;
    try {
      response = await postForecastAction(new Request("http://localhost/api/forecast/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "recalculate" }),
      }));
    } finally {
      if (previousQaMode === undefined) delete process.env.BODYCAST_QA_MODE;
      else process.env.BODYCAST_QA_MODE = previousQaMode;
      if (previousQaNow === undefined) delete process.env.BODYCAST_QA_NOW;
      else process.env.BODYCAST_QA_NOW = previousQaNow;
    }

    expect(response.status).toBe(202);
    const payload = await response.json();
    expect(payload).toMatchObject({ status: "queued", generation: expect.any(Number) });
    const queuedJob = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(queuedJob.requestedGeneration).toBe(payload.generation);
    expect(queuedJob.completedGeneration).toBeLessThan(queuedJob.requestedGeneration);

    const after = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(after).toMatchObject({ id: before.id, startDate: before.startDate, active: true });
    expect(await prisma.modelEpisode.count({ where: { active: true } })).toBe(1);
    expect(await prisma.modelEpisode.count({
      where: { startDate: { gte: testRangeStart, lte: finalDate } },
    })).toBe(episodeCount);
  });

  it("switches only to a strictly improved candidate and does not churn on the next recalculate", async () => {
    const switched = await recalculateModelEpisode({ profileId: 1, now }, prisma);
    expect(switched.episodeId).not.toBe(episodeId);
    expect(await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } })).toMatchObject({
      active: false,
    });
    expect(await prisma.modelEpisode.findUniqueOrThrow({ where: { id: switched.episodeId } })).toMatchObject({
      active: true,
      modelVersion: "bodycast-physiology-v7",
    });
    const countAfterSwitch = await prisma.modelEpisode.count({
      where: { startDate: { gte: testRangeStart, lte: finalDate } },
    });
    const repeated = await recalculateModelEpisode({ profileId: 1,
      now: new Date(now.getTime() + 5 * 60_000),
    }, prisma);
    expect(repeated.episodeId).toBe(switched.episodeId);
    expect(await prisma.modelEpisode.count({
      where: { startDate: { gte: testRangeStart, lte: finalDate } },
    })).toBe(countAfterSwitch);
    expect(await prisma.modelEpisode.count({ where: { active: true } })).toBe(1);
  });

  it("does not switch on a readiness tie, including repeated recalculation", async () => {
    await prisma.modelEpisode.update({ where: { id: episodeId }, data: { startDate: "2041-03-14" } });
    const current = await recalculateModelEpisode({ profileId: 1, episodeId, now }, prisma);
    expect(current).toMatchObject({ latestModeledDate: finalDate, completeDays: 17 });
    await prisma.modelEpisode.update({
      where: { id: episodeId }, data: { modelVersion: "bodycast-physiology-v6" },
    });
    const before = {
      episode: await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }),
      states: await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } }),
      episodes: await prisma.modelEpisode.count({ where: { startDate: { gte: testRangeStart, lte: finalDate } } }),
    };

    const first = await recalculateModelEpisode({ profileId: 1, now }, prisma);
    const repeated = await recalculateModelEpisode({ profileId: 1, now }, prisma);
    expect(first.episodeId).toBe(episodeId);
    expect(repeated.episodeId).toBe(episodeId);
    expect(await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } })).toEqual(before.episode);
    expect(await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } }))
      .toEqual(before.states);
    expect(await prisma.modelEpisode.count({ where: { startDate: { gte: testRangeStart, lte: finalDate } } }))
      .toBe(before.episodes);
    expect(await prisma.modelEpisode.count({ where: { active: true } })).toBe(1);
  });

  it("keeps one active episode during concurrent automatic recalculations", async () => {
    const outcomes = await Promise.allSettled([
      recalculateModelEpisode({ profileId: 1, now }, prisma),
      recalculateModelEpisode({ profileId: 1, now: new Date(now.getTime() + 1_000) }, prisma),
    ]);
    expect(outcomes).toHaveLength(2);
    expect(outcomes.some((outcome) => outcome.status === "fulfilled")).toBe(true);
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") {
        // No automatic retry: a losing SERIALIZABLE transaction fails closed.
        const reason = outcome.reason as { code?: unknown; meta?: unknown };
        expect(["P2034", "P2010"]).toContain(reason.code);
        if (reason.code === "P2010") {
          expect(reason.meta).toMatchObject({ code: "40001" });
        }
      }
    }
    expect(await prisma.modelEpisode.count({ where: { active: true } })).toBe(1);
    expect(await prisma.modelEpisode.count({ where: { startDate: { gte: testRangeStart, lte: finalDate } } }))
      .toBeLessThanOrEqual(2);
  });

  it("treats missing strength records as rest days instead of stopping the model prefix", async () => {
    const restDates = ["2041-03-25", "2041-03-27"];
    await prisma.dailyHealthData.updateMany({
      where: { date: { in: restDates } },
      data: { strengthTrainingMinutes: null, workoutFeedObserved: false },
    });

    const recalculated = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(recalculated).toMatchObject({
      daysPersisted: 11,
      resolvedUntil: finalDate,
      continuityStatus: "resolved",
      recoveryRequired: false,
      unknownIntervals: [],
    });
    expect(await prisma.dailyModelState.count({ where: { episodeId, status: "complete" } })).toBe(11);
    expect(await prisma.modelUnknownInterval.count({ where: { episodeId } })).toBe(0);
  });

  it("reads compact diagnostics from PostgreSQL without mutating model records", async () => {
    const before = {
      episode: await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }),
      stateCount: await prisma.dailyModelState.count({ where: { episodeId } }),
      recoveryCount: await prisma.modelRecoveryRun.count({ where: { episodeId } }),
    };
    const diagnostics = await getModelDiagnostics(1, prisma);
    const after = {
      episode: await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }),
      stateCount: await prisma.dailyModelState.count({ where: { episodeId } }),
      recoveryCount: await prisma.modelRecoveryRun.count({ where: { episodeId } }),
    };
    expect(diagnostics.episode.id).toBe(episodeId);
    expect(diagnostics.dataContinuity).toMatchObject({
      recentWindowDays: 28,
      noWorkIntervalSemantics: "zero-occupational-work-not-missing",
    });
    expect(diagnostics.currentState.status).toBe("unavailable");
    expect(diagnostics.forecastReadiness).toMatchObject({ allowed: false, reasons: ["current-state-unavailable"] });
    expect(JSON.stringify(diagnostics)).not.toMatch(/ensemble|posteriorSummary|observationDates|topParticleOrigins/);
    if (diagnostics.episode.latestModeledDate) {
      const latestModeledDay = await prisma.dailyModelState.findUniqueOrThrow({
        where: { episodeId_date: { episodeId, date: diagnostics.episode.latestModeledDate } },
        select: { date: true, status: true, energyExpenditureKcal: true },
      });
      expect(diagnostics.energyHistory.latestModeledDay).toEqual(
        latestModeledDay.status === "complete" || latestModeledDay.status === "incomplete"
          ? { date: latestModeledDay.date, status: latestModeledDay.status, expenditureKcalPerDay: latestModeledDay.energyExpenditureKcal }
          : null,
      );
      const previousDates = Array.from({ length: 7 }, (_, index) => addCalendarDays(diagnostics.episode.latestModeledDate!, index - 7));
      const previousRows = await prisma.dailyModelState.findMany({
        where: { episodeId, date: { gte: previousDates[0], lt: diagnostics.episode.latestModeledDate } },
        orderBy: { date: "asc" },
        select: { date: true, status: true, energyExpenditureKcal: true },
      });
      const previousByDate = new Map(previousRows.map((row) => [row.date, row]));
      const expectedPreviousCompletedDays = previousDates.map((date) => {
        const row = previousByDate.get(date);
        return {
          date,
          expenditureKcalPerDay: row?.status === "complete" && row.energyExpenditureKcal !== null
            ? row.energyExpenditureKcal
            : null,
        };
      });
      expect(diagnostics.energyHistory.previousCompletedDays).toEqual(expectedPreviousCompletedDays);
    }
    expect(after).toEqual(before);
  });

  it("forecasts current V2 state reproducibly without mutating model history", async () => {
    await prepareCurrentForecastV2(now);
    const beforeEpisode = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    const beforeStates = await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
    });
    const first = await forecastModelEpisode({ profileId: 1,
      episodeId, horizonDays: 30, seed: 88, scenario: fixedForecastScenario,
      config: { pathCount: 32 }, now,
    }, prisma);
    const second = await forecastModelEpisode({ profileId: 1,
      episodeId, horizonDays: 30, seed: 88, scenario: fixedForecastScenario,
      config: { pathCount: 32 }, now,
    }, prisma);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      status: "ok", initialStateQuality: "deterministic",
      forecastVersion: "experimental-forecast-v2", modelVersion: "bodycast-physiology-v7",
    });
    expect("dates" in first && first.dates).toHaveLength(30);
    expect(await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }))
      .toEqual(beforeEpisode);
    expect(await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
    })).toEqual(beforeStates);
    expect(await prisma.modelRecoveryRun.count({ where: { episodeId } })).toBe(0);
  });

  it("reclaims a durable worker claim after the owning process exits", async () => {
    await prisma.trainingRefreshJob.create({
      data: {
        profileId: 1,
        requestedGeneration: 1,
        completedGeneration: 0,
        dueAt: new Date("2000-01-01T00:00:00.000Z"),
        nextAttemptAt: new Date("2000-01-01T00:00:00.000Z"),
      },
    });
    const workerUrl = pathToFileURL(resolve(process.cwd(), "src/modules/training/training-refresh-worker.ts")).href;
    const runWorkerAndExitAfterClaim = () => spawnSync(process.execPath, [
      "--import", "tsx", "--input-type=module", "-e",
      `const worker = await import(${JSON.stringify(workerUrl)}); await worker.default.processNextTrainingRefreshJob({ afterClaim: () => process.exit(0) }); process.exit(2);`,
    ], { cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: 30_000 });

    const firstExit = runWorkerAndExitAfterClaim();
    expect(firstExit.error?.message).toBeUndefined();
    expect(firstExit.status, firstExit.stderr).toBe(0);
    const firstClaim = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(firstClaim).toMatchObject({ requestedGeneration: 1, completedGeneration: 0, attemptCount: 1 });
    expect(firstClaim.leaseToken).toBeTruthy();
    const firstLeaseToken = firstClaim.leaseToken;

    await prisma.trainingRefreshJob.update({
      where: { profileId: 1 },
      data: {
        leaseUntil: new Date("2000-01-01T00:00:00.000Z"),
        lastProgressAt: new Date("2000-01-01T00:00:00.000Z"),
      },
    });
    const restartedWorker = runWorkerAndExitAfterClaim();
    expect(restartedWorker.error?.message).toBeUndefined();
    expect(restartedWorker.status, restartedWorker.stderr).toBe(0);
    const reclaimed = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(reclaimed).toMatchObject({ requestedGeneration: 1, completedGeneration: 0, attemptCount: 2 });
    expect(reclaimed.leaseToken).toBeTruthy();
    expect(reclaimed.leaseToken).not.toBe(firstLeaseToken);
  }, 90_000);

  it("republishes the active V4 snapshot after the request signal is aborted", async () => {
    await prepareCurrentForecastV2(now);
    const health = await prisma.dailyHealthData.findUniqueOrThrow({
      where: { profileId_date: { profileId: 1, date: finalDate } },
    });
    const suffix = Date.now();
    const workout = await prisma.workout.create({
      data: {
        profileId: 1,
        dailyHealthDataId: health.id,
        sourceIdentity: `m1-recalculation-${suffix}`,
        type: TRADITIONAL_STRENGTH_TRAINING_TYPE,
        startAt: new Date("2041-03-30T08:00:00.000Z"),
        endAt: new Date("2041-03-30T08:30:00.000Z"),
        durationMinutes: 30,
        activeEnergyKcal: 240,
      },
    });
    try {
      await materializeActiveEnergyCandidatesV1(1);
      const sourceBefore = await inventoryV4RecoveryRawSourcesV1(prisma);
      const eventBefore = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
        where: { profileId: 1, aliases: { some: { sourceType: "workout", sourceId: String(workout.id) } } },
        include: { candidates: true },
      });
      expect(eventBefore.isStale).toBe(false);
      expect(eventBefore.currentSource).toBe("device-kcal");
      expect(eventBefore.candidates.map(({ source }) => source)).toEqual(["device-kcal"]);
      const publicationBeforeDetails = {
        resolutionFingerprint: eventBefore.currentResolutionFingerprint,
        resolutionRevision: eventBefore.resolutionRevision,
        source: eventBefore.currentSource,
        kcal: eventBefore.currentKcal,
        candidates: eventBefore.candidates.map(({ source, sourceIdentity, sourceFingerprint, availability, valueKcal }) => ({
          source, sourceIdentity, sourceFingerprint, availability, valueKcal,
        })).sort((left, right) => left.sourceIdentity.localeCompare(right.sourceIdentity)),
      };
      const publicationBefore = stableSha256(JSON.stringify(publicationBeforeDetails));

      await prisma.$transaction(async (tx) => {
        const lifecycle = new PhysiologyV7PersistenceRepository(tx);
        await lifecycle.lockProfile(1);
        await lifecycle.invalidateUnifiedPublication(1);
      });
      expect(await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } }))
        .toMatchObject({ unifiedPublishedGeneration: null, unifiedPublishedRolloutEpoch: null });

      const previousQaMode = process.env.BODYCAST_QA_MODE;
      const previousQaNow = process.env.BODYCAST_QA_NOW;
      process.env.BODYCAST_QA_MODE = "1";
      process.env.BODYCAST_QA_NOW = now.toISOString();
      let response: Response;
      try {
        const clientRequest = new AbortController();
        const pendingResponse = postForecastAction(new Request("http://localhost/api/forecast/action", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "recalculate" }),
          signal: clientRequest.signal,
        }));
        setTimeout(() => clientRequest.abort(), 0);
        response = await pendingResponse;
        expect(clientRequest.signal.aborted).toBe(true);
      } finally {
        if (previousQaMode === undefined) delete process.env.BODYCAST_QA_MODE;
        else process.env.BODYCAST_QA_MODE = previousQaMode;
        if (previousQaNow === undefined) delete process.env.BODYCAST_QA_NOW;
        else process.env.BODYCAST_QA_NOW = previousQaNow;
      }

      expect(response.status).toBe(202);
      expect(response.body).not.toBeNull();
      await response.body?.cancel();
      const queued = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
      expect(queued.requestedGeneration).toBeGreaterThan(queued.completedGeneration);
      const realNow = new Date();
      vi.setSystemTime(now);
      try {
        expect(await processNextTrainingRefreshJob()).toBe(true);
        const refreshJob = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
        expect(refreshJob.completedGeneration).toBe(queued.requestedGeneration);
      } finally {
        vi.setSystemTime(realNow);
      }
      const sourceAfter = await inventoryV4RecoveryRawSourcesV1(prisma);
      expect(sourceAfter.sourceFingerprint).toBe(sourceBefore.sourceFingerprint);
      const eventAfter = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
        where: { profileId: 1, aliases: { some: { sourceType: "workout", sourceId: String(workout.id) } } },
        include: { candidates: true },
      });
      const publicationAfterDetails = {
        resolutionFingerprint: eventAfter.currentResolutionFingerprint,
        resolutionRevision: eventAfter.resolutionRevision,
        source: eventAfter.currentSource,
        kcal: eventAfter.currentKcal,
        candidates: eventAfter.candidates.map(({ source, sourceIdentity, sourceFingerprint, availability, valueKcal }) => ({
          source, sourceIdentity, sourceFingerprint, availability, valueKcal,
        })).sort((left, right) => left.sourceIdentity.localeCompare(right.sourceIdentity)),
      };
      const publicationAfter = stableSha256(JSON.stringify(publicationAfterDetails));
      expect(eventAfter.isStale).toBe(false);
      expect(eventAfter.currentSource).toBe("bodycast-strength-met-fallback");
      expect(eventAfter.currentKcal).toBe(Number(eventAfter.currentKcal?.toFixed(6)));
      const activeEnergyEvidence = eventAfter.currentProvenance as { evidence?: { massKg?: number; dynamicRmrKcalPerDay?: number } };
      expect(activeEnergyEvidence.evidence?.massKg)
        .toBe(Number(activeEnergyEvidence.evidence?.massKg?.toFixed(6)));
      expect(activeEnergyEvidence.evidence?.dynamicRmrKcalPerDay)
        .toBe(Number(activeEnergyEvidence.evidence?.dynamicRmrKcalPerDay?.toFixed(6)));
      expect(eventAfter.resolutionRevision).toBeGreaterThan(eventBefore.resolutionRevision);
      expect(publicationAfterDetails).not.toEqual(publicationBeforeDetails);
      expect(publicationAfter).not.toBe(publicationBefore);
      const lifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
      expect(lifecycle).toMatchObject({
        unifiedTargetRevision: expect.stringContaining("unified-experimental-physiology-state-v4"),
        unifiedRolloutEpoch: 1,
        unifiedPublishedRolloutEpoch: 1,
        unifiedPublishedGeneration: lifecycle.invalidationGeneration,
        productionPublishedGeneration: lifecycle.invalidationGeneration,
        productionStaleFromDate: null,
      });
      await expect(verifyUnifiedV4ReadyForTraffic({ profileId: 1 })).resolves.toMatchObject({ rolloutEpoch: 1 });
      const forecast = await forecastModelEpisode({ profileId: 1,
        episodeId,
        horizonDays: 30,
        seed: 88,
        scenario: fixedForecastScenario,
        config: { pathCount: 32 },
        now,
      }, prisma);
      expect(forecast).toMatchObject({ status: "ok", forecastVersion: "experimental-forecast-v2" });
    } finally {
      await prisma.activeEnergyCanonicalEvent.deleteMany({
        where: { profileId: 1, aliases: { some: { workoutId: workout.id } } },
      });
      await prisma.workout.deleteMany({ where: { id: workout.id } });
    }
  });

  it("keeps the queued recalculation after an HTTP client disconnects while enqueue is blocked", async () => {
    await prepareCurrentForecastV2(now);
    const previousQaMode = process.env.BODYCAST_QA_MODE;
    const previousQaNow = process.env.BODYCAST_QA_NOW;
    process.env.BODYCAST_QA_MODE = "1";
    process.env.BODYCAST_QA_NOW = now.toISOString();

    let releaseProfileLock!: () => void;
    let markProfileLockHeld!: () => void;
    const profileLockReleased = new Promise<void>((resolve) => { releaseProfileLock = resolve; });
    const profileLockHeld = new Promise<void>((resolve) => { markProfileLockHeld = resolve; });
    let markRouteCompleted!: (status: number) => void;
    const routeCompleted = new Promise<number>((resolve) => { markRouteCompleted = resolve; });
    let markTransportClosed!: () => void;
    const transportClosed = new Promise<void>((resolve) => { markTransportClosed = resolve; });
    let clientRequest: ReturnType<typeof createHttpRequest> | null = null;
    let disconnectTimeout: ReturnType<typeof setTimeout> | null = null;
    const server = createServer((incoming, outgoing) => {
      const requestController = new AbortController();
      outgoing.on("close", () => {
        if (!outgoing.writableEnded) {
          requestController.abort();
          markTransportClosed();
        }
      });
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (typeof value === "string") headers.set(name, value);
          else if (Array.isArray(value)) headers.set(name, value.join(", "));
        }
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("HTTP test server address is unavailable");
        const routeRequest = new Request(`http://127.0.0.1:${address.port}${incoming.url ?? "/"}`, {
          method: incoming.method,
          headers,
          body: Buffer.concat(chunks),
          signal: requestController.signal,
        });
        const routeResponse = await postForecastAction(routeRequest);
        const responseBody = await routeResponse.arrayBuffer();
        markRouteCompleted(routeResponse.status);
        if (!outgoing.destroyed) {
          outgoing.writeHead(routeResponse.status, Object.fromEntries(routeResponse.headers.entries()));
          outgoing.end(Buffer.from(responseBody));
        }
      })().catch((error: unknown) => {
        markRouteCompleted(500);
        if (!outgoing.destroyed) {
          outgoing.statusCode = 500;
          outgoing.end(error instanceof Error ? error.message : "route failed");
        }
      });
    });

    let profileLockTask: Promise<void> | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const serverAddress = server.address();
      if (!serverAddress || typeof serverAddress === "string") throw new Error("HTTP test server did not bind");
      profileLockTask = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(
            CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS integer),
            CAST(${1} AS integer)
          ) IS NULL AS locked
        `;
        markProfileLockHeld();
        await profileLockReleased;
      });
      await profileLockHeld;

      const request = createHttpRequest({
        hostname: "127.0.0.1",
        port: serverAddress.port,
        path: "/api/forecast/action",
        method: "POST",
        headers: {
          origin: `http://127.0.0.1:${serverAddress.port}`,
          "content-type": "application/json",
        },
      });
      clientRequest = request;
      request.on("error", () => undefined);
      await new Promise<void>((resolve, reject) => {
        request.once("finish", resolve);
        request.once("error", reject);
        request.end(JSON.stringify({ action: "recalculate" }));
      });

      const deadline = Date.now() + 5_000;
      let routeWaitingForLock = false;
      while (Date.now() < deadline) {
        const waitingLocks = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)::bigint AS count
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND granted = false
            AND classid = CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS oid)
            AND objid = CAST(${1} AS oid)
            AND objsubid = 2
        `;
        if (Number(waitingLocks[0]?.count ?? BigInt(0)) > 0) {
          routeWaitingForLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(routeWaitingForLock).toBe(true);
      clientRequest.destroy();
      await Promise.race([
        transportClosed,
        new Promise<never>((_, reject) => {
          disconnectTimeout = setTimeout(() => reject(new Error("HTTP response socket did not close")), 5_000);
        }),
      ]);
      if (disconnectTimeout) clearTimeout(disconnectTimeout);

      releaseProfileLock();
      await profileLockTask;
      expect(await routeCompleted).toBe(202);
      const queued = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
      expect(queued.requestedGeneration).toBeGreaterThan(queued.completedGeneration);

      const realNow = new Date();
      vi.setSystemTime(now);
      try {
        expect(await processNextTrainingRefreshJob()).toBe(true);
        const completed = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
        expect(completed.completedGeneration).toBe(queued.requestedGeneration);
        await expect(verifyUnifiedV4ReadyForTraffic({ profileId: 1 })).resolves.toMatchObject({ rolloutEpoch: 1 });
      } finally {
        vi.setSystemTime(realNow);
      }
    } finally {
      clientRequest?.destroy();
      if (disconnectTimeout) clearTimeout(disconnectTimeout);
      releaseProfileLock();
      if (profileLockTask) await profileLockTask.catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (previousQaMode === undefined) delete process.env.BODYCAST_QA_MODE;
      else process.env.BODYCAST_QA_MODE = previousQaMode;
      if (previousQaNow === undefined) delete process.env.BODYCAST_QA_NOW;
      else process.env.BODYCAST_QA_NOW = previousQaNow;
    }
  }, 90_000);

  it("coalesces concurrent manual recalculations from separate processes into one pending generation", async () => {
    await prepareCurrentForecastV2(now);

    let releaseProfileLock!: () => void;
    let markProfileLockHeld!: () => void;
    const profileLockReleased = new Promise<void>((resolve) => { releaseProfileLock = resolve; });
    const profileLockHeld = new Promise<void>((resolve) => { markProfileLockHeld = resolve; });
    const queueUrl = pathToFileURL(resolve(process.cwd(), "src/modules/training/training-refresh-queue.ts")).href;
    const childScript = `
      const { PrismaClient } = await import("@prisma/client");
      const queueModule = await import(${JSON.stringify(queueUrl)});
      const enqueueManualModelRecalculationInTransaction = queueModule.enqueueManualModelRecalculationInTransaction
        ?? queueModule.default?.enqueueManualModelRecalculationInTransaction;
      const prisma = new PrismaClient();
      try {
        const generation = await prisma.$transaction((tx) => enqueueManualModelRecalculationInTransaction(tx, {
          profileId: 1,
          dirtyFromDate: ${JSON.stringify(episodeStart)},
        }));
        process.stdout.write(JSON.stringify({ generation }));
      } finally {
        await prisma.$disconnect();
      }
    `;
    const children: Array<ReturnType<typeof spawn>> = [];
    const childResults: Array<Promise<{ generation: number }>> = [];
    let profileLockTask: Promise<void> | null = null;

    try {
      profileLockTask = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(
            CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS integer),
            CAST(${1} AS integer)
          ) IS NULL AS locked
        `;
        markProfileLockHeld();
        await profileLockReleased;
      });
      await profileLockHeld;

      for (let index = 0; index < 2; index += 1) {
        const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
          cwd: process.cwd(),
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        children.push(child);
        const childResult = new Promise<{ generation: number }>((resolve, reject) => {
          let stdout = "";
          let stderr = "";
          child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
          child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
          child.once("error", reject);
          child.once("close", (code) => {
            if (code !== 0) {
              reject(new Error(`Manual recalculation child exited ${code}: ${stderr}`));
              return;
            }
            try {
              resolve(JSON.parse(stdout) as { generation: number });
            } catch (error) {
              reject(new Error(`Manual recalculation child returned invalid output: ${stdout}; ${String(error)}`));
            }
          });
        });
        void childResult.catch(() => undefined);
        childResults.push(childResult);
      }

      const deadline = Date.now() + 10_000;
      let waitingProcessCount = 0;
      while (Date.now() < deadline) {
        const waitingLocks = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)::bigint AS count
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND granted = false
            AND classid = CAST(${PHYSIOLOGY_V7_PROFILE_LOCK_NAMESPACE} AS oid)
            AND objid = CAST(${1} AS oid)
            AND objsubid = 2
        `;
        waitingProcessCount = Number(waitingLocks[0]?.count ?? BigInt(0));
        if (waitingProcessCount >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(waitingProcessCount).toBe(2);

      releaseProfileLock();
      await profileLockTask;
      const results = await Promise.all(childResults);
      expect(results.map(({ generation }) => generation)).toEqual([1, 1]);

      const queued = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: 1 } });
      expect(queued).toMatchObject({
        requestedGeneration: 1,
        completedGeneration: 0,
        manualRecalculationGeneration: 1,
      });
      expect(queued.requestedGeneration).toBeGreaterThan(queued.completedGeneration);
    } finally {
      releaseProfileLock();
      if (profileLockTask) await profileLockTask.catch(() => undefined);
      for (const child of children) {
        if (child.exitCode === null && !child.killed) child.kill();
      }
    }
  }, 90_000);

  it("uses only current production and Unified generations for the Forecast V1 historical anchor", async () => {
    const currentProduction = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(currentProduction.episodeId).toBe(episodeId);
    const productionLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(productionLifecycle.productionPublishedGeneration).toBe(productionLifecycle.invalidationGeneration);
    expect(productionLifecycle.productionStaleFromDate).toBeNull();

    await prisma.$transaction(async (tx) => {
      const lifecycle = new PhysiologyV7PersistenceRepository(tx);
      await lifecycle.lockProfile(1);
      await tx.physiologyV7Lifecycle.update({
        where: { profileId: 1 },
        data: {
          unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
          unifiedRolloutEpoch: 0,
          unifiedPublishedRolloutEpoch: null,
          unifiedPublishedGeneration: null,
        },
      });
    });
    await rebuildUnifiedExperimentalPhysiologyStateV1({
      profileId: 1,
      fromDate: episodeStart,
      toDate: finalDate,
      targetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
      rolloutEpoch: 0,
    });
    await verifyAndPublishUnifiedV3Postflight({ profileId: 1 });
    const request = { profileId: 1, episodeId, horizonDays: 7, seed: 443, scenario: fixedForecastScenario, now };
    const currentAnchor = await experimentalForecastModelEpisode(request, prisma);
    expect(currentAnchor).not.toBeNull();
    expect(currentAnchor && "dates" in currentAnchor && currentAnchor.dates[0]?.date).toBe("2041-03-31");
    if (!currentAnchor || !("dates" in currentAnchor)) throw new Error("expected Experimental Forecast V1 result");
    const latestUnified = await prisma.unifiedExperimentalPhysiologyStateV2.findUniqueOrThrow({
      where: { profileId_modelEpisodeId_date: { profileId: 1, modelEpisodeId: episodeId, date: finalDate } },
    });
    const persistedState = latestUnified.state as Record<string, unknown>;
    const relativeMuscle = persistedState.relativeMuscle as Record<string, unknown>;
    await prisma.unifiedExperimentalPhysiologyStateV2.update({
      where: { id: latestUnified.id },
      data: { state: {
        ...persistedState,
        relativeMuscle: {
          ...relativeMuscle,
          dailyTrainingSignalKg: -0.039,
          cumulativeDiagnosticKg: 123.456,
          dailySignalProvenance: "experimental-skeletal-muscle-delta-v2",
          cumulativeProvenance: "experimental-cessation-detraining-v2",
          authoritativeUse: "forbidden",
        },
      } as never },
    });
    const relativeChangedAnchor = await experimentalForecastModelEpisode(request, prisma);
    expect(relativeChangedAnchor).not.toBeNull();
    if (!relativeChangedAnchor || !("dates" in relativeChangedAnchor)) throw new Error("expected Experimental Forecast V1 result");
    expect(relativeChangedAnchor.experimentalCurrent).toEqual(currentAnchor.experimentalCurrent);
    expect(relativeChangedAnchor.dates).toEqual(currentAnchor.dates);
    await prisma.unifiedExperimentalPhysiologyStateV2.update({
      where: { id: latestUnified.id }, data: { state: latestUnified.state as never },
    });
    const unifiedLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(unifiedLifecycle.unifiedPublishedGeneration).toBe(unifiedLifecycle.invalidationGeneration);

    await prisma.$transaction(async (tx) => {
      await new PhysiologyV7PersistenceRepository(tx).invalidate(1, finalDate);
    });
    const invalidatedAnchor = await experimentalForecastModelEpisode(request, prisma);
    expect(invalidatedAnchor).toBeNull();

    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const productionOnly = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(productionOnly.productionPublishedGeneration).toBe(productionOnly.invalidationGeneration);
    expect(productionOnly.productionStaleFromDate).toBeNull();
    expect(productionOnly.unifiedPublishedGeneration).not.toBe(productionOnly.invalidationGeneration);
    expect(await experimentalForecastModelEpisode(request, prisma)).toBeNull();

    await rebuildUnifiedExperimentalPhysiologyStateV1({ profileId: 1, fromDate: finalDate, toDate: finalDate });
    const republishedAnchor = await experimentalForecastModelEpisode(request, prisma);
    expect(republishedAnchor).not.toBeNull();
    expect(republishedAnchor && "dates" in republishedAnchor && republishedAnchor.dates[0]?.date).toBe("2041-03-31");
  }, 60_000);

  it("refreshes an unavailable Stepper candidate after replay creates its D-1 model mass", async () => {
    const workoutDate = finalDate;
    const predecessorDate = addCalendarDays(workoutDate, -1);
    const workoutStart = new Date("2041-03-30T08:00:00.000Z");
    const workoutEnd = new Date("2041-03-30T08:20:00.000Z");
    const massWindowStart = addCalendarDays(workoutDate, -7);
    await prisma.dailyHealthData.updateMany({
      where: { date: { gte: massWindowStart, lte: workoutDate } },
      data: { weightKg: null },
    });
    expect(await prisma.healthMetricSample.count({
      where: { metric: "weight-kg", date: { gte: massWindowStart, lte: addCalendarDays(workoutDate, 7) } },
    })).toBe(0);
    await prisma.workout.deleteMany({ where: { sourceIdentity: "active-energy-stepper-post-replay" } });
    const health = await prisma.dailyHealthData.findUniqueOrThrow({ where: { profileId_date: { profileId: 1, date: workoutDate } } });
    const workout = await prisma.workout.create({
      data: { profileId: 1,
        dailyHealthDataId: health.id,
        sourceIdentity: "active-energy-stepper-post-replay",
        type: STAIR_CLIMBING_TYPE,
        startAt: workoutStart,
        endAt: workoutEnd,
        durationMinutes: 20,
        activeEnergyKcal: 90,
      },
    });
    await prisma.healthActivityInterval.createMany({
      data: [400, 350, 450, 400].map((value, index) => ({
        profileId: 1,
        date: workoutDate,
        metric: "steps",
        startAt: new Date(workoutStart.getTime() + index * 5 * 60_000),
        endAt: new Date(workoutStart.getTime() + (index + 1) * 5 * 60_000),
        value,
        sourceFingerprint: `active-energy-post-replay-${index}`,
      })),
    });
    const lifecycle = await prisma.$transaction(async (tx) => {
      const repository = new PhysiologyV7PersistenceRepository(tx);
      await repository.ensureLifecycle(1, workoutDate);
      return tx.physiologyV7Lifecycle.update({
        where: { profileId: 1 },
        data: {
          staleFromDate: workoutDate,
          productionStaleFromDate: workoutDate,
          currentThroughDate: predecessorDate,
          productionPublishedGeneration: null,
          unifiedPublishedGeneration: null,
          invalidationGeneration: { increment: 1 },
        },
      });
    });
    const initialGeneration = lifecycle.invalidationGeneration;

    await recordExperimentalStepperActiveEnergyShadow({ workoutId: workout.id, profileId: 1 });
    const initialShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({ where: { workoutId: workout.id } });
    expect(initialShadow.result).toMatchObject({
      availability: "unavailable",
      unavailableReason: "missing-body-mass",
      massReference: { status: "unavailable" },
    });
    const beforeResolution = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
      where: { profileId: 1, aliases: { some: { sourceType: "workout", sourceId: String(workout.id) } } },
    });
    expect(beforeResolution.currentSource).toBe("device-kcal");

    const result = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(result.episodeId).toBe(episodeId);
    expect(result.latestModeledDate).toBe(finalDate);
    const predecessor = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: predecessorDate } },
    });
    expect(predecessor.status).toBe("complete");
    expect(predecessor.filteredWeightKg).not.toBeNull();
    const refreshedShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({ where: { workoutId: workout.id } });
    const initialResult = initialShadow.result as { inputFingerprint: string };
    const refreshedResult = refreshedShadow.result as {
      availability: string;
      estimatedActiveKcal: number | null;
      inputFingerprint: string;
      massReference: { status: string; sourceDate: string | null; sourceId: string | null };
    };
    expect(refreshedResult.availability).toBe("available");
    expect(refreshedResult.estimatedActiveKcal).toBeGreaterThan(0);
    expect(refreshedResult.inputFingerprint).not.toBe(initialResult.inputFingerprint);
    expect(refreshedResult.massReference).toMatchObject({ status: "model-estimated", sourceDate: predecessorDate });
    expect(refreshedResult.massReference.sourceId).toContain("daily-model-state:");

    const finalEvent = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
      where: { profileId: 1, aliases: { some: { sourceType: "workout", sourceId: String(workout.id) } } },
      include: { resolutions: { orderBy: { revision: "asc" } } },
    });
    expect(finalEvent.currentSource).toBe("bodycast-stepper-mechanical");
    expect(finalEvent.currentKcal).toBe(refreshedResult.estimatedActiveKcal);
    expect(finalEvent.resolutions.at(-1)?.provenance).toMatchObject({
      evidence: { massReference: { status: "model-estimated", sourceDate: predecessorDate } },
    });
    const finalLifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    expect(finalLifecycle.productionPublishedGeneration).toBe(finalLifecycle.invalidationGeneration);
    expect(finalLifecycle.productionStaleFromDate).toBeNull();
    expect(finalLifecycle.invalidationGeneration - initialGeneration).toBeLessThanOrEqual(4);

    await prisma.activeEnergyCanonicalEvent.deleteMany({ where: { id: finalEvent.id } });
    await prisma.workout.delete({ where: { id: workout.id } });
    await prisma.healthActivityInterval.deleteMany({ where: { sourceFingerprint: { startsWith: "active-energy-post-replay-" } } });
  }, 60_000);

  it("keeps the V4 source fingerprint stable through Active Energy candidate materialization", async () => {
    const health = await prisma.dailyHealthData.findUniqueOrThrow({ where: { profileId_date: { profileId: 1, date: finalDate } } });
    const workoutStart = new Date("2041-03-30T08:00:00.000Z");
    let workoutId: number | null = null;
    let sessionId: number | null = null;
    let setId: number | null = null;
    const originalHealth = { weightKg: health.weightKg, caloriesKcal: health.caloriesKcal, updatedAt: health.updatedAt };

    try {
      await prepareCurrentForecastV2(now);
      const workout = await prisma.workout.create({
        data: { profileId: 1,
          dailyHealthDataId: health.id,
          sourceIdentity: "raw-fingerprint-accounting-convergence",
          type: "Other Fixture",
          startAt: workoutStart,
          endAt: new Date(workoutStart.getTime() + 45 * 60_000),
          durationMinutes: 45,
          activeEnergyKcal: 240,
        },
      });
      workoutId = workout.id;
      const session = await prisma.strengthDiarySession.create({
        data: {
          profileId: 1,
          status: "COMPLETED",
          entryMode: "LIVE",
          webStartedAt: workoutStart,
          matchStatus: "UNMATCHED",
        },
      });
      sessionId = session.id;
      const exercise = await prisma.strengthSessionExercise.create({
        data: {
          profileId: 1,
          sessionId,
          snapshotExerciseName: "fingerprint regression press",
          sortOrder: 0,
          plannedSets: 1,
          resistanceType: "EXTERNAL_WEIGHT",
          origin: "EXTRA",
        },
      });
      const set = await prisma.strengthSet.create({
        data: { sessionExerciseId: exercise.id, setNumber: 1, reps: 8, weightKg: 20, completedAt: workoutStart },
      });
      setId = set.id;

      const before = await inventoryV4RecoveryRawSourcesV1(prisma);
      expect(session.currentSnapshotRevision).toBeNull();
      const convergence = await materializeActiveEnergyCandidatesV1(1);
      expect(convergence.strengthSessionIds).toContain(sessionId);
      const materialized = await prisma.strengthDiarySession.findUniqueOrThrow({ where: { id: sessionId } });
      expect(materialized.currentSnapshotRevision).not.toBeNull();
      expect(materialized.effectiveAccountingAt).toEqual(workoutStart);
      expect(materialized.accountingTimeZone).not.toBeNull();
      expect(await prisma.strengthSessionAccountingSnapshot.count({ where: { sessionId } })).toBeGreaterThan(0);
      expect(await prisma.strengthSessionAccountingOperation.count({ where: { sessionId } })).toBeGreaterThan(0);
      const canonical = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
        where: { profileId: 1, aliases: { some: { sourceType: "strength-session", sourceId: String(sessionId) } } },
      });
      expect(canonical.isStale).toBe(false);
      expect(canonical.currentResolutionFingerprint).not.toBeNull();
      expect(canonical.resolutionRevision).toBeGreaterThan(0);
      expect((await inventoryV4RecoveryRawSourcesV1(prisma)).sourceFingerprint).toBe(before.sourceFingerprint);

      const assertMutationDetected = async (label: string, mutate: () => Promise<unknown>, restore: () => Promise<unknown>) => {
        const fingerprint = (await inventoryV4RecoveryRawSourcesV1(prisma)).sourceFingerprint;
        await mutate();
        try {
          expect((await inventoryV4RecoveryRawSourcesV1(prisma)).sourceFingerprint, label).not.toBe(fingerprint);
        } finally {
          await restore();
        }
      };
      await assertMutationDetected("body weight", () => prisma.dailyHealthData.update({ where: { id: health.id }, data: { weightKg: (originalHealth.weightKg ?? 80) + 1, updatedAt: originalHealth.updatedAt } }), () => prisma.dailyHealthData.update({ where: { id: health.id }, data: { weightKg: originalHealth.weightKg, updatedAt: originalHealth.updatedAt } }));
      await assertMutationDetected("nutrition", () => prisma.dailyHealthData.update({ where: { id: health.id }, data: { caloriesKcal: (originalHealth.caloriesKcal ?? 2_450) + 1, updatedAt: originalHealth.updatedAt } }), () => prisma.dailyHealthData.update({ where: { id: health.id }, data: { caloriesKcal: originalHealth.caloriesKcal, updatedAt: originalHealth.updatedAt } }));
      await assertMutationDetected("workout energy", () => prisma.workout.update({ where: { id: workout.id }, data: { activeEnergyKcal: (workout.activeEnergyKcal ?? 240) + 1 } }), () => prisma.workout.update({ where: { id: workout.id }, data: { activeEnergyKcal: workout.activeEnergyKcal } }));
      await assertMutationDetected("workout timestamp", () => prisma.workout.update({ where: { id: workout.id }, data: { startAt: new Date(workout.startAt.getTime() + 60_000) } }), () => prisma.workout.update({ where: { id: workout.id }, data: { startAt: workout.startAt } }));
      await assertMutationDetected("workout source identity", () => prisma.workout.update({ where: { id: workout.id }, data: { sourceIdentity: `${workout.sourceIdentity}-changed` } }), () => prisma.workout.update({ where: { id: workout.id }, data: { sourceIdentity: workout.sourceIdentity } }));
      await assertMutationDetected("strength set weight", () => prisma.strengthSet.update({ where: { id: set.id }, data: { weightKg: 21 } }), () => prisma.strengthSet.update({ where: { id: set.id }, data: { weightKg: set.weightKg } }));
      await assertMutationDetected("session provenance", () => prisma.strengthDiarySession.update({ where: { id: session.id }, data: { accountingTimeZoneProvenance: "manual-correction" } }), () => prisma.strengthDiarySession.update({ where: { id: session.id }, data: { accountingTimeZoneProvenance: session.accountingTimeZoneProvenance } }));
    } finally {
      if (workoutId !== null) {
        await prisma.activeEnergyCanonicalEvent.deleteMany({ where: { profileId: 1, aliases: { some: { workoutId } } } });
        await prisma.workout.deleteMany({ where: { id: workoutId } });
      }
      if (sessionId !== null) {
        await prisma.activeEnergyCanonicalEvent.deleteMany({ where: { profileId: 1, aliases: { some: { sourceType: "strength-session", sourceId: String(sessionId) } } } });
        await prisma.experimentalStrengthEnergyShadow.deleteMany({ where: { sessionId } });
        await prisma.strengthDiarySession.deleteMany({ where: { id: sessionId } });
        await prisma.trainingSourceChange.deleteMany({ where: { profileId: 1, affectedSessionIds: { has: sessionId } } });
      }
      if (setId !== null) await prisma.strengthSet.deleteMany({ where: { id: setId } });
      await prisma.trainingRefreshJob.deleteMany({ where: { profileId: 1 } });
    }
  }, 120_000);

  it("materializes only explicitly affected Strength and Stepper candidates on PostgreSQL", async () => {
    const health = await prisma.dailyHealthData.findUniqueOrThrow({ where: { profileId_date: { profileId: 1, date: finalDate } } });
    const at = new Date("2041-03-30T08:00:00.000Z");
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const sessionIds: number[] = [];
    const workoutIds: number[] = [];
    const strengthWriter = vi.spyOn(
      await import("@/modules/training/experimental-strength-energy-shadow.service"),
      "recordExperimentalStrengthEnergyShadowBySessionId",
    );
    const stepperWriter = vi.spyOn(
      await import("@/modules/profile/experimental-stepper-active-energy-shadow.service"),
      "recordExperimentalStepperActiveEnergyShadow",
    );
    try {
      for (const label of ["target", "unrelated"]) {
        const session = await prisma.strengthDiarySession.create({
          data: {
            profileId: 1, status: "COMPLETED", entryMode: "LIVE",
            webStartedAt: at, webEndedAt: new Date(at.getTime() + 30 * 60_000), matchStatus: "UNMATCHED",
          },
        });
        sessionIds.push(session.id);
        const exercise = await prisma.strengthSessionExercise.create({
          data: {
            profileId: 1,
            sessionId: session.id, snapshotExerciseName: `scope ${label}`, sortOrder: 0,
            plannedSets: 1, resistanceType: "EXTERNAL_WEIGHT", origin: "EXTRA",
          },
        });
        await prisma.strengthSet.create({
          data: { sessionExerciseId: exercise.id, setNumber: 1, reps: 8, weightKg: 20, completedAt: at },
        });
        const workout = await prisma.workout.create({
          data: { profileId: 1,
            dailyHealthDataId: health.id, sourceIdentity: `active-energy-scope-${label}-${suffix}`,
            type: STAIR_CLIMBING_TYPE,
            startAt: new Date(at.getTime() + (label === "target" ? 0 : 60) * 60_000),
            endAt: new Date(at.getTime() + (label === "target" ? 20 : 80) * 60_000),
            durationMinutes: 20, activeEnergyKcal: 80,
          },
        });
        workoutIds.push(workout.id);
      }

      const targetSessionId = sessionIds[0]!;
      const unrelatedSessionId = sessionIds[1]!;
      const targetWorkoutId = workoutIds[0]!;
      const unrelatedWorkoutId = workoutIds[1]!;
      const result = await materializeActiveEnergyCandidatesV1(1, {
        candidateScope: { strengthSessionIds: [targetSessionId], workoutIds: [targetWorkoutId] },
      });

      expect(result.strengthSessionIds).toEqual([targetSessionId]);
      expect(result.stepperWorkoutIds).toEqual([targetWorkoutId]);
      expect(strengthWriter.mock.calls.map(([input]) => input.sessionId)).toEqual([targetSessionId]);
      expect(stepperWriter.mock.calls.map(([input]) => input.workoutId)).toEqual([targetWorkoutId]);
      expect(await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: targetSessionId }, select: { currentSnapshotRevision: true },
      })).not.toMatchObject({ currentSnapshotRevision: null });
      expect(await prisma.strengthDiarySession.findUniqueOrThrow({
        where: { id: unrelatedSessionId }, select: { currentSnapshotRevision: true },
      })).toMatchObject({ currentSnapshotRevision: null });
      expect(await prisma.experimentalStepperActiveEnergyShadow.findUnique({ where: { workoutId: targetWorkoutId } })).not.toBeNull();
      expect(await prisma.experimentalStepperActiveEnergyShadow.findUnique({ where: { workoutId: unrelatedWorkoutId } })).toBeNull();
    } finally {
      strengthWriter.mockRestore();
      stepperWriter.mockRestore();
      if (workoutIds.length > 0) {
        await prisma.activeEnergyCanonicalEvent.deleteMany({
          where: { profileId: 1, aliases: { some: { sourceId: { in: workoutIds.map(String) } } } },
        });
        await prisma.experimentalStepperActiveEnergyShadow.deleteMany({ where: { workoutId: { in: workoutIds } } });
        await prisma.workout.deleteMany({ where: { id: { in: workoutIds } } });
      }
      if (sessionIds.length > 0) {
        await prisma.activeEnergyCanonicalEvent.deleteMany({
          where: { profileId: 1, aliases: { some: { sourceId: { in: sessionIds.map(String) } } } },
        });
        await prisma.experimentalStrengthEnergyShadow.deleteMany({ where: { sessionId: { in: sessionIds } } });
        await prisma.strengthDiarySession.deleteMany({ where: { id: { in: sessionIds } } });
      }
    }
  }, 120_000);

  it("does not refresh independent candidates when a replay leaves their V7 energy inputs unchanged", async () => {
    const health = await prisma.dailyHealthData.findUniqueOrThrow({ where: { profileId_date: { profileId: 1, date: finalDate } } });
    const at = new Date("2041-03-30T08:00:00.000Z");
    const session = await prisma.strengthDiarySession.create({
      data: {
        profileId: 1, status: "COMPLETED", entryMode: "LIVE",
        webStartedAt: at, webEndedAt: new Date(at.getTime() + 30 * 60_000), matchStatus: "UNMATCHED",
      },
    });
    const workout = await prisma.workout.create({
      data: { profileId: 1,
        dailyHealthDataId: health.id, sourceIdentity: `unchanged-replay-stepper-${Date.now()}`,
        type: STAIR_CLIMBING_TYPE, startAt: at, endAt: new Date(at.getTime() + 20 * 60_000),
        durationMinutes: 20, activeEnergyKcal: 80,
      },
    });
    const unmatchedStrengthWorkout = await prisma.workout.create({
      data: { profileId: 1,
        dailyHealthDataId: health.id, sourceIdentity: `unchanged-replay-strength-${Date.now()}`,
        type: TRADITIONAL_STRENGTH_TRAINING_TYPE,
        startAt: new Date("2041-03-30T10:00:00.000Z"), endAt: new Date("2041-03-30T10:30:00.000Z"),
        durationMinutes: 30, activeEnergyKcal: 100,
      },
    });
    const strengthWriter = vi.spyOn(
      await import("@/modules/training/experimental-strength-energy-shadow.service"),
      "recordExperimentalStrengthEnergyShadow",
    );
    const stepperWriter = vi.spyOn(
      await import("@/modules/profile/experimental-stepper-active-energy-shadow.service"),
      "recordExperimentalStepperActiveEnergyShadow",
    );
    const canonicalWriter = vi.spyOn(
      await import("@/model/activity/active-energy-canonical.repository"),
      "persistActiveEnergyCanonicalResolutionV1",
    );
    try {
      const first = await recalculateModelEpisode({ profileId: 1, episodeId, now }, prisma);
      expect(first.strengthHorizonChangedEpisodeId).toBe(episodeId);

      // Candidate fingerprints consume filtered weight when present, so a
      // changed fallback end weight alone must not invalidate them.
      const massState = await prisma.dailyModelState.findFirstOrThrow({
        where: { episodeId, filteredWeightKg: { not: null } },
        orderBy: { date: "asc" },
        select: { id: true, endWeightKg: true },
      });
      if (massState.endWeightKg === null) throw new Error("Expected a model end weight in the candidate fixture.");
      await prisma.dailyModelState.update({
        where: { id: massState.id },
        data: { endWeightKg: massState.endWeightKg + 2 },
      });

      const repeated = await recalculateModelEpisode({ profileId: 1, episodeId, now }, prisma);
      expect(repeated.activeEnergyModelChangedDays).toEqual([]);
      expect(repeated.strengthHorizonChangedEpisodeId).toBeNull();

      canonicalWriter.mockClear();
      await refreshCandidatesAfterProductionV1(1, episodeStart, {
        modelChangedDays: repeated.activeEnergyModelChangedDays,
      });

      expect(strengthWriter).not.toHaveBeenCalled();
      expect(stepperWriter).not.toHaveBeenCalled();
      expect(canonicalWriter).not.toHaveBeenCalled();
    } finally {
      strengthWriter.mockRestore();
      stepperWriter.mockRestore();
      canonicalWriter.mockRestore();
      await prisma.activeEnergyCanonicalEvent.deleteMany({ where: { profileId: 1, aliases: { some: { workoutId: { in: [workout.id, unmatchedStrengthWorkout.id] } } } } });
      await prisma.workout.deleteMany({ where: { id: { in: [workout.id, unmatchedStrengthWorkout.id] } } });
      await prisma.strengthDiarySession.deleteMany({ where: { id: session.id } });
    }
  }, 120_000);

  it("repairs a stale Stepper JSON payload on refresh when its input fingerprint is unchanged", async () => {
    const workoutDate = finalDate;
    const workoutStart = new Date("2041-03-30T08:00:00.000Z");
    const workoutEnd = new Date("2041-03-30T08:20:00.000Z");
    const episode = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    const lifecycle = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId: 1 } });
    await prisma.$transaction(async (tx) => {
      await tx.dailyHealthData.updateMany({
        where: { date: { gte: addCalendarDays(workoutDate, -7), lte: workoutDate } },
        data: { weightKg: null },
      });
      await tx.modelEpisode.update({ where: { id: episodeId }, data: { latestModeledDate: workoutDate } });
      await tx.dailyModelState.create({
        data: {
          episodeId, date: addCalendarDays(workoutDate, -1), status: "complete", modelVersion: episode.modelVersion,
          endWeightKg: 82, filteredWeightKg: 81, sourceQuality: {}, missingFields: [],
        },
      });
      await tx.physiologyV7Lifecycle.update({
        where: { profileId: 1 },
        data: { productionPublishedGeneration: lifecycle.invalidationGeneration, productionStaleFromDate: null },
      });
    });
    const health = await prisma.dailyHealthData.findUniqueOrThrow({ where: { profileId_date: { profileId: 1, date: workoutDate } } });
    const workout = await prisma.workout.create({
      data: { profileId: 1,
        dailyHealthDataId: health.id,
        sourceIdentity: "active-energy-stepper-stale-shadow-refresh",
        type: STAIR_CLIMBING_TYPE,
        startAt: workoutStart,
        endAt: workoutEnd,
        durationMinutes: 20,
        activeEnergyKcal: 90,
      },
    });
    await prisma.healthActivityInterval.createMany({
      data: [400, 350, 450, 400].map((value, index) => ({
        profileId: 1,
        date: workoutDate,
        metric: "steps",
        startAt: new Date(workoutStart.getTime() + index * 5 * 60_000),
        endAt: new Date(workoutStart.getTime() + (index + 1) * 5 * 60_000),
        value,
        sourceFingerprint: `active-energy-stale-shadow-refresh-${index}`,
      })),
    });

    const fingerprintSpy = vi.spyOn(stepperActiveEnergyEstimator, "experimentalStepperActiveEnergyV1Fingerprint");
    let producerResult: Record<string, unknown> | null = null;
    try {
      await recordExperimentalStepperActiveEnergyShadow({ workoutId: workout.id, profileId: 1 });
      producerResult = fingerprintSpy.mock.calls[0]?.[0] as Record<string, unknown> | undefined ?? null;
      expect(fingerprintSpy).toHaveBeenCalledTimes(1);
    } finally {
      fingerprintSpy.mockRestore();
    }
    const originalShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({
      where: { workoutId: workout.id },
    });
    const storedLowerBoundRows = await prisma.$queryRaw<Array<{ value: string | null }>>`
      SELECT "result"->>'lowerBoundKcal' AS value
      FROM "ExperimentalStepperActiveEnergyShadow"
      WHERE "workoutId" = ${workout.id}
    `;
    const originalResult = originalShadow.result as Record<string, unknown> & {
      availability: string;
      estimatedActiveKcal: number | null;
      inputFingerprint: string;
    };
    const predecessorState = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: addCalendarDays(workoutDate, -1) } },
      select: { id: true, filteredWeightKg: true, endWeightKg: true },
    });
    if (predecessorState.filteredWeightKg === null || predecessorState.endWeightKg === null) {
      throw new Error("Expected both filtered and fallback mass in the Stepper model-state fixture.");
    }
    await prisma.dailyModelState.update({
      where: { id: predecessorState.id },
      data: { endWeightKg: predecessorState.endWeightKg + 2 },
    });
    await recordExperimentalStepperActiveEnergyShadow({ workoutId: workout.id, profileId: 1 });
    const unchangedEffectiveMassShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({
      where: { workoutId: workout.id },
    });
    expect(unchangedEffectiveMassShadow.result).toEqual(originalShadow.result);
    expect(unchangedEffectiveMassShadow.sourceFingerprint).toBe(originalShadow.sourceFingerprint);

    const originalKcal = originalResult.estimatedActiveKcal;
    expect(originalResult.availability).toBe("available");
    if (originalKcal === null) throw new Error("Stepper fixture did not produce an available estimate.");
    expect(originalKcal).toBeGreaterThan(0);
    const estimatorResult = Object.fromEntries(Object.entries(originalResult)
      .filter(([key]) => key !== "massReference" && key !== "inputFingerprint"));
    const persistedSourceFingerprint = stepperActiveEnergyCandidateFingerprintV1(
      stepperActiveEnergyEstimator.experimentalStepperActiveEnergyV1Fingerprint(
        estimatorResult as Parameters<typeof stepperActiveEnergyEstimator.experimentalStepperActiveEnergyV1Fingerprint>[0],
      ),
      originalResult.inputFingerprint,
    );
    const producerEstimatorResult = producerResult ?? {};
    const fieldFingerprint = (value: Record<string, unknown>, key: string) => {
      if (!Object.hasOwn(value, key)) return "missing";
      if (value[key] === undefined) return "undefined";
      return stableSha256(value[key]);
    };
    const changedFields = [...new Set([...Object.keys(producerEstimatorResult), ...Object.keys(estimatorResult)])]
      .sort()
      .filter((key) => fieldFingerprint(producerEstimatorResult, key) !== fieldFingerprint(estimatorResult, key))
      .map((key) => ({
        key,
        producerType: !Object.hasOwn(producerEstimatorResult, key) ? "missing"
          : producerEstimatorResult[key] === undefined ? "undefined"
            : producerEstimatorResult[key] === null ? "null" : typeof producerEstimatorResult[key],
        persistedType: !Object.hasOwn(estimatorResult, key) ? "missing"
          : estimatorResult[key] === undefined ? "undefined"
            : estimatorResult[key] === null ? "null" : typeof estimatorResult[key],
        producerValueFingerprint: fieldFingerprint(producerEstimatorResult, key),
        persistedValueFingerprint: fieldFingerprint(estimatorResult, key),
        ...(key === "lowerBoundKcal" ? {
          producerValue: producerEstimatorResult[key],
          persistedValue: estimatorResult[key],
          postgresJsonText: storedLowerBoundRows[0]?.value ?? null,
        } : {}),
      }));
    const fingerprintDiagnostic = JSON.stringify({
      producerCaptured: producerResult !== null,
      producerKeys: Object.keys(producerEstimatorResult).sort(),
      persistedKeys: Object.keys(estimatorResult).sort(),
      changedFields,
      producerResultFingerprint: producerResult === null
        ? null
        : stepperActiveEnergyEstimator.experimentalStepperActiveEnergyV1Fingerprint(
          producerResult as Parameters<typeof stepperActiveEnergyEstimator.experimentalStepperActiveEnergyV1Fingerprint>[0],
        ),
      producerSourceFingerprint: producerResult === null ? null : stepperActiveEnergyCandidateFingerprintV1(
        stepperActiveEnergyEstimator.experimentalStepperActiveEnergyV1Fingerprint(
          producerResult as Parameters<typeof stepperActiveEnergyEstimator.experimentalStepperActiveEnergyV1Fingerprint>[0],
        ),
        originalResult.inputFingerprint,
      ),
      persistedSourceFingerprint,
      storedSourceFingerprint: originalShadow.sourceFingerprint,
    });
    expect(originalShadow.sourceFingerprint, fingerprintDiagnostic).toBe(persistedSourceFingerprint);
    expect(changedFields).toEqual([]);
    expect(Number(storedLowerBoundRows[0]?.value)).toBe(originalResult.lowerBoundKcal);

    await prisma.experimentalStepperActiveEnergyShadow.update({
      where: { workoutId: workout.id },
      data: { result: { ...originalResult, estimatedActiveKcal: originalKcal + 1_000 } },
    });
    const staleShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({
      where: { workoutId: workout.id },
    });
    expect(staleShadow.sourceFingerprint).toBe(originalShadow.sourceFingerprint);
    expect((staleShadow.result as typeof originalResult).inputFingerprint).toBe(originalResult.inputFingerprint);

    const refreshed = await materializeActiveEnergyCandidatesV1(1);
    expect(refreshed.stepperWorkoutIds).toContain(workout.id);
    const repairedShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({
      where: { workoutId: workout.id },
    });
    expect(repairedShadow.result).toEqual(originalShadow.result);
    expect(repairedShadow.sourceFingerprint).toBe(originalShadow.sourceFingerprint);

    const canonical = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
      where: { profileId: 1, aliases: { some: { sourceType: "workout", sourceId: String(workout.id) } } },
      include: { candidates: true, resolutions: { orderBy: { revision: "asc" } } },
    });
    expect(canonical.inputFingerprint).toBe(originalResult.inputFingerprint);
    expect(canonical.currentSource).toBe("bodycast-stepper-mechanical");
    expect(canonical.currentKcal).toBe(originalResult.estimatedActiveKcal);
    expect(canonical.currentProvenance).toMatchObject({
      source: "bodycast-stepper-mechanical",
      sourceIdentity: `stepper-shadow:${workout.id}`,
      sourceFingerprint: originalShadow.sourceFingerprint,
      evidence: {
        revision: expect.any(String),
        massReference: {
          status: (originalResult.massReference as { status: string }).status,
        },
      },
    });
    expect(canonical.candidates).toContainEqual(expect.objectContaining({
      source: "bodycast-stepper-mechanical",
      sourceIdentity: `stepper-shadow:${workout.id}`,
      sourceFingerprint: originalShadow.sourceFingerprint,
      valueKcal: originalResult.estimatedActiveKcal,
      availability: "available",
      provenance: expect.objectContaining({
        revision: expect.any(String),
        massReference: expect.objectContaining({
          status: (originalResult.massReference as { status: string }).status,
        }),
      }),
    }));
    expect(canonical.candidates).toContainEqual(expect.objectContaining({
      source: "device-kcal",
      sourceIdentity: `workout:${workout.id}:device`,
      valueKcal: 90,
      availability: "available",
      provenance: { source: "wearable-device", workoutId: workout.id },
    }));

    const repairedUpdatedAt = repairedShadow.updatedAt;
    const resolutionRevision = canonical.resolutionRevision;
    await recordExperimentalStepperActiveEnergyShadow({ workoutId: workout.id, profileId: 1 });
    const repeatedShadow = await prisma.experimentalStepperActiveEnergyShadow.findUniqueOrThrow({
      where: { workoutId: workout.id },
    });
    const repeatedCanonical = await prisma.activeEnergyCanonicalEvent.findFirstOrThrow({
      where: { profileId: 1, aliases: { some: { sourceType: "workout", sourceId: String(workout.id) } } },
    });
    expect(repeatedShadow.updatedAt).toEqual(repairedUpdatedAt);
    expect(repeatedShadow.result).toEqual(repairedShadow.result);
    expect(repeatedCanonical.resolutionRevision).toBe(resolutionRevision);
  }, 60_000);

  it("persists a compatible production suffix without touching its prefix and falls back to full replay when incompatible", async () => {
    const dirtyDate = "2041-03-27";
    const predecessorDate = addCalendarDays(dirtyDate, -1);
    await recalculateModelEpisode({ profileId: 1, episodeId, now });

    const readStates = () => prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
    });
    const prefixProjection = (rows: Awaited<ReturnType<typeof readStates>>) => rows
      .filter((row) => row.date < dirtyDate)
      .map((row) => ({
        id: row.id,
        date: row.date,
        status: row.status,
        sourceQuality: row.sourceQuality,
        filteredWeightKg: row.filteredWeightKg,
        weightFilterVarianceKg2: row.weightFilterVarianceKg2,
        fatMassKg: row.fatMassKg,
        leanTissueKg: row.leanTissueKg,
        glycogenKg: row.glycogenKg,
        dynamicRmrKcalPerDay: row.dynamicRmrKcalPerDay,
        updatedAt: row.updatedAt,
      }));
    const outputProjection = (rows: Awaited<ReturnType<typeof readStates>>) => rows
      .filter((row) => row.date >= dirtyDate)
      .map((row) => Object.fromEntries(Object.entries({
          id: row.id,
          date: row.date,
          status: row.status,
          modelVersion: row.modelVersion,
          sourceQuality: row.sourceQuality,
          startWeightKg: row.startWeightKg,
          endWeightKg: row.endWeightKg,
          filteredWeightKg: row.filteredWeightKg,
          weightFilterVarianceKg2: row.weightFilterVarianceKg2,
          fatMassKg: row.fatMassKg,
          leanTissueKg: row.leanTissueKg,
          glycogenKg: row.glycogenKg,
          extracellularFluidDeviationLiters: row.extracellularFluidDeviationLiters,
          adaptiveThermogenesisKcalPerDay: row.adaptiveThermogenesisKcalPerDay,
          dynamicRmrKcalPerDay: row.dynamicRmrKcalPerDay,
          tefKcalPerDay: row.tefKcalPerDay,
          activityKcalPerDay: row.activityKcalPerDay,
          energyIntakeKcal: row.energyIntakeKcal,
          energyExpenditureKcal: row.energyExpenditureKcal,
          energyBalanceKcal: row.energyBalanceKcal,
          deltaFatKg: row.deltaFatKg,
          deltaLeanTissueKg: row.deltaLeanTissueKg,
          deltaGlycogenKg: row.deltaGlycogenKg,
        }).map(([key, value]) => [key, typeof value === "number" ? Number(value.toFixed(9)) : value])));
    const invalidate = async (date: string) => prisma.$transaction(async (tx) => {
      await new PhysiologyV7PersistenceRepository(tx).invalidate(1, date);
    });

    const fullRows = await readStates();
    expect(fullRows.find((row) => row.date === predecessorDate)?.weightFilterVarianceKg2).not.toBeNull();
    const prefixBeforeSuffix = prefixProjection(fullRows);
    await invalidate(dirtyDate);
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const suffixRows = await readStates();
    expect(prefixProjection(suffixRows)).toEqual(prefixBeforeSuffix);

    const suffixOutput = outputProjection(suffixRows);
    await invalidate(episodeStart);
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const equivalentFullRows = await readStates();
    expect(outputProjection(equivalentFullRows)).toEqual(suffixOutput);

    const predecessorBeforeNullVariance = equivalentFullRows.find((row) => row.date === predecessorDate)!;
    await prisma.dailyModelState.update({
      where: { episodeId_date: { episodeId, date: predecessorDate } },
      data: { weightFilterVarianceKg2: null },
    });
    await invalidate(dirtyDate);
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const nullVarianceFallback = await readStates();
    expect(nullVarianceFallback.find((row) => row.date === predecessorDate)?.weightFilterVarianceKg2).not.toBeNull();
    expect(nullVarianceFallback.find((row) => row.date === predecessorDate)?.updatedAt.getTime())
      .toBeGreaterThan(predecessorBeforeNullVariance.updatedAt.getTime());

    const beforeCalibrationFallback = await readStates();
    await prisma.modelEpisode.update({
      where: { id: episodeId }, data: { calibrationDiagnostics: { calibrationInputFingerprint: "incompatible-calibration-fixture" } },
    });
    await invalidate(dirtyDate);
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const calibrationFallback = await readStates();
    expect(calibrationFallback.find((row) => row.date === predecessorDate)?.updatedAt.getTime())
      .toBeGreaterThan(beforeCalibrationFallback.find((row) => row.date === predecessorDate)!.updatedAt.getTime());

    const beforeModelVersionFallback = await readStates();
    await prisma.modelEpisode.update({ where: { id: episodeId }, data: { modelVersion: "bodycast-physiology-v6" } });
    await invalidate(dirtyDate);
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const modelVersionFallback = await readStates();
    expect(modelVersionFallback.find((row) => row.date === predecessorDate)?.modelVersion).toBe("bodycast-physiology-v6");
    expect(modelVersionFallback.find((row) => row.date === predecessorDate)?.updatedAt.getTime())
      .toBeGreaterThan(beforeModelVersionFallback.find((row) => row.date === predecessorDate)!.updatedAt.getTime());
  }, 120_000);

  it("solves a target read-only against PostgreSQL application state", async () => {
    await prepareCurrentForecastV2(now);
    const before = {
      profile: await prisma.profile.findUnique({ where: { id: 1 } }),
      episode: await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }),
      states: await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } }),
      recoveries: await prisma.modelRecoveryRun.findMany({ where: { episodeId }, orderBy: { id: "asc" } }),
      health: await prisma.dailyHealthData.findMany({ orderBy: { date: "asc" } }),
      work: await prisma.workInterval.findMany({ where: { date: workDate }, orderBy: { id: "asc" } }),
    };
    const result = await solveModelEpisodeTarget(targetRequest(80, "2041-04-29", now), prisma);
    const publicResult = serializeGoalPlanningResult(
      goalPlanningRequest(80, "2041-04-29"), result,
    );
    expect(result.status).toMatch(/solved|numerically-limited|not-bracketed/);
    expect(publicResult.status).toBe(result.status);
    expect(publicResult.forecast?.dates.at(-1)?.date).toBe("2041-04-29");
    expect(JSON.stringify(publicResult)).not.toMatch(/searchDiagnostics|evaluations|samples/);
    expect("searchDiagnostics" in result && result.searchDiagnostics.commonRandomNumbers).toBe(true);
    if ("terminal" in result && result.terminal) {
      expect(result.terminal.attainment.sampleCount).toBe(32);
      expect(result.terminal.attainment.monteCarloInterval.method).toBe("wilson-score");
    }
    const notBracketed = await solveModelEpisodeTarget(targetRequest(20, "2041-04-29", now), prisma);
    expect(notBracketed.status).toBe("not-bracketed");

    const minimumForecast = await forecastModelEpisode({ profileId: 1, episodeId, horizonDays: 30, seed: 1601,
      scenario: { ...fixedForecastScenario, schedule: { defaultDay: { ...fixedForecastScenario.schedule.defaultDay,
        nutrition: { caloriesKcal: 1_800, proteinG: 170 * 1_800 / 2_200,
          fatG: 70 * 1_800 / 2_200, carbsG: 230 * 1_800 / 2_200 } } } },
      config: { pathCount: 1 }, now }, prisma);
    if (!("dates" in minimumForecast)) throw new Error("expected resolved boundary forecast");
    const boundary = await solveModelEpisodeTarget(targetRequest(
      minimumForecast.dates.at(-1)!.physiologicalBodyWeightKg.median, "2041-04-29", now,
    ), prisma);
    expect(boundary.status).toBe("solved-at-boundary");
    expect("control" in boundary && boundary.control.constraintBoundary).toBe("min");
    expect(serializeGoalPlanningResult(goalPlanningRequest(
      minimumForecast.dates.at(-1)!.physiologicalBodyWeightKg.median, "2041-04-29",
    ), boundary)).toMatchObject({
      status: "solved-at-boundary",
      control: { constraintBoundary: "min" },
      terminal: { date: "2041-04-29" },
      warnings: ["caller-boundary"],
    });
    expect(await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } })).toEqual(before.episode);
    expect(await prisma.dailyModelState.findMany({ where: { episodeId }, orderBy: { date: "asc" } })).toEqual(before.states);
    expect(await prisma.modelRecoveryRun.findMany({ where: { episodeId }, orderBy: { id: "asc" } })).toEqual(before.recoveries);
    expect(await prisma.profile.findUnique({ where: { id: 1 } })).toEqual(before.profile);
    expect(await prisma.dailyHealthData.findMany({ orderBy: { date: "asc" } })).toEqual(before.health);
    expect(await prisma.workInterval.findMany({ where: { date: workDate }, orderBy: { id: "asc" } })).toEqual(before.work);
  });

  it("persists a reproducible weighted recovery ensemble and invalidates it after a source edit", async () => {
    const extendedDates = [
      "2041-03-31", "2041-04-01", "2041-04-02", "2041-04-03",
      "2041-04-04", "2041-04-05", "2041-04-06",
    ];
    const extendedNow = new Date("2041-04-07T10:00:00.000Z");
    try {
      await prisma.dailyHealthData.createMany({
        data: extendedDates.map((date, index) => ({
          profileId: 1, date, weightKg: 80 + index * 0.03, bodyFatPercent: null,
          caloriesKcal: 2_450, proteinG: 150, fatG: 75, carbsG: 240,
          steps: 8_000, averageWalkingSpeedKmh: 5, walkingDistanceKm: 5,
          strengthTrainingMinutes: 30, rawPayload: { source: "phase-14a-canonical" },
        })),
      });
      await prisma.workout.deleteMany({
        where: { dailyHealthData: { date: { gte: "2041-03-23", lte: "2041-03-29" } } },
      });
      await prisma.dailyHealthData.deleteMany({
        where: { date: { gte: "2041-03-23", lte: "2041-03-29" } },
      });
      await recalculateModelEpisode({ profileId: 1, episodeId, now: extendedNow });
      await prepareCurrentForecastV2(extendedNow);
      expect(await prisma.dailyModelState.findMany({
        where: { episodeId }, orderBy: { date: "asc" }, select: { date: true },
      })).toEqual([{ date: "2041-03-20" }, { date: "2041-03-21" }, { date: "2041-03-22" }]);

      const recovered = await recoverModelEpisode({ profileId: 1,
        episodeId, seed: 1234, config: { particleCount: 64 }, now: extendedNow,
      });
      expect(recovered).toMatchObject({
        status: "ok",
        deterministicModelVersion: "bodycast-physiology-v7",
        recovery: {
          seed: 1234,
          observationCount: 8,
          generatedParticleCount: 64,
          validParticleCount: 64,
          stale: false,
        },
      });
      const stored = await prisma.modelRecoveryRun.findFirstOrThrow({
        where: { episodeId, staleAt: null },
      });
      expect(Array.isArray(stored.ensemble)).toBe(true);
      expect(stored.algorithmVersion).toBe("bodycast-recovery-v3");
      expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(3);

      const beforeForecastEpisode = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
      const beforeForecastStates = await prisma.dailyModelState.findMany({
        where: { episodeId }, orderBy: { date: "asc" },
      });
      const originalRecoveryStatus = stored.status;
      await prisma.modelRecoveryRun.update({ where: { id: stored.id }, data: { status: "recovered" } });
      const recoveredSolve = await solveModelEpisodeTarget(targetRequest(80, "2041-05-06", extendedNow), prisma);
      expect("quality" in recoveredSolve && recoveredSolve.quality.initialStateQuality).toBe("recovered");
      expect(serializeGoalPlanningResult(
        goalPlanningRequest(80, "2041-05-06"), recoveredSolve,
      ).warnings).toContain("recovered-initial-state");
      await prisma.modelRecoveryRun.update({
        where: { id: stored.id }, data: { status: "degraded" },
      });
      const forecast = await forecastModelEpisode({ profileId: 1,
        episodeId, horizonDays: 30, seed: 321, scenario: fixedForecastScenario,
        config: { pathCount: 64 }, now: extendedNow,
      }, prisma);
      expect(forecast).toMatchObject({
        status: "degraded", initialStateQuality: "degraded",
        recoveryVersion: "bodycast-recovery-v3",
      });
      expect("diagnostics" in forecast && forecast.diagnostics.startingParticleCount).toBe(64);
      const degradedSolve = await solveModelEpisodeTarget(targetRequest(80, "2041-05-06", extendedNow), prisma);
      expect("quality" in degradedSolve && degradedSolve.quality.initialStateQuality).toBe("degraded");
      expect(serializeGoalPlanningResult(
        goalPlanningRequest(80, "2041-05-06"), degradedSolve,
      ).warnings).toContain("degraded-initial-state");
      await prisma.modelRecoveryRun.update({
        where: { id: stored.id }, data: { status: "degenerate" },
      });
      expect(await forecastModelEpisode({ profileId: 1,
        episodeId, horizonDays: 7, seed: 321, scenario: fixedForecastScenario,
        config: { pathCount: 16 }, now: extendedNow,
      }, prisma)).toMatchObject({
        status: "initial-state-unreliable", initialStateQuality: "degenerate",
      });
      const degenerateSolve = await solveModelEpisodeTarget(
        targetRequest(80, "2041-05-06", extendedNow), prisma,
      );
      expect(degenerateSolve).toMatchObject({
        status: "initial-state-unreliable", initialStateQuality: "degenerate",
      });
      expect(serializeGoalPlanningResult(
        goalPlanningRequest(80, "2041-05-06"), degenerateSolve,
      )).toMatchObject({
        status: "initial-state-unreliable",
        terminal: null,
        forecast: null,
        warnings: ["initial-state-unreliable"],
      });
      await prisma.modelRecoveryRun.update({
        where: { id: stored.id }, data: { status: originalRecoveryStatus },
      });
      expect(await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } }))
        .toEqual(beforeForecastEpisode);
      expect(await prisma.dailyModelState.findMany({
        where: { episodeId }, orderBy: { date: "asc" },
      })).toEqual(beforeForecastStates);
      expect((await prisma.modelRecoveryRun.findUniqueOrThrow({ where: { id: stored.id } })).ensemble)
        .toEqual(stored.ensemble);

      const repeated = await recoverModelEpisode({ profileId: 1,
        episodeId, seed: 1234, config: { particleCount: 64 }, now: extendedNow,
      });
      expect(repeated.status === "ok" && repeated.recovery.id).toBe(stored.id);
      expect(await prisma.modelRecoveryRun.count({ where: { episodeId } })).toBe(1);

      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION "model_recovery_test_failure"() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'forced recovery persistence failure'; END;
        $$ LANGUAGE plpgsql
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER "model_recovery_test_failure"
        BEFORE INSERT ON "ModelRecoveryRun"
        FOR EACH ROW EXECUTE FUNCTION "model_recovery_test_failure"()
      `);
      await expect(recoverModelEpisode({ profileId: 1,
        episodeId, seed: 999, config: { particleCount: 64 }, now: extendedNow,
      })).rejects.toThrow();
      expect(await prisma.modelRecoveryRun.findUniqueOrThrow({ where: { id: stored.id } }))
        .toMatchObject({ staleAt: null });
      await prisma.$executeRawUnsafe('DROP TRIGGER "model_recovery_test_failure" ON "ModelRecoveryRun"');
      await prisma.$executeRawUnsafe('DROP FUNCTION "model_recovery_test_failure"()');

      await prisma.workInterval.updateMany({
        where: { date: workDate }, data: { breakMinutes: 45 },
      });
      expect(await forecastModelEpisode({ profileId: 1,
        episodeId, horizonDays: 7, seed: 321, scenario: fixedForecastScenario,
        config: { pathCount: 16 }, now: extendedNow,
      }, prisma)).toMatchObject({
        status: "initial-state-unavailable", initialStateQuality: "awaiting",
      });
      const awaitingSolve = await solveModelEpisodeTarget(
        targetRequest(80, "2041-05-06", extendedNow), prisma,
      );
      expect(awaitingSolve).toMatchObject({
        status: "initial-state-unavailable", initialStateQuality: "awaiting",
      });
      expect(serializeGoalPlanningResult(
        goalPlanningRequest(80, "2041-05-06"), awaitingSolve,
      )).toMatchObject({
        status: "initial-state-unavailable",
        terminal: null,
        forecast: null,
        warnings: ["initial-state-unavailable"],
      });
      const afterBreakEdit = await getModelRecoveryStatus(1, episodeId, prisma, extendedNow);
      expect(afterBreakEdit.recovery).toMatchObject({ id: stored.id, stale: true });

      const refreshed = await recoverModelEpisode({ profileId: 1,
        episodeId, seed: 1234, config: { particleCount: 64 }, now: extendedNow,
      });
      expect(refreshed.status).toBe("ok");
      if (refreshed.status !== "ok") throw new Error("Expected refreshed recovery.");
      expect(refreshed.recovery.id).not.toBe(stored.id);
      expect(refreshed.recovery.stale).toBe(false);

      await prisma.dailyHealthData.update({
        where: { profileId_date: { profileId: 1, date: "2041-04-06" } }, data: { caloriesKcal: 2_700 },
      });
      const afterNutritionEdit = await getModelRecoveryStatus(1, episodeId, prisma, extendedNow);
      expect(afterNutritionEdit.recovery).toMatchObject({
        id: refreshed.recovery.id, stale: true,
      });
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS "model_recovery_test_failure" ON "ModelRecoveryRun"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS "model_recovery_test_failure"()');
      await prisma.workout.deleteMany({
        where: { dailyHealthData: { date: { in: extendedDates } } },
      });
      await prisma.dailyHealthData.deleteMany({ where: { date: { in: extendedDates } } });
    }
  });

  it("persists deterministic, idempotent history and overlap-aware walking", async () => {
    const first = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const firstRows = await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
      select: {
        date: true, status: true, sourceQuality: true, endWeightKg: true,
        energyExpenditureKcal: true, activityKcalPerDay: true,
        startWeightKg: true, dynamicRmrKcalPerDay: true, modelVersion: true,
      },
    });
    const second = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const secondRows = await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
      select: {
        date: true, status: true, sourceQuality: true, endWeightKg: true,
        energyExpenditureKcal: true, activityKcalPerDay: true,
        startWeightKg: true, dynamicRmrKcalPerDay: true, modelVersion: true,
      },
    });
    expect({ ...second,
      activeEnergyModelChangedDays: first.activeEnergyModelChangedDays,
      strengthHorizonChangedEpisodeId: first.strengthHorizonChangedEpisodeId,
    }).toEqual(first);
    expect(second.activeEnergyModelChangedDays).toEqual([]);
    expect(second.strengthHorizonChangedEpisodeId).toBeNull();
    expect(secondRows).toEqual(firstRows);
    expect(secondRows).toHaveLength(11);
    expect(new Set(secondRows.map(({ date }) => date)).size).toBe(11);
    expect(secondRows.every(({ status }) => status === "complete")).toBe(true);
    const workQuality = secondRows.find(({ date }) => date === workDate)!.sourceQuality as {
      workWalkingDistanceKm: number;
      outsideWorkWalkingDistanceKm: number;
    };
    expect(workQuality.workWalkingDistanceKm).toBeCloseTo(2.5, 12);
    expect(workQuality.outsideWorkWalkingDistanceKm).toBeCloseTo(2.6, 12);
    expect(await prisma.healthSyncSnapshot.count({ where: { date: workDate } })).toBe(2);
    expect(await prisma.workInterval.count({ where: { date: workDate } })).toBe(1);
    const workState = secondRows.find(({ date }) => date === workDate)!;
    const weight = workState.startWeightKg!;
    const restingPerHour = workState.dynamicRmrKcalPerDay! / 24;
    const workWalkingHours = 2.5 / 5;
    const outsideWalkingHours = 2.6 / 5;
    const expectedWorkWalking = 3.8 * weight * workWalkingHours
      - restingPerHour * workWalkingHours;
    const expectedResidual = 4.5 * weight * (7.5 - workWalkingHours)
      - restingPerHour * (7.5 - workWalkingHours);
    const expectedOutsideWalking = 3.8 * weight * outsideWalkingHours
      - restingPerHour * outsideWalkingHours;
    const expectedStrength = calculateStrengthActivity({ weightKg: weight,
      rmrKcalPerDay: workState.dynamicRmrKcalPerDay!, durationMinutes: 30 })!;
    expect(workState.activityKcalPerDay).toBeCloseTo(
      expectedWorkWalking + expectedResidual + expectedOutsideWalking + expectedStrength,
      10,
    );
    expect(workState.modelVersion).toBe("bodycast-physiology-v7");
  });

  it("rebuilds the later trajectory after an occupational category edit", async () => {
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const beforeWork = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: workDate } },
    });
    const beforeFinal = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: finalDate } },
    });
    await prisma.workInterval.updateMany({
      where: { date: workDate }, data: { category: "standingLight" },
    });
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const afterWork = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: workDate } },
    });
    const afterFinal = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: finalDate } },
    });
    expect(afterWork.activityKcalPerDay).toBeLessThan(beforeWork.activityKcalPerDay!);
    expect(afterFinal.endWeightKg).not.toBe(beforeFinal.endWeightKg);
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(11);
  });

  it("preserves an existing legacy episode version during recalculation", async () => {
    await prisma.modelEpisode.update({
      where: { id: episodeId }, data: { modelVersion: "bodycast-physiology-v1" },
    });
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect((await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } })).modelVersion)
      .toBe("bodycast-physiology-v1");
    const versions = await prisma.dailyModelState.findMany({
      where: { episodeId }, distinct: ["modelVersion"], select: { modelVersion: true },
    });
    expect(versions).toEqual([{ modelVersion: "bodycast-physiology-v1" }]);
  });

  it("recomputes all later states after a historical source edit", async () => {
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const before = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: finalDate } },
    });
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: episodeStart } }, data: { caloriesKcal: { increment: 500 } },
    });
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const after = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: finalDate } },
    });
    expect(after.endWeightKg).not.toBe(before.endWeightKg);
  });

  it("bridges missing nutrition, persists provenance, then replaces it with observed data", async () => {
    const missingDate = "2041-03-23";
    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: missingDate } },
      data: { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null },
    });
    const estimatedRun = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const estimatedGap = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: missingDate } },
    });
    const estimatedLater = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: finalDate } },
    });
    expect(estimatedRun).toMatchObject({
      completeDays: 11,
      incompleteDays: 0,
      imputedNutritionDays: 1,
      unbridgeableNutritionDays: 0,
    });
    expect(estimatedGap).toMatchObject({
      status: "complete",
      dataQuality: "estimated",
      nutritionSource: "imputed-local",
      nutritionImputationMethod: "local-joint-donor",
      nutritionGapLength: 1,
    });
    expect(estimatedGap.nutritionReferenceDayCount).toBeGreaterThanOrEqual(2);
    expect(estimatedLater).toMatchObject({ status: "complete", dataQuality: "estimated" });

    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: missingDate } },
      data: { caloriesKcal: 3_100, proteinG: 180, fatG: 105, carbsG: 340 },
    });
    const observedRun = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const observedGap = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: missingDate } },
    });
    const observedLater = await prisma.dailyModelState.findUniqueOrThrow({
      where: { episodeId_date: { episodeId, date: finalDate } },
    });
    expect(observedRun).toMatchObject({
      observedNutritionDays: 11,
      imputedNutritionDays: 0,
      unbridgeableNutritionDays: 0,
    });
    expect(observedGap).toMatchObject({
      dataQuality: "observed",
      nutritionSource: "observed",
      nutritionImputationMethod: null,
      nutritionReferenceDayCount: 0,
      nutritionGapLength: 0,
    });
    expect(observedLater.endWeightKg).not.toBe(estimatedLater.endWeightKg);
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(11);

    const repeated = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect({ ...repeated,
      activeEnergyModelChangedDays: observedRun.activeEnergyModelChangedDays,
      strengthHorizonChangedEpisodeId: observedRun.strengthHorizonChangedEpisodeId,
    }).toEqual(observedRun);
    expect(repeated.activeEnergyModelChangedDays).toEqual([]);
    expect(repeated.strengthHorizonChangedEpisodeId).toBeNull();
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(11);
  });

  it("persists a long unknown interval, exposes later observations, and heals on backfill", async () => {
    const gapDates = [
      "2041-03-23", "2041-03-24", "2041-03-25", "2041-03-26",
      "2041-03-27", "2041-03-28", "2041-03-29",
    ];
    const frozenBefore = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    await prisma.healthSyncSnapshot.deleteMany({ where: { date: { in: gapDates } } });
    await prisma.workInterval.deleteMany({ where: { date: { in: gapDates } } });
    await prisma.workout.deleteMany({
      where: { dailyHealthData: { date: { in: gapDates } } },
    });
    await prisma.dailyHealthData.deleteMany({ where: { date: { in: gapDates } } });

    const unresolved = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(unresolved).toMatchObject({
      episodeId,
      daysPersisted: 3,
      resolvedUntil: "2041-03-22",
      continuityStatus: "awaiting-recovery",
      recoveryRequired: true,
    });
    expect(await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" }, select: { date: true },
    })).toEqual([
      { date: "2041-03-20" }, { date: "2041-03-21" }, { date: "2041-03-22" },
    ]);
    const intervals = await prisma.modelUnknownInterval.findMany({ where: { episodeId } });
    expect(intervals).toHaveLength(1);
    expect(intervals[0]).toMatchObject({
      startDate: "2041-03-23",
      lastUnknownDate: "2041-03-29",
      endDate: "2041-03-29",
      anchorDate: "2041-03-22",
      firstPostGapObservationDate: "2041-03-30",
      postGapObservedDayCount: 1,
      recoveryRequired: true,
    });
    const frozenAfter = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(frozenAfter).toMatchObject({
      id: frozenBefore.id,
      active: true,
      baselineEnergyIntakeKcalPerDay: frozenBefore.baselineEnergyIntakeKcalPerDay,
      baselineCarbIntakeG: frozenBefore.baselineCarbIntakeG,
      baselineNutritionFallback: frozenBefore.baselineNutritionFallback,
      initialFatMassKg: frozenBefore.initialFatMassKg,
      initialLeanTissueKg: frozenBefore.initialLeanTissueKg,
      initialGlycogenKg: frozenBefore.initialGlycogenKg,
      personalOffsetKcalPerDay: frozenBefore.personalOffsetKcalPerDay,
      activityCalibration: frozenBefore.activityCalibration,
    });
    expect(await getModelStatus(1, episodeId)).toMatchObject({
      continuityStatus: "awaiting-recovery",
      lastResolvedDate: "2041-03-22",
      unknownIntervalCount: 1,
      unresolvedDayCount: 7,
      postGapObservedDayCount: 1,
    });
    const laterHistory = await getModelHistory({ profileId: 1,
      episodeId, from: finalDate, to: finalDate, limit: 90, offset: 0,
    });
    expect(laterHistory.days).toEqual([]);
    expect(laterHistory.unknownIntervals).toHaveLength(1);
    expect(laterHistory.observationsAwaitingRecovery.map(({ date }) => date)).toEqual([finalDate]);
    const repeatedUnresolved = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect({ ...repeatedUnresolved,
      activeEnergyModelChangedDays: unresolved.activeEnergyModelChangedDays,
      strengthHorizonChangedEpisodeId: unresolved.strengthHorizonChangedEpisodeId,
    }).toEqual(unresolved);
    expect(repeatedUnresolved.activeEnergyModelChangedDays).toEqual([]);
    expect(repeatedUnresolved.strengthHorizonChangedEpisodeId).toBeNull();
    expect(await prisma.modelUnknownInterval.count({ where: { episodeId } })).toBe(1);

    await Promise.all(gapDates.map((date) => prisma.dailyHealthData.create({
      data: { profileId: 1,
        date, weightKg: 80, bodyFatPercent: null, caloriesKcal: 2_450,
        proteinG: 150, fatG: 75, carbsG: 240, steps: 8_000,
        averageWalkingSpeedKmh: 5, walkingDistanceKm: 5,
        strengthTrainingMinutes: 30, rawPayload: { source: "phase-13.2-backfill" },
      },
    })));
    const healed = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(healed).toMatchObject({
      daysPersisted: 11,
      resolvedUntil: finalDate,
      continuityStatus: "resolved",
      recoveryRequired: false,
      unknownIntervals: [],
    });
    expect(await prisma.modelUnknownInterval.count({ where: { episodeId } })).toBe(0);
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(11);
  });

  it("persists an open trailing interval without including the unfinished local day", async () => {
    const gapDates = [
      "2041-03-24", "2041-03-25", "2041-03-26", "2041-03-27",
      "2041-03-28", "2041-03-29", "2041-03-30",
    ];
    await prisma.healthSyncSnapshot.deleteMany({ where: { date: { in: gapDates } } });
    await prisma.workInterval.deleteMany({ where: { date: { in: gapDates } } });
    await prisma.workout.deleteMany({
      where: { dailyHealthData: { date: { in: gapDates } } },
    });
    await prisma.dailyHealthData.deleteMany({ where: { date: { in: gapDates } } });

    const recalculated = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(recalculated).toMatchObject({
      episodeId,
      daysPersisted: 4,
      resolvedUntil: "2041-03-23",
      continuityStatus: "awaiting-recovery",
      recoveryRequired: true,
    });
    const interval = await prisma.modelUnknownInterval.findFirstOrThrow({ where: { episodeId } });
    expect(interval).toMatchObject({
      startDate: "2041-03-24",
      lastUnknownDate: finalDate,
      endDate: null,
      anchorDate: "2041-03-23",
      firstPostGapObservationDate: null,
      postGapObservedDayCount: 0,
    });
    expect(interval.lastUnknownDate).not.toBe("2041-03-31");
    expect(await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" }, select: { date: true },
    })).toEqual([
      { date: "2041-03-20" }, { date: "2041-03-21" },
      { date: "2041-03-22" }, { date: "2041-03-23" },
    ]);
  });

  it("synchronizes multiple gaps through partial backfill and complete healing", async () => {
    const firstGap = ["2041-03-23", "2041-03-24", "2041-03-25"];
    const secondGap = ["2041-03-27", "2041-03-28", "2041-03-29"];
    await prisma.dailyHealthData.updateMany({
      where: { date: { in: [...firstGap, ...secondGap] } },
      data: { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null },
    });

    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(await prisma.modelUnknownInterval.findMany({
      where: { episodeId }, orderBy: { startDate: "asc" },
      select: { startDate: true, lastUnknownDate: true, anchorDate: true },
    })).toEqual([
      { startDate: "2041-03-23", lastUnknownDate: "2041-03-25", anchorDate: "2041-03-22" },
      { startDate: "2041-03-27", lastUnknownDate: "2041-03-29", anchorDate: "2041-03-22" },
    ]);
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(3);

    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-24" } },
      data: { caloriesKcal: 2_450, proteinG: 150, fatG: 75, carbsG: 240 },
    });
    const partiallyHealed = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(partiallyHealed).toMatchObject({
      daysPersisted: 7,
      resolvedUntil: "2041-03-26",
      continuityStatus: "awaiting-recovery",
    });
    expect(await prisma.modelUnknownInterval.findMany({
      where: { episodeId }, select: { startDate: true, anchorDate: true },
    })).toEqual([{ startDate: "2041-03-27", anchorDate: "2041-03-26" }]);
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(7);

    await prisma.dailyHealthData.update({
      where: { profileId_date: { profileId: 1, date: "2041-03-28" } },
      data: { caloriesKcal: 2_450, proteinG: 150, fatG: 75, carbsG: 240 },
    });
    const healed = await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(healed).toMatchObject({
      daysPersisted: 11,
      resolvedUntil: finalDate,
      continuityStatus: "resolved",
      recoveryRequired: false,
    });
    expect(await prisma.modelUnknownInterval.count({ where: { episodeId } })).toBe(0);
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(11);
    expect(await prisma.dailyModelState.groupBy({
      by: ["date"], where: { episodeId }, having: { date: { _count: { gt: 1 } } },
    })).toEqual([]);
  });

  it("rolls back partial rows and episode metadata when persistence fails", async () => {
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    const beforeRows = await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
      select: { date: true, endWeightKg: true, updatedAt: true },
    });
    const beforeEpisode = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION "model_episode_test_failure"()
      RETURNS trigger AS $$
      BEGIN
        IF NEW."date" = '2041-03-27' THEN
          RAISE EXCEPTION 'intentional model episode integration failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER "model_episode_test_failure"
      BEFORE INSERT OR UPDATE ON "DailyModelState"
      FOR EACH ROW EXECUTE FUNCTION "model_episode_test_failure"()
    `);
    try {
      await expect(recalculateModelEpisode({ profileId: 1, episodeId, now })).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER "model_episode_test_failure" ON "DailyModelState"');
      await prisma.$executeRawUnsafe('DROP FUNCTION "model_episode_test_failure"()');
    }
    const afterRows = await prisma.dailyModelState.findMany({
      where: { episodeId }, orderBy: { date: "asc" },
      select: { date: true, endWeightKg: true, updatedAt: true },
    });
    const afterEpisode = await prisma.modelEpisode.findUniqueOrThrow({ where: { id: episodeId } });
    expect(afterRows).toEqual(beforeRows);
    expect(afterEpisode.updatedAt).toEqual(beforeEpisode.updatedAt);
    expect(afterEpisode.latestModeledDate).toBe(beforeEpisode.latestModeledDate);
  });

  it("cascades persisted daily state with its auditable episode relation", async () => {
    await recalculateModelEpisode({ profileId: 1, episodeId, now });
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBeGreaterThan(0);
    await prisma.unifiedExperimentalPhysiologyStateV2.deleteMany({ where: { modelEpisodeId: episodeId } });
    await prisma.experimentalSkeletalMuscleDeltaShadow.deleteMany({ where: { modelEpisodeId: episodeId } });
    await prisma.experimentalCessationDetrainingShadow.deleteMany({ where: { modelEpisodeId: episodeId } });
    await prisma.modelEpisode.delete({ where: { id: episodeId } });
    expect(await prisma.dailyModelState.count({ where: { episodeId } })).toBe(0);
  });
});
