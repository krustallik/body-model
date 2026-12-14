import { describe, expect, it } from "vitest";
import { calendarDaysInclusive, describeCoverage } from "../src/app/diagnostics/model-coverage";

const base = { startDate: "2026-09-14", savedThroughDate: "2026-12-13", currentThroughDate: "2026-12-13", staleFromDate: null, savedAt: "2026-12-13T23:05:00.000Z" };

describe("model coverage", () => {
  it("counts calendar days inclusively", () => {
    expect(calendarDaysInclusive("2026-12-04", "2026-12-13")).toBe(10);
    expect(calendarDaysInclusive("2026-12-13", "2026-12-13")).toBe(1);
    expect(calendarDaysInclusive("2026-12-14", "2026-12-13")).toBe(0);
  });

  it("separates saved days from days that wait for a recalculation", () => {
    expect(describeCoverage(base)).toEqual({ savedDayCount: 91, waitingDayCount: 0, hasWaitingDays: false });
    expect(describeCoverage({ ...base, currentThroughDate: "2026-12-03", staleFromDate: "2026-12-04" }))
      .toEqual({ savedDayCount: 91, waitingDayCount: 10, hasWaitingDays: true });
  });

  it("ignores a stale boundary after the last saved day and handles an empty model", () => {
    expect(describeCoverage({ ...base, staleFromDate: "2026-12-20" }).hasWaitingDays).toBe(false);
    expect(describeCoverage({ ...base, savedThroughDate: null, currentThroughDate: null })).toEqual({ savedDayCount: 0, waitingDayCount: 0, hasWaitingDays: false });
  });
});
