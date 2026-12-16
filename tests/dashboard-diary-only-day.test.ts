import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/auth/access", async () => (await import("./helpers/mock-verified-profile-auth")).mockProfileAuth);
vi.mock("@/modules/profile/profile.repository", async () => (await import("./helpers/mock-profile-preferences")).mockProfileRepositoryModule);

const nutrition = vi.hoisted(() => ({
  applyNutritionSourceToDays: vi.fn(),
}));

vi.mock("@/modules/nutrition-source/nutrition-source.service", () => nutrition);

const dailyMetricRepository = vi.hoisted(() => ({
  listWithTrainingFacts: vi.fn(),
  latestUpdatedAt: vi.fn(),
  latestRestingHeartRate: vi.fn(),
}));

const sleepRepository = vi.hoisted(() => ({
  latestCompleted: vi.fn(),
}));

vi.mock("@/modules/days/day.repository", () => ({
  dailyMetricRepository,
  DailyMetricRepository: class {
    listWithTrainingFacts = dailyMetricRepository.listWithTrainingFacts;
    latestUpdatedAt = dailyMetricRepository.latestUpdatedAt;
    latestRestingHeartRate = dailyMetricRepository.latestRestingHeartRate;
  },
}));
vi.mock("@/modules/health/sleep.repository", () => ({
  sleepRepository,
  SleepRepository: class {
    latestCompleted = sleepRepository.latestCompleted;
  },
}));

import { GET } from "@/app/api/v1/dashboard/route";

const url = "http://localhost/api/v1/dashboard?date=2026-08-22";
const emptyTrainingDay = (date: string) => ({ date, eventCount: 0, durationMinutes: 0, hiddenEventCount: 0, events: [] });

/**
 * Stands in for the real selection: every day keeps its phone values, and a
 * diary-only date in the window gets the diary calories through makeMissingDay.
 */
function selectWithDiary(diaryCaloriesByDate: Record<string, number>) {
  return async (_profileId: number, days: Array<{ date: string }>, options?: {
    window: { from: string; to: string };
    makeMissingDay: (date: string) => { date: string };
  }) => {
    const known = new Set(days.map(({ date }) => date));
    const diaryOnly = options === undefined ? [] : Object.keys(diaryCaloriesByDate)
      .filter((date) => date >= options.window.from && date <= options.window.to && !known.has(date))
      .map((date) => ({ ...options.makeMissingDay(date), caloriesKcal: diaryCaloriesByDate[date], nutritionSource: "diary" }));
    const phone = days.map((day) => ({ ...day, nutritionSource: "phone" }));
    return [...phone, ...diaryOnly].sort((left, right) => left.date.localeCompare(right.date));
  };
}

describe("GET /api/v1/dashboard with calorie-diary days", () => {
  beforeEach(() => {
    Object.values(dailyMetricRepository).forEach((mock) => mock.mockReset());
    Object.values(sleepRepository).forEach((mock) => mock.mockReset());
    nutrition.applyNutritionSourceToDays.mockReset();
    dailyMetricRepository.latestUpdatedAt.mockResolvedValue(null);
    dailyMetricRepository.latestRestingHeartRate.mockResolvedValue({ latestBpm: null, timestamp: null });
    dailyMetricRepository.listWithTrainingFacts.mockResolvedValue({ days: [], trainingDays: [] });
    sleepRepository.latestCompleted.mockResolvedValue(null);
  });

  it("shows today's diary calories when there is no Health row for today", async () => {
    nutrition.applyNutritionSourceToDays.mockImplementation(selectWithDiary({ "2026-08-22": 2705 }));

    const body = await (await GET(new Request(url))).json();

    expect(body.today).toMatchObject({
      date: "2026-08-22",
      caloriesKcal: 2705,
      nutritionSource: "diary",
      hasHealthRecord: false,
      weightKg: null,
    });
    expect(body.recentDays).toEqual([expect.objectContaining({ date: "2026-08-22", caloriesKcal: 2705 })]);
    expect(body.hasToday).toBe(false);
  });

  it("asks the nutrition step for the whole seven-day window, not only Health dates", async () => {
    nutrition.applyNutritionSourceToDays.mockImplementation(selectWithDiary({}));

    await GET(new Request(url));

    expect(nutrition.applyNutritionSourceToDays).toHaveBeenCalledWith(
      expect.anything(),
      [],
      expect.objectContaining({ window: { from: "2026-08-16", to: "2026-08-22" } }),
    );
  });

  it("keeps a day without any calories out of the response", async () => {
    nutrition.applyNutritionSourceToDays.mockImplementation(selectWithDiary({}));

    const body = await (await GET(new Request(url))).json();

    expect(body.today).toBeNull();
    expect(body.recentDays).toEqual([]);
  });
});
