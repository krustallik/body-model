import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";

const repo = vi.hoisted(() => ({ getActive: vi.fn(), loadSources: vi.fn() }));
const builder = vi.hoisted(() => ({ buildSimulationDays: vi.fn(), eligibleHistoricalDonors: vi.fn() }));
const projection = vi.hoisted(() => ({ projectReliableForecastBehaviorDay: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/model-episode-composition", () => ({ createModelEpisodeRepository: () => repo }));
vi.mock("@/modules/model-episodes/simulation-input-builder", () => builder);
vi.mock("@/modules/model-forecast/model-forecast.service", () => projection);

import { getRecentHabits } from "@/modules/model-forecast/recent-habits.service";

const donor = () => ({
  nutrition: { caloriesKcal: 2000, proteinG: 150, fatG: 70, carbsG: 200 },
  outsideWorkWalkingDistanceKm: 6, averageWalkingSpeedKmh: 5, strengthTrainingMinutes: 0, occupation: [], workoutFeedObserved: true,
});

describe("getRecentHabits", () => {
  beforeEach(() => {
    repo.getActive.mockReset().mockResolvedValue({ timezone: "Europe/Bratislava", modelVersion: "v", baselineNutritionFallback: null, nutritionMaxBridgeDays: 2 });
    repo.loadSources.mockReset().mockResolvedValue({ days: [] });
    builder.buildSimulationDays.mockReset().mockReturnValue(["day"]);
    builder.eligibleHistoricalDonors.mockReset().mockImplementation((_version: string, days: unknown[]) => days);
    projection.projectReliableForecastBehaviorDay.mockReset();
  });

  it("reads the 14 completed days before today and summarizes the eligible donors", async () => {
    projection.projectReliableForecastBehaviorDay.mockReturnValue(donor());
    builder.buildSimulationDays.mockReturnValue(Array.from({ length: 9 }, () => "d"));
    const result = await getRecentHabits({ profileId: 3, now: new Date("2026-12-11T10:00:00Z") });
    expect(repo.loadSources).toHaveBeenCalledWith("2026-11-27", "2026-12-10");
    expect(result).toMatchObject({ status: "ok", eligibleDays: 9, windowDays: 14 });
  });

  it("drops days that cannot seed a forecast and reports too few", async () => {
    projection.projectReliableForecastBehaviorDay.mockReturnValueOnce(donor()).mockReturnValue(null);
    builder.buildSimulationDays.mockReturnValue(Array.from({ length: 9 }, () => "d"));
    expect(await getRecentHabits({ profileId: 3, now: new Date("2026-12-11T10:00:00Z") }))
      .toEqual({ status: "insufficient", eligibleDays: 1, windowDays: 14 });
  });

  it("fails clearly when there is no active model", async () => {
    repo.getActive.mockResolvedValue(null);
    await expect(getRecentHabits({ profileId: 3 })).rejects.toBeInstanceOf(NoActiveModelEpisodeError);
  });
});
