import { describe, expect, it, vi } from "vitest";
import { buildDiaryRange, calendarDays } from "@/modules/calorie-diary/calorie-diary.range";
import { inclusiveCalendarDayCount } from "@/modules/days/calendar-range";
import { AgentDiaryRangeQuerySchema, type DiaryEntryDto } from "@/modules/calorie-diary/calorie-diary.schema";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";

function entry(overrides: Partial<DiaryEntryDto> & { date: string; mealSlot: DiaryEntryDto["mealSlot"] }): DiaryEntryDto {
  return {
    id: 1, name: "Food", brand: null, barcode: "4820000000017", amount: 100, unit: "g",
    caloriesKcal: 100, proteinG: 5, fatG: 2, carbsG: 15, fibreG: 3, fibreUntracked: false,
    per100: { caloriesKcal: 100, proteinG: 5, fatG: 2, carbsG: 15, fibreG: 3 },
    quick: false, portionLabel: null, portionCount: null, aiAssisted: false,
    ...overrides,
  };
}

describe("agent diary range: days", () => {
  it("lists every calendar day of the range, both ends inclusive, across month and leap-year boundaries", () => {
    expect(calendarDays("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(calendarDays("2028-02-28", "2028-03-01")).toEqual(["2028-02-28", "2028-02-29", "2028-03-01"]);
    expect(inclusiveCalendarDayCount("2028-02-28", "2028-03-01")).toBe(3);
    expect(inclusiveCalendarDayCount("2026-12-10", "2026-12-10")).toBe(1);
  });
});

describe("agent diary range: days without entries", () => {
  it("reports a day with no entries as no data, with empty entries and null totals, never as zero", () => {
    const range = buildDiaryRange({ from: "2026-12-10", to: "2026-12-12", entries: [entry({ date: "2026-12-11", mealSlot: "lunch" })] });
    expect(range.days.map((day) => day.date)).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(range.days[0]).toEqual({ date: "2026-12-10", hasData: false, entries: [], totals: null, bySlot: {} });
    expect(range.days[2]).toMatchObject({ date: "2026-12-12", hasData: false, entries: [], totals: null });
  });

  it("leaves empty days out of the averages and counts them as days without data", () => {
    const range = buildDiaryRange({
      from: "2026-12-10", to: "2026-12-13",
      entries: [entry({ date: "2026-12-10", mealSlot: "breakfast", caloriesKcal: 300, proteinG: 10, fatG: 5, carbsG: 40 }),
        entry({ id: 2, date: "2026-12-12", mealSlot: "dinner", caloriesKcal: 500, proteinG: 20, fatG: 15, carbsG: 50 })],
    });
    expect(range.summary).toEqual({
      daysWithData: 2,
      daysWithoutData: 2,
      averagePerLoggedDay: { caloriesKcal: 400, proteinG: 15, fatG: 10, carbsG: 45, fibreG: 3 },
    });
  });

  it("gives null averages when nothing in the range was logged", () => {
    const range = buildDiaryRange({ from: "2026-12-10", to: "2026-12-11", entries: [] });
    expect(range.summary).toEqual({
      daysWithData: 0, daysWithoutData: 2,
      averagePerLoggedDay: { caloriesKcal: null, proteinG: null, fatG: null, carbsG: null, fibreG: null },
    });
  });
});

describe("agent diary range: entries and totals", () => {
  it("sums several entries on a day and reports each entry as its whole amount, in the diary field names", () => {
    const range = buildDiaryRange({
      from: "2026-12-11", to: "2026-12-11",
      entries: [
        entry({ id: 10, date: "2026-12-11", mealSlot: "breakfast", name: "Oats", brand: "Brand", amount: 50, caloriesKcal: 190, proteinG: 6.5, fatG: 3.5, carbsG: 34, quick: false, aiAssisted: false }),
        entry({ id: 11, date: "2026-12-11", mealSlot: "lunch", name: "Cafe bowl", amount: 100, unit: "g", caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70, quick: true, aiAssisted: true, barcode: null }),
      ],
    });
    const day = range.days[0];
    expect(day.hasData).toBe(true);
    expect(day.entries).toEqual([
      { id: 10, name: "Oats", brand: "Brand", mealSlot: "breakfast", amount: 50, unit: "g", caloriesKcal: 190, proteinG: 6.5, fatG: 3.5, carbsG: 34, fibreG: 3, quick: false, aiAssisted: false, portionLabel: null, portionCount: null },
      { id: 11, name: "Cafe bowl", brand: null, mealSlot: "lunch", amount: 100, unit: "g", caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70, fibreG: 3, quick: true, aiAssisted: true, portionLabel: null, portionCount: null },
    ]);
    expect(day.totals).toEqual({ caloriesKcal: 830, proteinG: 36.5, fatG: 25.5, carbsG: 104, fibreG: 6 });
  });

  it("reports totals per meal slot, and only for slots that have entries", () => {
    const range = buildDiaryRange({
      from: "2026-12-11", to: "2026-12-11",
      entries: [
        entry({ id: 1, date: "2026-12-11", mealSlot: "breakfast", caloriesKcal: 200, proteinG: 8, fatG: 4, carbsG: 30 }),
        entry({ id: 2, date: "2026-12-11", mealSlot: "breakfast", caloriesKcal: 100, proteinG: 2, fatG: 1, carbsG: 15 }),
        entry({ id: 3, date: "2026-12-11", mealSlot: "snack", caloriesKcal: 80, proteinG: 1, fatG: 2, carbsG: 12 }),
      ],
    });
    expect(range.days[0].bySlot).toEqual({
      breakfast: { caloriesKcal: 300, proteinG: 10, fatG: 5, carbsG: 45, fibreG: 6 },
      snack: { caloriesKcal: 80, proteinG: 1, fatG: 2, carbsG: 12, fibreG: 3 },
    });
    expect(range.days[0].bySlot).not.toHaveProperty("lunch");
    expect(range.days[0].bySlot).not.toHaveProperty("dinner");
  });

  it("keeps an unknown nutrient unknown: null in the totals and left out of its own average, never zero", () => {
    const range = buildDiaryRange({
      from: "2026-12-10", to: "2026-12-11",
      entries: [
        entry({ id: 1, date: "2026-12-10", mealSlot: "lunch", caloriesKcal: 400, fatG: null }),
        entry({ id: 2, date: "2026-12-11", mealSlot: "lunch", caloriesKcal: 600, fatG: 20 }),
      ],
    });
    expect(range.days[0].totals).toEqual({ caloriesKcal: 400, proteinG: 5, fatG: null, carbsG: 15, fibreG: 3 });
    expect(range.days[0].bySlot.lunch).toEqual({ caloriesKcal: 400, proteinG: 5, fatG: null, carbsG: 15, fibreG: 3 });
    // fat is averaged over the one day where it is known, not over both days.
    expect(range.summary.averagePerLoggedDay).toEqual({ caloriesKcal: 500, proteinG: 5, fatG: 20, carbsG: 15, fibreG: 3 });
  });

  it("keeps unknown fibre unknown and a stated zero zero: a total with an unknown entry is null, never the sum of the rest", () => {
    const range = buildDiaryRange({
      from: "2026-12-10", to: "2026-12-12",
      entries: [
        entry({ id: 1, date: "2026-12-10", mealSlot: "lunch", fibreG: 4 }),
        entry({ id: 2, date: "2026-12-10", mealSlot: "lunch", fibreG: null, fibreUntracked: true }),
        entry({ id: 3, date: "2026-12-11", mealSlot: "lunch", fibreG: 0 }),
        entry({ id: 4, date: "2026-12-12", mealSlot: "lunch", fibreG: 6 }),
      ],
    });
    expect(range.days[0].totals?.fibreG).toBeNull();
    expect(range.days[0].entries[1].fibreG).toBeNull();
    expect(range.days[1].totals?.fibreG).toBe(0);
    expect(range.days[1].entries[0].fibreG).toBe(0);
    // The average counts only the days where fibre is known: 0 and 6.
    expect(range.summary.averagePerLoggedDay.fibreG).toBe(3);
  });

  it("exposes only the diary fields an agent needs", () => {
    const range = buildDiaryRange({ from: "2026-12-10", to: "2026-12-10", entries: [entry({ date: "2026-12-10", mealSlot: "snack" })] });
    const [item] = range.days[0].entries;
    expect(Object.keys(item).sort()).toEqual(["aiAssisted", "amount", "brand", "caloriesKcal", "carbsG", "fatG", "fibreG", "id", "mealSlot", "name", "portionCount", "portionLabel", "proteinG", "quick", "unit"]);
    expect(JSON.stringify(range)).not.toMatch(/barcode|per100|userId|email|untracked/i);
  });
});

describe("agent diary range: Europe/Bratislava days", () => {
  it("assigns an entry logged at 23:30 local time to that day and one logged at 00:30 to the next day", () => {
    // Winter time in Bratislava is UTC+1: 22:30 UTC is 23:30 on the 12th, 23:30 UTC is 00:30 on the 13th.
    expect(todayInCalendarTimeZone(new Date("2026-12-12T22:30:00.000Z"))).toBe("2026-12-12");
    expect(todayInCalendarTimeZone(new Date("2026-12-12T23:30:00.000Z"))).toBe("2026-12-13");
    const range = buildDiaryRange({
      from: "2026-12-12", to: "2026-12-13",
      entries: [
        entry({ id: 1, date: "2026-12-12", mealSlot: "snack", name: "Late snack 23:30" }),
        entry({ id: 2, date: "2026-12-13", mealSlot: "breakfast", name: "Early breakfast 00:30" }),
      ],
    });
    expect(range.days[0].entries.map((item) => item.name)).toEqual(["Late snack 23:30"]);
    expect(range.days[1].entries.map((item) => item.name)).toEqual(["Early breakfast 00:30"]);
    expect(range.timezone).toBe("Europe/Bratislava");
  });
});

describe("agent diary range: query", () => {
  it("accepts a range of up to 366 days and both bounds on the same day", () => {
    expect(AgentDiaryRangeQuerySchema.safeParse({ from: "2026-12-10", to: "2026-12-10" }).success).toBe(true);
    expect(AgentDiaryRangeQuerySchema.safeParse({ from: "2026-01-01", to: "2027-01-01" }).success).toBe(true);
  });

  it("reports an impossible date as a bad date, not as a range that is too long", () => {
    const result = AgentDiaryRangeQuerySchema.safeParse({ from: "2026-02-30", to: "2026-03-01" });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues ?? [])).not.toContain("longer than");
  });

  it("refuses a reversed range, a range over 366 days, impossible dates, and unknown parameters", () => {
    expect(AgentDiaryRangeQuerySchema.safeParse({ from: "2026-12-11", to: "2026-12-10" }).success).toBe(false);
    expect(AgentDiaryRangeQuerySchema.safeParse({ from: "2026-01-01", to: "2027-01-02" }).success).toBe(false);
    expect(AgentDiaryRangeQuerySchema.safeParse({ from: "2026-02-30", to: "2026-03-01" }).success).toBe(false);
    expect(AgentDiaryRangeQuerySchema.safeParse({ from: "2026-12-10", to: "2026-12-11", userId: 1 }).success).toBe(false);
  });
});

