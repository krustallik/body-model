import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const prisma = new PrismaClient({ datasourceUrl: requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL) });
const diary = new CalorieDiaryRepository(prisma);
let profileId = 0;

const base = { profileId: 0, unit: "g", basisAmount: 100, caloriesKcalPer100: 110, proteinGPer100: 24, fatGPer100: 0.5, carbsGPer100: 1.5, mealSlot: "breakfast" };
const egg = { ...base, name: "Egg Albumin", brand: "GymBeam", barcode: null };

describe("recent foods and the last amount", () => {
  beforeAll(async () => {
    await prisma.$connect();
    profileId = (await prisma.profile.create({ data: { sex: "male", dateOfBirth: new Date("1990-05-01") }, select: { id: true } })).id;
  });

  afterAll(async () => {
    // Diary writes mark the model lifecycle stale; it holds a foreign key to the profile, so it goes before the profile.
    await prisma.calorieDiaryEntry.deleteMany({ where: { profileId } });
    await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId } });
    await prisma.profile.deleteMany({ where: { id: profileId } });
    await prisma.$disconnect();
  });

  it("uses the latest amount including entries an AI agent wrote", async () => {
    await prisma.calorieDiaryEntry.create({ data: { ...egg, profileId, date: "2043-07-01", amount: 30, source: "manual" } });
    const afterTyping = (await diary.recent(profileId)).find((p) => p.name === "Egg Albumin");
    expect(afterTyping?.lastEntry).toMatchObject({ amount: 30, unit: "g" });

    // An agent writes the same food with its own amount, the next day and later in the day.
    await prisma.calorieDiaryEntry.create({ data: { ...egg, profileId, date: "2043-07-02", amount: 100, source: "ai-quick" } });
    const afterAgent = (await diary.recent(profileId)).find((p) => p.name === "Egg Albumin");
    expect(afterAgent?.lastEntry).toMatchObject({ amount: 100, unit: "g" });

    // A food logged only by an agent appears with its AI mark.
    await prisma.calorieDiaryEntry.create({ data: { ...egg, profileId, name: "Agent only", brand: null, date: "2043-07-02", amount: 50, source: "ai-quick" } });
    expect((await diary.recent(profileId)).find((p) => p.name === "Agent only")).toMatchObject({ aiAdded: true, verified: false });

    // The person types 30 g again on the next day: that is the amount they see.
    await prisma.calorieDiaryEntry.create({ data: { ...egg, profileId, date: "2043-07-03", amount: 30, source: "manual" } });
    const again = (await diary.recent(profileId)).find((p) => p.name === "Egg Albumin");
    expect(again?.lastEntry).toMatchObject({ amount: 30, unit: "g" });
  });
});
