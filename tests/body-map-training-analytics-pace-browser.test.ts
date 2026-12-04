import { describe, expect, it } from "vitest";
import { makeBodyMapPaceBrowserFixture } from "../scripts/qa/body-map-training-analytics-pace-browser-fixture";

describe("synthetic Body Map pace browser fixture", () => {
  it("contains paired live completion intervals and no real profile data", () => {
    const analytics = makeBodyMapPaceBrowserFixture();
    const exercise = analytics.groups.find(({ groupId }) => groupId === "chest")?.exercises[0];

    expect(analytics.coverage.completedSessionCount).toBe(4);
    expect(analytics.coverage.note).toMatch(/Synthetic/);
    expect(exercise?.performanceTrend.paceComparisons).toHaveLength(3);
    expect(exercise?.performanceTrend.paceComparisons?.[0]).toMatchObject({
      previous: { status: "available", firstHalf: { meanIntervalSeconds: 60, intervalCount: 1 } },
      current: { status: "available", firstHalf: { meanIntervalSeconds: 120, intervalCount: 1 } },
      firstHalfMeanChangeSeconds: 60,
      secondHalfMeanChangeSeconds: 60,
    });
    expect(exercise?.performanceTrend.paceComparisons?.[2]).toMatchObject({
      current: { status: "unavailable", reason: "insufficient-completion-intervals" },
      firstHalfMeanChangeSeconds: null,
      secondHalfMeanChangeSeconds: null,
    });
  });
});
