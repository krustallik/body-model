import { describe, expect, it } from "vitest";
import { resolveDashboardWalkingSpeedKmh } from "@/modules/days/dashboard-walking-speed";

describe("resolveDashboardWalkingSpeedKmh", () => {
  it("returns today's recorded walking speed when present", () => {
    expect(resolveDashboardWalkingSpeedKmh({
      date: "2026-12-22",
      todaySpeedKmh: 5.4,
      history: [{ date: "2026-12-21", averageWalkingSpeedKmh: 4.8 }],
      earliestRecordedDate: "2026-10-01",
    })).toBe(5.4);
  });

  it("averages the last 30 days when at least a month of history exists", () => {
    expect(resolveDashboardWalkingSpeedKmh({
      date: "2026-12-22",
      todaySpeedKmh: null,
      earliestRecordedDate: "2026-11-01",
      history: [
        { date: "2026-11-22", averageWalkingSpeedKmh: 4.0 },
        { date: "2026-12-05", averageWalkingSpeedKmh: 5.0 },
        { date: "2026-12-21", averageWalkingSpeedKmh: 6.0 },
      ],
    })).toBe(5);
  });

  it("averages the last 14 days when history spans at least two weeks but under a month", () => {
    expect(resolveDashboardWalkingSpeedKmh({
      date: "2026-12-22",
      todaySpeedKmh: null,
      earliestRecordedDate: "2026-12-02",
      history: [
        { date: "2026-12-02", averageWalkingSpeedKmh: 3.0 },
        { date: "2026-12-10", averageWalkingSpeedKmh: 5.0 },
        { date: "2026-12-21", averageWalkingSpeedKmh: 5.4 },
      ],
    })).toBe(5.2);
  });

  it("averages the last 7 days when less than two weeks of history exists", () => {
    expect(resolveDashboardWalkingSpeedKmh({
      date: "2026-12-22",
      todaySpeedKmh: null,
      earliestRecordedDate: "2026-12-17",
      history: [
        { date: "2026-12-17", averageWalkingSpeedKmh: 4.6 },
        { date: "2026-12-20", averageWalkingSpeedKmh: 5.0 },
      ],
    })).toBe(4.8);
  });

  it("widens to 14/30 days if the shorter window has no recorded speed", () => {
    expect(resolveDashboardWalkingSpeedKmh({
      date: "2026-12-22",
      todaySpeedKmh: null,
      earliestRecordedDate: "2026-12-10",
      history: [{ date: "2026-12-10", averageWalkingSpeedKmh: 4.9 }],
    })).toBe(4.9);
  });

  it("returns null when no positive walking speed exists", () => {
    expect(resolveDashboardWalkingSpeedKmh({
      date: "2026-12-22",
      todaySpeedKmh: null,
      history: [{ date: "2026-12-21", averageWalkingSpeedKmh: null }],
    })).toBeNull();
  });
});
