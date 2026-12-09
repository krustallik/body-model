import { describe, expect, it } from "vitest";
import {
  DAILY_MODEL_REFRESH_STAGGER_MINUTES,
  dailyModelRefreshOffsetMinutes,
  dailyModelRefreshSlotForLocalDate,
  dueDailyModelRefreshLocalDate,
  modelRefreshTimeZone,
  nextDailyModelRefreshSlot,
} from "@/modules/training/model-refresh-schedule";

describe("daily model refresh schedule", () => {
  it("staggers profiles deterministically inside one three-hour window", () => {
    expect(dailyModelRefreshOffsetMinutes(0)).toBe(0);
    expect(dailyModelRefreshOffsetMinutes(1)).toBe(1);
    expect(dailyModelRefreshOffsetMinutes(DAILY_MODEL_REFRESH_STAGGER_MINUTES)).toBe(0);
    expect(dailyModelRefreshOffsetMinutes(DAILY_MODEL_REFRESH_STAGGER_MINUTES + 7)).toBe(7);
    for (const invalid of [-1, 1.5, Number.NaN]) expect(() => dailyModelRefreshOffsetMinutes(invalid)).toThrow(RangeError);
  });

  it("falls back to UTC for a missing or non-IANA model timezone", () => {
    expect(modelRefreshTimeZone("Europe/Kyiv")).toBe("Europe/Kyiv");
    expect(modelRefreshTimeZone(null)).toBe("UTC");
    expect(modelRefreshTimeZone(undefined)).toBe("UTC");
    expect(modelRefreshTimeZone("")).toBe("UTC");
    expect(modelRefreshTimeZone("Not/AZone")).toBe("UTC");
  });

  it("places the slot at local midnight plus the profile stagger, formatted as HH:MM", () => {
    expect(dailyModelRefreshSlotForLocalDate({ profileId: 0, localDate: "2026-12-09", timezone: "UTC" }).toISOString())
      .toBe("2026-12-09T00:00:00.000Z");
    // Offset 65 minutes is 01:05 local, so the hour and minute parts are both padded.
    expect(dailyModelRefreshSlotForLocalDate({ profileId: 65, localDate: "2026-12-09", timezone: "UTC" }).toISOString())
      .toBe("2026-12-09T01:05:00.000Z");
    // Kyiv is UTC+2 in December, so local midnight is 22:00 UTC of the previous day.
    expect(dailyModelRefreshSlotForLocalDate({ profileId: 0, localDate: "2026-12-09", timezone: "Europe/Kyiv" }).toISOString())
      .toBe("2026-12-08T22:00:00.000Z");
  });

  it("returns today's slot while it is ahead and tomorrow's once it has passed", () => {
    const before = nextDailyModelRefreshSlot({
      profileId: 65, now: new Date("2026-12-09T00:30:00.000Z"), timezone: "UTC",
    });
    expect(before.toISOString()).toBe("2026-12-09T01:05:00.000Z");
    const atSlot = nextDailyModelRefreshSlot({
      profileId: 65, now: new Date("2026-12-09T01:05:00.000Z"), timezone: "UTC",
    });
    // "Strictly after now": a slot equal to now has already fired.
    expect(atSlot.toISOString()).toBe("2026-12-10T01:05:00.000Z");
    const after = nextDailyModelRefreshSlot({
      profileId: 65, now: new Date("2026-12-09T12:00:00.000Z"), timezone: null,
    });
    expect(after.toISOString()).toBe("2026-12-10T01:05:00.000Z");
  });

  it("reports the local date as due only once its slot has arrived", () => {
    expect(dueDailyModelRefreshLocalDate({
      profileId: 65, now: new Date("2026-12-09T01:04:59.000Z"), timezone: "UTC",
    })).toBeNull();
    // The slot instant itself is due (inclusive), unlike nextDailyModelRefreshSlot.
    expect(dueDailyModelRefreshLocalDate({
      profileId: 65, now: new Date("2026-12-09T01:05:00.000Z"), timezone: "UTC",
    })).toBe("2026-12-09");
    // 22:00 UTC is local midnight of the next date in Kyiv, and that date's slot (offset 0) has just arrived.
    expect(dueDailyModelRefreshLocalDate({
      profileId: 0, now: new Date("2026-12-09T22:00:00.000Z"), timezone: "Europe/Kyiv",
    })).toBe("2026-12-10");
  });
});
