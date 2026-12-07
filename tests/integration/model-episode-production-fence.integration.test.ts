import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initializeNewModelEpisode, getModelStatus, recalculateModelEpisode } from "@/modules/model-episodes/model-episode.service";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { ModelEpisodeRepository } from "@/modules/model-episodes/model-episode.repository";
import { runWithHealthSyncRefreshWorkerLease } from "@/modules/health/health-sync-worker-context";

vi.mock("@/modules/auth/access", async () => (await import("../helpers/mock-verified-profile-auth")).mockProfileAuth);

const prisma = new PrismaClient();
const episodeStart = "2051-04-03";
const finalDate = "2051-04-13";
const now = new Date("2051-04-14T10:00:00.000Z");
const profileId = 993173;
const leaseToken = "00000000-0000-4000-8000-000000000171";
let episodeId = 0;
let fixtureProfileCreated = false;

async function seedFixture(): Promise<void> {
  if (await prisma.profile.findUnique({ where: { id: profileId }, select: { id: true } })) {
    throw new Error(`Synthetic profile ${profileId} is already in use`);
  }
  await prisma.profile.create({
    data: {
      id: profileId,
      sex: "male",
      dateOfBirth: new Date("1990-05-10T00:00:00.000Z"),
      heightCm: 180,
    },
  });
  fixtureProfileCreated = true;
  const firstDate = addCalendarDays(finalDate, -99);
  for (let index = 0; index < 100; index += 1) {
    await prisma.dailyHealthData.create({
      data: {
        profileId,
        date: addCalendarDays(firstDate, index),
        weightKg: 80 + [0, 0.05, -0.04, 0.02][index % 4],
        bodyFatPercent: 20 + [0, 0.2, -0.1][index % 3],
        caloriesKcal: 2_450 + [0, 50, -50][index % 3],
        proteinG: 150,
        fatG: 75,
        carbsG: 240 + [0, 10, -10][index % 3],
        steps: 8_000,
        averageWalkingSpeedKmh: 5,
        walkingDistanceKm: 5,
        strengthTrainingMinutes: 0,
        rawPayload: { source: "active-energy-fence-integration" },
      },
    });
  }
  const episode = await initializeNewModelEpisode({ profileId, startDate: episodeStart, now });
  episodeId = episode.id;
}

async function createWorkerLease(requestedGeneration: number): Promise<void> {
  await prisma.healthSyncRefreshJob.upsert({
    where: { profileId },
    create: {
      profileId,
      requestedGeneration,
      completedGeneration: requestedGeneration - 1,
      leaseToken,
      leaseUntil: new Date(Date.now() + 300_000),
    },
    update: {
      requestedGeneration,
      completedGeneration: requestedGeneration - 1,
      leaseToken,
      leaseUntil: new Date(Date.now() + 300_000),
    },
  });
}

async function removeFixture(): Promise<void> {
  if (!fixtureProfileCreated) return;
  await prisma.healthSyncRefreshJob.deleteMany({ where: { profileId } });
  await prisma.unifiedPublicationBlock.deleteMany({ where: { profileId } });
  await prisma.unifiedExperimentalPhysiologyStateV2.deleteMany({ where: { profileId } });
  await prisma.activeEnergyCanonicalEvent.deleteMany({ where: { profileId } });
  await prisma.activeEnergyCandidate.deleteMany({ where: { profileId } });
  await prisma.activeEnergyEventAlias.deleteMany({ where: { profileId } });
  await prisma.activeEnergyResolutionRevision.deleteMany({ where: { profileId } });
  await prisma.physiologyV7DailyResult.deleteMany({ where: { profileId } });
  await prisma.physiologyV7ShadowDiagnostic.deleteMany({ where: { profileId } });
  await prisma.fatWeightShadowV1Result.deleteMany({ where: { profileId } });
  await prisma.experimentalFatWeightUncertaintyShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalGlycogenRepletionShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalGlycogenAssociatedWaterShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalGlycogenStateShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalSkeletalMuscleDeltaShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalLocalHypertrophyResponseShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalCessationDetrainingShadow.deleteMany({ where: { profileId } });
  await prisma.experimentalFfmRetentionShadow.deleteMany({ where: { profileId } });
  await prisma.unifiedExperimentalPhysiologyState.deleteMany({ where: { profileId } });
  await prisma.modelEpisode.deleteMany({ where: { profileId } });
  await prisma.dailyHealthData.deleteMany({ where: { profileId } });
  await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId } });
  await prisma.profile.deleteMany({ where: { id: profileId } });
  fixtureProfileCreated = false;
}

describe.sequential("owned production source fence with PostgreSQL", () => {
  beforeAll(async () => seedFixture());

  afterAll(async () => {
    await removeFixture();
    await prisma.$disconnect();
  });

  it("publishes when a concurrent writer changes only derived Unified lifecycle fields", async () => {
    await createWorkerLease(90001);
    const persist = ModelEpisodeRepository.prototype.persistCalculation;
    let derivedPublicationInvalidated = false;
    let generationBeforeDerivedPublication: number | null = null;
    const spy = vi.spyOn(ModelEpisodeRepository.prototype, "persistCalculation").mockImplementation(async function (this: ModelEpisodeRepository, ...args) {
      await persist.apply(this, args);
      if (derivedPublicationInvalidated) return;
      derivedPublicationInvalidated = true;
      await prisma.$transaction(async (tx) => {
        generationBeforeDerivedPublication = (await tx.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId } })).invalidationGeneration;
        await new PhysiologyV7PersistenceRepository(tx).invalidateUnifiedPublication(profileId);
      });
    });
    try {
      await runWithHealthSyncRefreshWorkerLease(
        { profileId, requestedGeneration: 90001, leaseToken },
        () => recalculateModelEpisode({ profileId, episodeId, now }),
      );
    } finally {
      spy.mockRestore();
    }
    const after = await prisma.physiologyV7Lifecycle.findUniqueOrThrow({ where: { profileId } });
    expect(derivedPublicationInvalidated).toBe(true);
    expect(after.invalidationGeneration).toBe(generationBeforeDerivedPublication);
    expect(after.productionPublishedGeneration).toBe(generationBeforeDerivedPublication);
    expect(await getModelStatus(profileId, episodeId)).toMatchObject({ productionCurrent: true });
  }, 60_000);

  it("rejects owned production candidates after a real source generation change", async () => {
    await createWorkerLease(90002);
    const persist = ModelEpisodeRepository.prototype.persistCalculation;
    const spy = vi.spyOn(ModelEpisodeRepository.prototype, "persistCalculation").mockImplementation(async function (this: ModelEpisodeRepository, ...args) {
      await persist.apply(this, args);
      await prisma.$transaction(async (tx) => {
        await tx.dailyHealthData.update({
          where: { profileId_date: { profileId, date: finalDate } },
          data: { caloriesKcal: 2_401 },
        });
        await new PhysiologyV7PersistenceRepository(tx).invalidate(profileId, finalDate);
      });
    });
    try {
      await expect(runWithHealthSyncRefreshWorkerLease(
        { profileId, requestedGeneration: 90002, leaseToken },
        () => recalculateModelEpisode({ profileId, episodeId, now }),
      )).rejects.toThrow("v7 durable sources changed during rebuild");
      expect(await getModelStatus(profileId, episodeId)).toMatchObject({ productionCurrent: false });
      expect(await prisma.dailyHealthData.findUnique({
        where: { profileId_date: { profileId, date: finalDate } },
        select: { caloriesKcal: true },
      })).toEqual({ caloriesKcal: 2_401 });
    } finally {
      spy.mockRestore();
    }
  }, 60_000);
});
