import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { onErrorEvent } from "@/lib/logger";
import { auditTrainingRefreshLiveness } from "@/modules/training/training-refresh-stall";
import { processNextTrainingRefreshJob } from "@/modules/training/training-refresh-worker";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
let profileId: number;

describe("awaiting model data refresh PostgreSQL integration", () => {
  beforeAll(async () => {
    await prisma.$connect();
    const identity = await prisma.$queryRaw<Array<{ current_database: string }>>`SELECT current_database()`;
    const expected = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
    if (identity[0]?.current_database !== expected) throw new Error("Prisma is not connected to the guarded test database.");
    const profile = await prisma.profile.create({ data: {} });
    profileId = profile.id;
    await prisma.trainingRefreshJob.create({
      data: {
        profileId,
        requestedGeneration: 1,
        manualRecalculationGeneration: 1,
        dueAt: new Date(Date.now() - 60_000),
        nextAttemptAt: new Date(Date.now() - 60_000),
        attemptCount: 0,
        lastProgressStage: "queued",
        lastProgressAt: new Date(Date.now() - 60_000),
      },
    });
  });

  afterAll(async () => {
    if (profileId) await prisma.profile.deleteMany({ where: { id: profileId } });
    await prisma.$disconnect();
  });

  it("parks a data-insufficient profile for its next slot without another claim in this slot", async () => {
    // Every error event becomes a letter to the owner; a person without data yet is not a fault.
    const letters: string[] = [];
    onErrorEvent((event) => letters.push(event));
    await expect(processNextTrainingRefreshJob()).resolves.toBe(true);
    expect(letters).toEqual([]);
    const parked = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } });
    expect(parked).toMatchObject({
      leaseToken: null,
      leaseUntil: null,
      attemptCount: 0,
      lastProgressStage: "awaiting-model-data",
      lastErrorType: "EpisodeInitializationError",
    });
    expect(parked.dueAt!.getTime()).toBeGreaterThan(Date.now());
    expect(parked.nextAttemptAt.getTime()).toBe(parked.dueAt!.getTime());
    await expect(processNextTrainingRefreshJob()).resolves.toBe(false);
    const afterPoll = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } });
    expect(afterPoll.attemptCount).toBe(0);
    expect(afterPoll.lastProgressStage).toBe("awaiting-model-data");
  }, 90_000);

  it("does not revoke, reset, or make a parked job claimable during liveness audit", async () => {
    await prisma.trainingRefreshJob.update({
      where: { profileId },
      data: { lastProgressAt: new Date(Date.now() - 60 * 60_000) },
    });
    const before = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } });
    await auditTrainingRefreshLiveness();
    const after = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } });
    expect(after).toMatchObject({
      dueAt: before.dueAt,
      nextAttemptAt: before.nextAttemptAt,
      leaseToken: null,
      leaseUntil: null,
      attemptCount: 0,
      lastProgressStage: "awaiting-model-data",
      lastProgressAt: before.lastProgressAt,
    });
    await expect(processNextTrainingRefreshJob()).resolves.toBe(false);
    expect(await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId } })).toMatchObject({ attemptCount: 0 });
  }, 90_000);
});