describe("agent diary range: cross-user isolation", () => {
  it("reads only the key owner's entries, by the owner's profile, over the requested days", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repository = new CalorieDiaryRepository({ calorieDiaryEntry: { findMany } } as never);
    await repository.entriesBetween(17, "2026-12-10", "2026-12-11");
    expect(findMany).toHaveBeenCalledWith({
      where: { profileId: 17, date: { gte: "2026-12-10", lte: "2026-12-11" } },
      orderBy: [{ date: "asc" }, { id: "asc" }],
    });
  });

  it("maps stored rows to the diary entry shape with its quick and AI-written flags", async () => {
    const row = {
      id: 5, profileId: 17, date: "2026-12-10", name: "Yogurt", brand: null, barcode: null, amount: 150, unit: "g", basisAmount: 100,
      caloriesKcalPer100: 60, proteinGPer100: 4, fatGPer100: 2, carbsGPer100: 6, mealSlot: "snack", source: "ai-quick",
      portionLabel: null, portionCount: null, portionAmount: null,
    };
    const repository = new CalorieDiaryRepository({ calorieDiaryEntry: { findMany: vi.fn().mockResolvedValue([row]) } } as never);
    const [item] = await repository.entriesBetween(17, "2026-12-10", "2026-12-10");
    expect(item).toMatchObject({ id: 5, date: "2026-12-10", quick: true, aiAssisted: true, caloriesKcal: 90 });
  });
});
