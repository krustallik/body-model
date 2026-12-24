import { describe, expect, it } from "vitest";
import { ForecastModelRequestSchema } from "@/modules/model-forecast/model-forecast.schema";
import { buildForecastRequest } from "@/modules/model-forecast/forecast-ui";
import {
  EMPTY_CALORIE_SCHEDULE, isCalorieSchedule, plannedCaloriesOn, weekAverageKcal, type CalorieSchedule,
} from "@/modules/planning-scenario/calorie-schedule";
import { DEFAULT_PLAN } from "@/modules/planning-scenario/planning-scenario";

const plan = { ...DEFAULT_PLAN, caloriesKcal: 2000, proteinG: 200, fatG: 50, carbsG: 200 };
// 2027-01-16 is a Saturday.
const schedule: CalorieSchedule = {
  weekendCaloriesKcal: 2600,
  periods: [
    { from: "2027-02-01", caloriesKcal: 2400, weekendCaloriesKcal: null },
    { from: "2027-01-15", caloriesKcal: 2800, weekendCaloriesKcal: 3000 },
  ],
};

describe("calorie schedule", () => {
  it("uses the plan first, then each period from its own date, with separate weekends", () => {
    expect(plannedCaloriesOn("2027-01-08", plan, schedule)).toBe(2000);
    expect(plannedCaloriesOn("2027-01-09", plan, schedule)).toBe(2600);
    expect(plannedCaloriesOn("2027-01-14", plan, schedule)).toBe(2000);
    expect(plannedCaloriesOn("2027-01-15", plan, schedule)).toBe(2800);
    expect(plannedCaloriesOn("2027-01-16", plan, schedule)).toBe(3000);
    expect(plannedCaloriesOn("2027-02-01", plan, schedule)).toBe(2400);
    expect(plannedCaloriesOn("2027-02-06", plan, schedule)).toBe(2400);
  });

  it("sends the changed days with proportional macros and keeps work on them", () => {
    const working = { ...plan, plannedWork: true, workDaysPerWeek: 7 };
    const request = buildForecastRequest("target-centered", 30, working, "2027-01-08", schedule);
    expect(ForecastModelRequestSchema.safeParse(request).success).toBe(true);
    if (request.scenario.mode !== "target-centered") throw new Error("unexpected mode");
    const { byDate, defaultDay } = request.scenario.schedule;
    expect(defaultDay.nutrition.caloriesKcal).toBe(2000);
    expect(byDate!["2027-01-08"]!.nutrition).toBeUndefined();
    expect(byDate!["2027-01-15"]!.nutrition).toEqual({ caloriesKcal: 2800, proteinG: 280, fatG: 70, carbsG: 280 });
    expect(byDate!["2027-01-15"]!.occupation).toHaveLength(1);
  });

  it("changes nothing when no calories differ", () => {
    expect(buildForecastRequest("fixed", 30, plan, "2027-01-08", EMPTY_CALORIE_SCHEDULE))
      .toEqual(buildForecastRequest("fixed", 30, plan, "2027-01-08"));
  });

  it("averages a week and accepts only complete stored schedules", () => {
    expect(weekAverageKcal(2000, 2700)).toBe(2200);
    expect(weekAverageKcal(2000, null)).toBe(2000);
    expect(isCalorieSchedule(schedule)).toBe(true);
    expect(isCalorieSchedule({ ...schedule, periods: [{ from: "", caloriesKcal: 2000, weekendCaloriesKcal: null }] })).toBe(false);
    expect(isCalorieSchedule({ weekendCaloriesKcal: 0, periods: [] })).toBe(false);
    expect(isCalorieSchedule(null)).toBe(false);
  });
});
