import { describe, expect, it } from "vitest";
import { makeBodyMapPaceBrowserFixture } from "../scripts/qa/body-map-training-analytics-pace-browser-fixture";
import { requireLoopbackHttpOrigin } from "../scripts/qa/body-map-training-analytics-pace-browser-origin";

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

describe("Body Map pace browser origin guard", () => {
  it.each([
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://127.0.0.1:3314", "http://127.0.0.1:3314"],
    ["http://[::1]:3314", "http://[::1]:3314"],
  ])("allows local origin %s", (input, expected) => {
    expect(requireLoopbackHttpOrigin(input)).toBe(expected);
  });

  it.each([
    "https://localhost:3000",
    "http://127.0.0.2:3000",
    "http://192.168.1.20:3000",
    "https://example.com",
    "http://user:pass@localhost:3000",
    "http://localhost:3000/body-map",
    "http://localhost:3000?target=remote",
    "not a URL",
  ])("rejects unsafe or invalid origin %s", (input) => {
    expect(() => requireLoopbackHttpOrigin(input)).toThrow(/loopback HTTP origin/);
  });
});
