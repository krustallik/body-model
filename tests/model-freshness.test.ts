import { describe, expect, it } from "vitest";
import { modelFreshness, needsFirstModelInitialization } from "@/modules/model-episodes/model-freshness";

// Dates here are local-day boundaries in UTC: the last completed day is 2026-06-09 at 2026-06-10T10:00Z.
const now = new Date("2026-06-10T10:00:00.000Z");

describe("model freshness", () => {
  it("is current when the saved model reaches the last completed local day", () => {
    expect(modelFreshness({ latestModeledDate: "2026-06-09", timezone: "UTC" }, now)).toEqual({
      latestModeledDate: "2026-06-09",
      latestCompletedDate: "2026-06-09",
      daysBehind: 0,
      band: "current",
    });
  });

  it("is a soft note for up to seven days behind", () => {
    const freshness = modelFreshness({ latestModeledDate: "2026-06-02", timezone: "UTC" }, now);
    expect(freshness.daysBehind).toBe(7);
    expect(freshness.band).toBe("soft-stale");
  });

  it("becomes a stronger warning beyond seven days", () => {
    const freshness = modelFreshness({ latestModeledDate: "2026-06-01", timezone: "UTC" }, now);
    expect(freshness.daysBehind).toBe(8);
    expect(freshness.band).toBe("stale");
  });

  it("stays unknown, not zero, when the timezone or saved days are missing", () => {
    expect(modelFreshness({ latestModeledDate: "2026-06-09", timezone: null }, now).band).toBe("unknown");
    expect(modelFreshness({ latestModeledDate: null, timezone: "UTC" }, now)).toEqual({
      latestModeledDate: null,
      latestCompletedDate: null,
      daysBehind: null,
      band: "unknown",
    });
  });

  it("never counts the current unfinished local day as modeled history", () => {
    // Today (2026-06-10) is unfinished; the last completed day is 2026-06-09.
    expect(modelFreshness({ latestModeledDate: "2026-06-10", timezone: "UTC" }, now).band).toBe("current");
  });
});

describe("first model initialization", () => {
  it("initializes only when no saved model days exist", () => {
    expect(needsFirstModelInitialization({ daysModeled: 0, latestModeledDate: null })).toBe(true);
    expect(needsFirstModelInitialization({ daysModeled: 12, latestModeledDate: null })).toBe(true);
    expect(needsFirstModelInitialization({ daysModeled: 28, latestModeledDate: "2026-06-01" })).toBe(false);
  });
});
