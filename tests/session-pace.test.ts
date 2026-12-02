import { describe, expect, it } from "vitest";
import { summarizeLiveSessionPace } from "@/modules/training/session-pace";

const set = (id: number, completedAt: string | null) => ({ id, completedAt });

describe("live session pace", () => {
  it("sorts timestamps and reports separate means and interval counts", () => {
    expect(summarizeLiveSessionPace([
      set(4, "2026-09-22T10:06:00.000Z"),
      set(2, "2026-09-22T10:02:00.000Z"),
      set(3, "2026-09-22T10:03:00.000Z"),
      set(1, "2026-09-22T10:00:00.000Z"),
    ])).toEqual({
      firstHalfMeanSeconds: 90,
      firstHalfIntervalCount: 2,
      secondHalfMeanSeconds: 180,
      secondHalfIntervalCount: 1,
    });
  });

  it("gives the first half the extra interval when the sample count is odd", () => {
    expect(summarizeLiveSessionPace([
      set(1, "2026-09-22T10:00:00.000Z"),
      set(2, "2026-09-22T10:00:30.000Z"),
      set(3, "2026-09-22T10:01:30.000Z"),
      set(4, "2026-09-22T10:03:30.000Z"),
    ])).toEqual({
      firstHalfMeanSeconds: 45,
      firstHalfIntervalCount: 2,
      secondHalfMeanSeconds: 120,
      secondHalfIntervalCount: 1,
    });
  });

  it("ignores missing, malformed, equal, and insufficient timestamps", () => {
    expect(summarizeLiveSessionPace([
      set(1, null),
      set(2, "not-a-date"),
      set(3, "2026-09-22T10:00:00.000Z"),
      set(4, "2026-09-22T10:00:00.000Z"),
      set(5, "2026-09-22T10:01:00.000Z"),
    ])).toBeNull();
  });

  it("uses stable set ID ordering for equal timestamps and excludes zero intervals", () => {
    expect(summarizeLiveSessionPace([
      set(3, "2026-09-22T10:01:00.000Z"),
      set(1, "2026-09-22T10:01:00.000Z"),
      set(2, "2026-09-22T10:00:00.000Z"),
      set(4, "2026-09-22T10:03:00.000Z"),
    ])).toEqual({
      firstHalfMeanSeconds: 60,
      firstHalfIntervalCount: 1,
      secondHalfMeanSeconds: 120,
      secondHalfIntervalCount: 1,
    });
  });
});
