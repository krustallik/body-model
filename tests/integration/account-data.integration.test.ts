import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const prisma = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
const PREFIX = "account-data-it";
const DAY = "2043-03-05";
type Person = { userId: string; email: string; profileId: number };
const people = {} as Record<"leaving" | "staying", Person>;
let service: typeof import("@/modules/account/account.service");

/** A person with rows in tables that point at each other, so a wrong order of deletion fails here. */
async function person(name: keyof typeof people): Promise<void> {
  const userId = `${PREFIX}-${name}`;
  const email = `${userId}@example.test`;
  await prisma.user.create({ data: { id: userId, name, email, emailVerified: true, consents: { create: { version: "registration-consent-v2" } } } });
  const { id: profileId } = await prisma.profile.create({ data: { userId, trainerMode: true }, select: { id: true } });
  people[name] = { userId, email, profileId };
  await prisma.session.create({ data: { id: `${userId}-session`, token: `${userId}-token`, userId, expiresAt: new Date("2043-04-01") } });
  await prisma.verification.create({ data: { id: `${userId}-code`, identifier: `forget-password-otp-${email}`, value: "x", expiresAt: new Date("2043-04-01") } });
  const day = await prisma.dailyHealthData.create({ data: { profileId, date: DAY, weightKg: 71, rawPayload: { from: name } } });
  await prisma.heartRateSample.createMany({ data: [60, 61, 62].map((bpm, index) => ({ profileId, dailyHealthDataId: day.id, date: DAY, timestamp: new Date(`${DAY}T10:0${index}:00Z`), bpm })) });
  const workout = await prisma.workout.create({ data: {
    profileId, dailyHealthDataId: day.id, sourceIdentity: `ext:${name}`, type: "Strength", startAt: new Date(`${DAY}T16:00:00Z`), endAt: new Date(`${DAY}T17:00:00Z`),
  } });
  await prisma.workout.create({ data: {
    profileId, dailyHealthDataId: day.id, sourceIdentity: `ext:${name}-old`, type: "Strength", supersededByWorkoutId: workout.id, startAt: new Date(`${DAY}T16:00:00Z`), endAt: new Date(`${DAY}T17:00:00Z`),
  } });
  await prisma.strengthDiarySession.create({ data: {
    profileId, status: "COMPLETED", entryMode: "LIVE", matchStatus: "MATCHED", matchedWorkoutId: workout.id, webStartedAt: new Date(`${DAY}T16:00:00Z`), webEndedAt: new Date(`${DAY}T17:00:00Z`),
    exercises: { create: { snapshotExerciseName: "Squat", sortOrder: 0, plannedSets: 3, resistanceType: "EXTERNAL_WEIGHT", sets: { create: [{ setNumber: 1, reps: 5, weightKg: 80 }] } } },
  } });
  await prisma.calorieDiaryEntry.create({ data: { profileId, date: DAY, name: "Soup", amount: 300, unit: "g", basisAmount: 100, caloriesKcalPer100: 50, mealSlot: "lunch" } });
  await prisma.food_catalog_products.create({ data: {
    id: `${userId}-product`, name: `${name} bread`, unit: "g", source_id: "user", source_record_id: userId, source_version: "1", source_updated_at: new Date(DAY), search_text: `${name} bread`, profile_id: profileId,
  } });
}

const downloaded = async (owner: Person) => {
  let file = "";
  for await (const part of service.exportAccount(owner, new Date("2043-03-06T00:00:00Z"))) file += part;
  return JSON.parse(file) as { account: { email: string; consents: unknown[] }; data: Record<string, Array<Record<string, unknown>>> };
};

/** Every row in the database that still names the person, by table. */
async function rowsOf({ userId, profileId }: Person): Promise<Record<string, number>> {
  const columns = await prisma.$queryRaw<Array<{ table: string; column: string }>>`
    SELECT c.table_name AS "table", c.column_name AS "column" FROM information_schema.columns c
    JOIN information_schema.tables t USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      AND c.column_name IN ('profileId', 'profile_id', 'userId', 'trainerProfileId', 'traineeProfileId')
  `;
  const left: Record<string, number> = {};
  for (const { table, column } of columns) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "${column}"::text = $1`, column === "userId" ? userId : String(profileId));
    if (row!.n > 0) left[table] = (left[table] ?? 0) + row!.n;
  }
  return left;
}

describe("a person's own data with PostgreSQL", () => {
  beforeAll(async () => {
    service = await import("@/modules/account/account.service");
    await person("leaving");
    await person("staying");
    await prisma.trainerLink.create({ data: { trainerProfileId: people.staying.profileId, traineeProfileId: people.leaving.profileId, consentVersion: "trainer-consent-v1" } });
  });

  afterAll(async () => {
    const { deleteAccountData } = await import("@/modules/account/account-data.repository");
    for (const owner of Object.values(people)) {
      if (await prisma.user.findUnique({ where: { id: owner.userId } })) await deleteAccountData(owner);
    }
    await prisma.food_catalog_products.deleteMany({ where: { id: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("downloads everything of this person and nothing of another", async () => {
    const file = await downloaded(people.leaving);
    expect(file.account).toMatchObject({ email: people.leaving.email, consents: [{ version: "registration-consent-v2" }] });
    expect(file.data.days).toMatchObject([{ date: DAY, weightKg: 71 }]);
    expect(file.data.heartRate!.map(({ bpm }) => bpm)).toEqual([60, 61, 62]);
    expect(file.data.workouts).toHaveLength(2);
    expect(file.data.trainingSets).toMatchObject([{ reps: 5 }]);
    expect(file.data.calorieDiary).toMatchObject([{ name: "Soup" }]);
    expect(file.data.foodProducts).toMatchObject([{ name: "leaving bread" }]);
    expect(JSON.stringify(file)).not.toContain("staying");
  });

  it("deletes the person completely and leaves the others as they were", async () => {
    const before = await rowsOf(people.staying);
    await service.deleteAccount(people.leaving);

    expect(await rowsOf(people.leaving)).toEqual({});
    expect(await prisma.user.findUnique({ where: { id: people.leaving.userId } })).toBeNull();
    const { TrainerLink, ...others } = before;
    expect(TrainerLink).toBe(1);
    expect(await rowsOf(people.staying)).toEqual(others);
    expect(await prisma.strengthSet.count({ where: { sessionExercise: { profileId: people.staying.profileId } } })).toBe(1);
    expect(await prisma.verification.findMany({ where: { id: { startsWith: PREFIX } }, select: { id: true } })).toEqual([{ id: `${people.staying.userId}-code` }]);
    expect(await prisma.food_catalog_products.findUnique({ where: { id: `${people.leaving.userId}-product` }, select: { name: true, profile_id: true } })).toEqual({ name: "leaving bread", profile_id: null });
  });
});
