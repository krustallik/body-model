import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
process.env.DATABASE_URL = databaseUrl;
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const { enqueueHealthStrengthRefreshForTraining } = await import("@/modules/training/training.service");

let profileId: number | null = null;

beforeAll(async () => {
  const profile = await prisma.profile.create({ data: {} });
  profileId = profile.id;
});

afterAll(async () => {
  if (profileId !== null) {
    await prisma.trainingSourceChange.deleteMany({ where: { profileId } });
    await prisma.trainingRefreshJob.deleteMany({ where: { profileId } });
    await prisma.profile.delete({ where: { id: profileId } });
  }
  await prisma.$disconnect();
});

describe("Health-to-Training retry handoff with PostgreSQL", () => {
  it("serializes concurrent retries without bumping the queue, while a new Health generation is queued", async () => {
    const healthGeneration = 41;
    const handoff = {
      profileId: profileId!,
      dates: [],
      sessionIds: [9_001],
      eventInstants: ["2046-03-08T10:00:00.000Z"],
      sourceRefreshGeneration: healthGeneration,
    };

    await Promise.all([
      enqueueHealthStrengthRefreshForTraining(handoff),
      enqueueHealthStrengthRefreshForTraining(handoff),
      enqueueHealthStrengthRefreshForTraining(handoff),
    ]);

    const afterRetries = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: profileId! } });
    const retryEvidence = await prisma.trainingSourceChange.findMany({
      where: { profileId: profileId!, operationKind: "health-strength-input-refresh" },
    });
    expect(afterRetries.requestedGeneration).toBe(1);
    expect(retryEvidence).toHaveLength(1);
    expect(retryEvidence[0]?.newSourceIdentity).toEqual({ healthSyncRefreshGeneration: healthGeneration });

    await enqueueHealthStrengthRefreshForTraining({
      ...handoff,
      sourceRefreshGeneration: healthGeneration + 1,
    });
    const afterNewHealthGeneration = await prisma.trainingRefreshJob.findUniqueOrThrow({ where: { profileId: profileId! } });
    expect(afterNewHealthGeneration.requestedGeneration).toBe(2);
    expect(await prisma.trainingSourceChange.count({ where: { profileId: profileId! } })).toBe(2);
  });
});
