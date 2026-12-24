import { describe, expect, it } from "vitest";
import { strengthOccurrenceInstant } from "@/model/strength-occurrence";

const createdAt = new Date("2026-12-24T18:00:00.000Z");

describe("strengthOccurrenceInstant", () => {
  it("counts a workout entered by date alone from noon of that date, not from the moment it was typed in", () => {
    expect(strengthOccurrenceInstant({ trainingLocalDate: "2026-11-20", createdAt }).toISOString()).toBe("2026-11-20T11:00:00.000Z");
    expect(strengthOccurrenceInstant({ trainingLocalDate: "2026-07-20", createdAt }).toISOString()).toBe("2026-07-20T10:00:00.000Z");
  });

  it("prefers the watch, then the accounting time, then the diary start", () => {
    const watch = new Date("2026-12-01T10:00:00.000Z");
    const accounting = new Date("2026-12-02T10:00:00.000Z");
    const web = new Date("2026-12-03T10:00:00.000Z");
    expect(strengthOccurrenceInstant({ matchedWorkout: { startAt: watch }, effectiveAccountingAt: accounting, webStartedAt: web, createdAt })).toBe(watch);
    expect(strengthOccurrenceInstant({ matchedWorkout: null, effectiveAccountingAt: accounting, webStartedAt: web, createdAt })).toBe(accounting);
    expect(strengthOccurrenceInstant({ effectiveAccountingAt: null, webStartedAt: web, createdAt })).toBe(web);
    expect(strengthOccurrenceInstant({ createdAt })).toBe(createdAt);
  });
});
