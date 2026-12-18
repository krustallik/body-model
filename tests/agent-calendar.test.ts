import { describe, expect, it } from "vitest";
import { agentCalendarContext } from "@/modules/calorie-diary/agent-calendar";

describe("agent diary calendar", () => {
  it("uses the diary day after local midnight and crosses a year boundary", () => {
    expect(agentCalendarContext(new Date("2026-12-31T23:30:00Z"))).toEqual({
      today: "2027-01-01", timezone: "Europe/Bratislava",
      yesterday: "2026-12-31", dayBeforeYesterday: "2026-12-30",
      tomorrow: "2027-01-02", dayAfterTomorrow: "2027-01-03",
    });
  });
  it("uses calendar days across daylight saving and leap days", () => {
    expect(agentCalendarContext(new Date("2026-03-29T22:30:00Z"))).toMatchObject({
      today: "2026-03-30", yesterday: "2026-03-29", dayBeforeYesterday: "2026-03-28",
    });
    expect(agentCalendarContext(new Date("2028-02-28T12:00:00Z"))).toMatchObject({
      today: "2028-02-28", tomorrow: "2028-02-29", dayAfterTomorrow: "2028-03-01",
    });
  });
});
