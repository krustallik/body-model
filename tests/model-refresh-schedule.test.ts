import { describe, expect, it } from "vitest";
import {
  DAILY_MODEL_REFRESH_STAGGER_MINUTES,
  dailyModelRefreshOffsetMinutes,
  dailyModelRefreshSlotForLocalDate,
  dueModelRefreshSlotKey,
  isModelRefreshDay,
  modelRefreshCadenceFor,
  modelRefreshTimeZone,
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

  it("places the noon slot twelve local hours after the midnight one, with the same stagger", () => {
    expect(dailyModelRefreshSlotForLocalDate({ profileId: 1, localDate: "2026-12-24", timezone: "Europe/Bratislava", slotHour: 12 }).toISOString())
      .toBe("2026-12-24T11:01:00.000Z");
    // The largest stagger still ends inside the same local day.
    expect(dailyModelRefreshSlotForLocalDate({ profileId: 179, localDate: "2026-12-24", timezone: "UTC", slotHour: 12 }).toISOString())
      .toBe("2026-12-24T14:59:00.000Z");
  });

  it("returns the nearest slot strictly after now: midnight, then noon, then the next midnight", () => {
    const next = (now: string, timezone: string | null = "UTC") => nextModelRefreshSlot({ profileId: 65, now: new Date(now), timezone }).toISOString();
    expect(next("2026-12-09T00:30:00.000Z")).toBe("2026-12-09T01:05:00.000Z");
    // A slot equal to now has already fired.
    expect(next("2026-12-09T01:05:00.000Z")).toBe("2026-12-09T13:05:00.000Z");
    expect(next("2026-12-09T12:00:00.000Z", null)).toBe("2026-12-09T13:05:00.000Z");
    expect(next("2026-12-09T13:05:00.000Z")).toBe("2026-12-10T01:05:00.000Z");
  });

  it("keeps the noon slot at local noon on daylight-saving change days", () => {
    for (const [localDate, expected] of [["2026-03-29", "2026-03-29T10:00:00.000Z"], ["2026-10-25", "2026-10-25T11:00:00.000Z"]]) {
      expect(dailyModelRefreshSlotForLocalDate({ profileId: 0, localDate, timezone: "Europe/Bratislava", slotHour: 12 }).toISOString()).toBe(expected);
    }
  });

  it("names the latest slot that has arrived, once per slot, within the 10-character column", () => {
    const due = (now: string) => dueModelRefreshSlotKey({ profileId: 65, now: new Date(now), timezone: "UTC" });
    expect(due("2026-12-09T01:04:59.000Z")).toBeNull();
    // The slot instant itself is due (inclusive), unlike nextModelRefreshSlot.
    expect(due("2026-12-09T01:05:00.000Z")).toBe("2026-12-09");
    expect(due("2026-12-09T13:04:59.000Z")).toBe("2026-12-09");
    expect(due("2026-12-09T13:05:00.000Z")).toBe("2026120912");
    expect(due("2026-12-09T23:59:59.000Z")).toBe("2026120912");
    // 22:00 UTC is local midnight of the next date in Kyiv, and that date's slot (offset 0) has just arrived.
    expect(dueModelRefreshSlotKey({ profileId: 0, now: new Date("2026-12-09T22:00:00.000Z"), timezone: "Europe/Kyiv" }))
      .toBe("2026-12-10");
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
    // A weekly profile has no noon run.
    expect(slot.toISOString().slice(11, 16)).toBe("00:02");
  });

  it("reports a weekly profile as due only on its refresh day after the slot", () => {
    const profileId = 1;
    const start = new Date("2026-12-07T00:00:00Z");
    const refreshDay = Array.from({ length: 7 }, (_, index) => new Date(start.getTime() + index * 86_400_000).toISOString().slice(0, 10))
      .find((localDate) => isModelRefreshDay({ profileId, localDate, cadence: "weekly" }))!;
    const nextDay = new Date(new Date(`${refreshDay}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
    expect(dueModelRefreshSlotKey({ profileId, now: new Date(`${refreshDay}T23:59:00Z`), timezone: "UTC", cadence: "weekly" })).toBe(refreshDay);
    expect(dueModelRefreshSlotKey({ profileId, now: new Date(`${nextDay}T23:59:00Z`), timezone: "UTC", cadence: "weekly" })).toBeNull();
  });
});
