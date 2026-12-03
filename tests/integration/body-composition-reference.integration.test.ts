import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BodyCompositionReferenceConflictError, BodyCompositionReferenceMeasurementRepository } from "@/modules/body-composition/reference-measurement.repository";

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
  measuredOn: "2026-12-01",
  source: "INBODY" as const,
  deviceModel: "InBody 770",
  protocolNotes: "integration fixture",
  weightKg: 80.125,
  bodyFatPercent: 21.5,
  weightUncertaintyKg: 0.2,
  bodyFatUncertaintyPercentagePoints: 2.8,
  uncertaintyBasis: "published-study" as const,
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

    await expect(repository.create(profileId!, payload)).resolves.toMatchObject({
      created: false,
      measurement: { id: created.measurement.id },
    });
    await expect(repository.create(profileId!, { ...payload, weightKg: 79.9 }))
      .rejects.toBeInstanceOf(BodyCompositionReferenceConflictError);

    const beforeEntry = await repository.list(profileId!, {
      measuredOnThrough: "2026-12-01",
      enteredBefore: created.measurement.enteredAt,
    });
    expect(beforeEntry).toEqual([]);
    await expect(repository.list(profileId!, {
      measuredOnThrough: "2026-12-01",
      enteredBefore: new Date(Date.parse(created.measurement.enteredAt) + 1).toISOString(),
    })).resolves.toHaveLength(1);
    await expect(repository.list(otherProfileId!)).resolves.toEqual([]);

    const dailyRows = await prisma.dailyHealthData.count({ where: { profileId: profileId! } });
    expect(dailyRows).toBe(0);
  }, 30_000);
});
