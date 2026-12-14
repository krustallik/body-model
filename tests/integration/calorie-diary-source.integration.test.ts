import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { selectNutritionForDaysV1 } from "@/modules/nutrition-source/nutrition-source-reader-v1";
import { requireLoopbackTestDatabaseUrl } from "../helpers/require-loopback-test-database";

const databaseUrl = requireLoopbackTestDatabaseUrl(process.env.DATABASE_URL);
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const PROFILE_ID = 1;
const DAYS = ["2043-05-10", "2043-05-11", "2043-05-12"];

type Lifecycle = { staleFromDate: string | null; invalidationGeneration: number } | null;

async function lifecycle(): Promise<Lifecycle> {
  return prisma.physiologyV7Lifecycle.findUnique({
    where: { profileId: PROFILE_ID },
    select: { staleFromDate: true, invalidationGeneration: true },
  });
}

async function addEntry(date: string, kcalPer100: number | null, amount = 100) {
  return prisma.calorieDiaryEntry.create({
    data: {
      profileId: PROFILE_ID, date, name: "Fixture", amount, unit: "g", basisAmount: 100,
      caloriesKcalPer100: kcalPer100, proteinGPer100: 10, fatGPer100: null, carbsGPer100: 20, source: "manual",
    },
  });
}

describe("calorie diary source selection and v7 invalidation with PostgreSQL", () => {
  let priorPriority = "phone";

  beforeAll(async () => {
    await prisma.$connect();
    const profile = await prisma.profile.findUniqueOrThrow({ where: { id: PROFILE_ID }, select: { calorieSourcePriority: true } });
    priorPriority = profile.calorieSourcePriority;
  });

  beforeEach(async () => {
    await prisma.calorieDiaryEntry.deleteMany({ where: { profileId: PROFILE_ID, date: { in: DAYS } } });
    await prisma.profile.update({ where: { id: PROFILE_ID }, data: { calorieSourcePriority: "phone" } });
    await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: PROFILE_ID } });
  });

  afterAll(async () => {
    await prisma.calorieDiaryEntry.deleteMany({ where: { profileId: PROFILE_ID, date: { in: DAYS } } });
    await prisma.profile.update({ where: { id: PROFILE_ID }, data: { calorieSourcePriority: priorPriority } });
    await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: PROFILE_ID } });
    await prisma.$disconnect();
  });

  it("marks the model stale from the entry date on insert, update and delete", async () => {
    const entry = await addEntry(DAYS[1], 200);
    const afterInsert = await lifecycle();
    expect(afterInsert?.staleFromDate).toBe(DAYS[1]);

    await prisma.calorieDiaryEntry.update({ where: { id: entry.id }, data: { amount: 250 } });
    const afterAmount = await lifecycle();
    expect(afterAmount?.invalidationGeneration).toBeGreaterThan(afterInsert!.invalidationGeneration);

    await prisma.calorieDiaryEntry.update({ where: { id: entry.id }, data: { date: DAYS[0] } });
    expect((await lifecycle())?.staleFromDate).toBe(DAYS[0]);

    const before = (await lifecycle())!.invalidationGeneration;
    await prisma.calorieDiaryEntry.delete({ where: { id: entry.id } });
    const afterDelete = await lifecycle();
    expect(afterDelete!.invalidationGeneration).toBeGreaterThan(before);
    expect(afterDelete?.staleFromDate).toBe(DAYS[0]);
  });

  it("does not invalidate for a name-only edit", async () => {
    const entry = await addEntry(DAYS[1], 200);
    const before = (await lifecycle())!.invalidationGeneration;
    await prisma.calorieDiaryEntry.update({ where: { id: entry.id }, data: { name: "Renamed" } });
    expect((await lifecycle())!.invalidationGeneration).toBe(before);
  });

  it("invalidates from the earliest diary date when the source priority changes, and only then", async () => {
    await addEntry(DAYS[2], 300);
    await addEntry(DAYS[1], 300);
    await prisma.physiologyV7Lifecycle.deleteMany({ where: { profileId: PROFILE_ID } });

    await prisma.profile.update({ where: { id: PROFILE_ID }, data: { calorieSourcePriority: "phone" } });
    expect(await lifecycle()).toBeNull();

    await prisma.profile.update({ where: { id: PROFILE_ID }, data: { calorieSourcePriority: "diary" } });
    expect((await lifecycle())?.staleFromDate).toBe(DAYS[1]);
  });

  it("does not invalidate a priority change when the profile has no diary entries", async () => {
    await prisma.profile.update({ where: { id: PROFILE_ID }, data: { calorieSourcePriority: "diary" } });
    expect(await lifecycle()).toBeNull();
  });

  it("applies the per-day source table against real rows for both priorities", async () => {
    await addEntry(DAYS[0], 100, 1800); // 1800 kcal diary
    await addEntry(DAYS[1], null, 100); // unknown calories, known macros
    const phoneDays = [
      { date: DAYS[0], caloriesKcal: 2200, proteinG: 150, fatG: 70, carbsG: 250 },
      { date: DAYS[1], caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0 },
      { date: DAYS[2], caloriesKcal: 2000, proteinG: 120, fatG: 60, carbsG: 200 },
    ];
    const read = async (priority: "phone" | "diary") => {
      await prisma.profile.update({ where: { id: PROFILE_ID }, data: { calorieSourcePriority: priority } });
      return selectNutritionForDaysV1({ client: prisma, profileId: PROFILE_ID, fromDate: DAYS[0], toDate: DAYS[2], days: phoneDays });
    };

    const phoneFirst = await read("phone");
    expect(phoneFirst.map((day) => [day.date, day.caloriesKcal, day.nutritionSource])).toEqual([
      [DAYS[0], 2200, "phone"],
      [DAYS[1], 0, "phone"],
      [DAYS[2], 2000, "phone"],
    ]);

    const diaryFirst = await read("diary");
    expect(diaryFirst[0]).toMatchObject({ date: DAYS[0], caloriesKcal: 1800, nutritionSource: "diary", fatG: null });
    expect(diaryFirst[1]).toMatchObject({ date: DAYS[1], caloriesKcal: 0, nutritionSource: "phone" });
    expect(diaryFirst[2]).toMatchObject({ date: DAYS[2], caloriesKcal: 2000, nutritionSource: "phone" });
  });

  it("counts a piece or a serving as its count times the per-unit value, as the diary page does", async () => {
    const piece = { profileId: PROFILE_ID, date: DAYS[2], name: "Fixture piece", unit: "pc", basisAmount: 1, source: "manual", caloriesKcalPer100: 80, proteinGPer100: 5, fatGPer100: 2, carbsGPer100: 10 };
    await prisma.calorieDiaryEntry.create({ data: { ...piece, amount: 3 } });
    await prisma.calorieDiaryEntry.create({ data: { ...piece, name: "Fixture serving", unit: "sv", amount: 1, caloriesKcalPer100: 160 } });
    const result = await selectNutritionForDaysV1({
      client: prisma, profileId: PROFILE_ID, fromDate: DAYS[2], toDate: DAYS[2],
      days: [{ date: DAYS[2], caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }],
    });
    // 3 pieces x 80 kcal + 1 serving x 160 kcal; before the basis was read this came out at 4 kcal.
    expect(result[0]).toMatchObject({ caloriesKcal: 400, proteinG: 20, fatG: 8, carbsG: 40, nutritionSource: "diary" });
  });

  it("uses a lone positive diary day even when the phone priority is selected, and ignores other profiles' rows by scope", async () => {
    await addEntry(DAYS[2], 150, 200); // 300 kcal diary, phone has 0
    const result = await selectNutritionForDaysV1({
      client: prisma, profileId: PROFILE_ID, fromDate: DAYS[2], toDate: DAYS[2],
      days: [{ date: DAYS[2], caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }],
    });
    expect(result[0]).toMatchObject({ caloriesKcal: 300, nutritionSource: "diary" });

    const otherProfile = await selectNutritionForDaysV1({
      client: prisma, profileId: PROFILE_ID + 987_654, fromDate: DAYS[2], toDate: DAYS[2],
      days: [{ date: DAYS[2], caloriesKcal: 0, proteinG: 0, fatG: 0, carbsG: 0 }],
    });
    expect(otherProfile[0]).toMatchObject({ caloriesKcal: 0, nutritionSource: "phone" });
  });
});
