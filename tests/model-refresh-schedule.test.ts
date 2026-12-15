import { describe, expect, it } from "vitest";
import {
  DAILY_MODEL_REFRESH_STAGGER_MINUTES,
  dailyModelRefreshOffsetMinutes,
  dailyModelRefreshSlotForLocalDate,
  dueDailyModelRefreshLocalDate,
  dueModelRefreshLocalDate,
  isModelRefreshDay,
  modelRefreshCadenceFor,
  modelRefreshTimeZone,
  nextDailyModelRefreshSlot,
  nextModelRefreshSlot,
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

describe("weekly model refresh when phone sync is off", () => {
  it("uses daily cadence while sync is on and weekly when it is off", () => {
    expect(modelRefreshCadenceFor(true)).toBe("daily");
    expect(modelRefreshCadenceFor(false)).toBe("weekly");
  });

  it("refreshes on one weekday per profile, never on the other six", () => {
    const days = Array.from({ length: 7 }, (_, index) => `2026-12-${String(7 + index).padStart(2, "0")}`);
    for (const profileId of [0, 3, 6]) {
      const refreshDays = days.filter((localDate) => isModelRefreshDay({ profileId, localDate, cadence: "weekly" }));
      expect(refreshDays).toHaveLength(1);
    }
  });

  it("finds the next weekly slot within one cycle and only on a refresh day", () => {
    const now = new Date("2026-12-15T12:00:00Z");
    const slot = nextModelRefreshSlot({ profileId: 2, now, timezone: "UTC", cadence: "weekly" });
    expect(slot.getTime()).toBeGreaterThan(now.getTime());
    expect(slot.getTime() - now.getTime()).toBeLessThanOrEqual(7 * 86_400_000);
    const localDate = slot.toISOString().slice(0, 10);
    expect(isModelRefreshDay({ profileId: 2, localDate, cadence: "weekly" })).toBe(true);
  });

  it("reports a weekly profile as due only on its refresh day after the slot", () => {
    const profileId = 1;
    const start = new Date("2026-12-07T00:00:00Z");
    const refreshDay = Array.from({ length: 7 }, (_, index) => new Date(start.getTime() + index * 86_400_000).toISOString().slice(0, 10))
      .find((localDate) => isModelRefreshDay({ profileId, localDate, cadence: "weekly" }))!;
    const nextDay = new Date(new Date(`${refreshDay}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    expect(dueModelRefreshLocalDate({ profileId, now: new Date(`${refreshDay}T23:59:00Z`), timezone: "UTC", cadence: "weekly" })).toBe(refreshDay);
    expect(dueModelRefreshLocalDate({ profileId, now: new Date(`${nextDay}T23:59:00Z`), timezone: "UTC", cadence: "weekly" })).toBeNull();
  });
});
