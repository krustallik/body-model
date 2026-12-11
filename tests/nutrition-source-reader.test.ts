import { describe, expect, it, vi } from "vitest";

const prismaFake = vi.hoisted(() => ({
  profile: { findUnique: vi.fn() },
  calorieDiaryEntry: { findMany: vi.fn() },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaFake }));

import { selectNutritionForDaysV1 } from "@/modules/nutrition-source/nutrition-source-reader-v1";
import { applyNutritionSourceToDays } from "@/modules/nutrition-source/nutrition-source.service";

const day = (date: string, caloriesKcal: number | null, proteinG: number | null = null) =>
  ({ date, caloriesKcal, proteinG, fatG: null, carbsG: null, steps: 1000 });
const entry = (date: string, amount: number, kcal: number | null, protein: number | null) =>
  ({ date, amount, caloriesKcalPer100: kcal, proteinGPer100: protein, fatGPer100: 0, carbsGPer100: 0 });

function client(priority: string, rows: ReturnType<typeof entry>[]) {
  return {
    profile: { findUnique: vi.fn().mockResolvedValue({ calorieSourcePriority: priority }) },
    calorieDiaryEntry: { findMany: vi.fn().mockResolvedValue(rows) },
  };
}

describe("nutrition source reader", () => {
  const days = [day("2026-12-08", 2200, 120), day("2026-12-09", 0), day("2026-12-10", null), day("2026-12-11", 2000, 100)];
  const diary = [
    entry("2026-12-08", 200, 90, 10), // 180 kcal / 20 g
    entry("2026-12-09", 300, 100, 5), // 300 kcal / 15 g
    entry("2026-12-10", 100, 50, 2),  // 50 kcal / 2 g
  ];

  it("diary priority: diary wins only where both have calories; a lone positive source always wins", async () => {
    const result = await selectNutritionForDaysV1({ client: client("diary", diary), profileId: 1, fromDate: "2026-12-08", toDate: "2026-12-11", days });
    expect(result.map((item) => [item.date, item.nutritionSource, item.caloriesKcal])).toEqual([
      ["2026-12-08", "diary", 180],
      ["2026-12-09", "diary", 300],
      ["2026-12-10", "diary", 50],
      ["2026-12-11", "phone", 2000],
    ]);
  });

  it("phone priority keeps the phone where it has calories and falls back to the diary elsewhere", async () => {
    const result = await selectNutritionForDaysV1({ client: client("phone", diary), profileId: 1, fromDate: "2026-12-08", toDate: "2026-12-11", days });
    expect(result.map((item) => [item.nutritionSource, item.caloriesKcal])).toEqual([
      ["phone", 2200], ["diary", 300], ["diary", 50], ["phone", 2000],
    ]);
    // Macros come from the chosen source as a whole; raw phone data is not mutated.
    expect(result[0]).toMatchObject({ proteinG: 120, steps: 1000 });
    expect(days[0]).toMatchObject({ caloriesKcal: 2200 });
  });

  it("keeps a diary day with an unknown item unknown instead of treating it as zero", async () => {
    const rows = [entry("2026-12-09", 100, 100, 5), entry("2026-12-09", 100, 80, null)];
    const [, selected] = await selectNutritionForDaysV1({ client: client("phone", rows), profileId: 1, fromDate: "2026-12-08", toDate: "2026-12-11", days });
    expect(selected).toMatchObject({ nutritionSource: "diary", caloriesKcal: 180, proteinG: null });
  });

  it("adds a diary-only day with positive calories when asked to, in date order, and never invents one otherwise", async () => {
    const rows = [entry("2026-12-07", 100, 120, 4), entry("2026-12-12", 100, 0, 0)];
    const blank = (date: string) => ({ date, caloriesKcal: null, proteinG: null, fatG: null, carbsG: null, steps: null });
    const withBlank = await selectNutritionForDaysV1({ client: client("phone", rows), profileId: 1, fromDate: "2026-12-07", toDate: "2026-12-12", days, makeMissingDay: blank });
    expect(withBlank.map((item) => item.date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(withBlank[0]).toMatchObject({ nutritionSource: "diary", caloriesKcal: 120, proteinG: 4 });
    const without = await selectNutritionForDaysV1({ client: client("phone", rows), profileId: 1, fromDate: "2026-12-07", toDate: "2026-12-12", days });
    expect(without.map((item) => item.date)).toEqual(days.map((item) => item.date));
  });

  it("is a no-op for phone-only profiles and for unknown priorities", async () => {
    const result = await selectNutritionForDaysV1({ client: client("???", []), profileId: 1, fromDate: "2026-12-08", toDate: "2026-12-11", days });
    expect(result.map((item) => item.nutritionSource)).toEqual(["phone", "phone", "phone", "phone"]);
    expect(result.map((item) => item.caloriesKcal)).toEqual([2200, 0, null, 2000]);
  });

  it("scopes the diary read to the profile and the day range", async () => {
    const fake = client("phone", []);
    await selectNutritionForDaysV1({ client: fake, profileId: 7, fromDate: "2026-12-08", toDate: "2026-12-11", days });
    expect(fake.calorieDiaryEntry.findMany.mock.calls[0][0].where).toEqual({ profileId: 7, date: { gte: "2026-12-08", lte: "2026-12-11" } });
  });

  it("presentation service reads the whole date span once and labels each day", async () => {
    prismaFake.profile.findUnique.mockResolvedValue({ calorieSourcePriority: "diary" });
    prismaFake.calorieDiaryEntry.findMany.mockResolvedValue(diary);
    const shown = await applyNutritionSourceToDays(3, [days[3]!, days[0]!, days[1]!]);
    expect(prismaFake.calorieDiaryEntry.findMany.mock.calls[0][0].where).toEqual({ profileId: 3, date: { gte: "2026-12-08", lte: "2026-12-11" } });
    expect(shown.map((item) => [item.date, item.nutritionSource, item.caloriesKcal])).toEqual([
      ["2026-12-11", "phone", 2000], ["2026-12-08", "diary", 180], ["2026-12-09", "diary", 300],
    ]);
    expect(shown[0]).not.toHaveProperty("nutritionSourceRevision");
    expect(await applyNutritionSourceToDays(3, [])).toEqual([]);
  });
});
