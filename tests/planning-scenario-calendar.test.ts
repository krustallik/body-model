import { describe, expect, it } from "vitest";
import { addCalendarDays, DEFAULT_PLAN, buildPlanningScenario } from "@/modules/planning-scenario/planning-scenario";

describe("planning scenario calendar policy", () => {
  it("shifts UTC calendar labels across leap days and DST dates", () => {
    expect(addCalendarDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addCalendarDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addCalendarDays("2026-10-24", 2)).toBe("2026-10-26");
  });

  it("preserves native UTC normalization and fractional-day behavior", () => {
    expect(addCalendarDays("2026-02-30", 1)).toBe("2026-03-03");
    expect(addCalendarDays("2026-08-23", 0.5)).toBe("2026-08-23");
  });

  it("uses those calendar labels for planned work weekdays", () => {
    const scenario = buildPlanningScenario("fixed", 4, {
      ...DEFAULT_PLAN,
      plannedWork: true,
    }, "2026-03-27");

    expect(Object.keys(scenario.schedule.byDate ?? {})).toEqual([
      "2026-03-27",
      "2026-03-30",
      "2026-03-31",
    ]);
  });
});
