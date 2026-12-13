import { beforeEach, describe, expect, it, vi } from "vitest";

const recalculate = vi.hoisted(() => vi.fn());
const logEvent = vi.hoisted(() => vi.fn());
vi.mock("@/modules/activity/active-energy-publication", () => ({ recalculateActiveEnergyChangesV1: recalculate }));
vi.mock("@/lib/logger", () => ({ logEvent }));

import { recalculateProductionForAttempt } from "@/modules/training/training-refresh-fallback";

const clock = new Date("2026-12-10T22:05:00.000Z");
const result = { episodeId: 7, latestModeledDate: "2026-12-09" };

describe("production recalculation for a Training refresh attempt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recalculate.mockResolvedValue(result);
  });

  it.each([1, 2])("rebuilds the full period on attempt %i without a moved clock", async (attemptCount) => {
    await expect(recalculateProductionForAttempt(
      { requestedGeneration: 9, attemptCount }, { profileId: 1, requireDependentStages: true }, clock,
    )).resolves.toBe(result);
    expect(recalculate).toHaveBeenCalledWith({ profileId: 1, requireDependentStages: true });
    expect(recalculate.mock.calls[0]?.[0]).not.toHaveProperty("now");
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("leaves out the newest day on attempt 3 and says so in the log", async () => {
    await recalculateProductionForAttempt({ requestedGeneration: 9, attemptCount: 3 }, { profileId: 1 }, clock);
    expect(recalculate).toHaveBeenCalledWith({ profileId: 1, now: new Date("2026-12-09T22:05:00.000Z") });
    expect(logEvent).toHaveBeenCalledWith("warn", "training_refresh_fallback_window", {
      generation: 9, attempt: 3, fallbackDays: 1,
    });
  });

  it("leaves out more days on later attempts and never more than seven", async () => {
    await recalculateProductionForAttempt({ requestedGeneration: 9, attemptCount: 5 }, { profileId: 1 }, clock);
    expect(recalculate).toHaveBeenLastCalledWith({ profileId: 1, now: new Date("2026-12-07T22:05:00.000Z") });
    await recalculateProductionForAttempt({ requestedGeneration: 9, attemptCount: 80 }, { profileId: 1 }, clock);
    expect(recalculate).toHaveBeenLastCalledWith({ profileId: 1, now: new Date("2026-12-03T22:05:00.000Z") });
  });

  it("passes the candidate scope and callbacks through untouched", async () => {
    const onCandidateProcessed = vi.fn();
    const activeEnergyCandidateScope = { strengthSessionIds: [4], workoutIds: [] };
    await recalculateProductionForAttempt(
      { requestedGeneration: 9, attemptCount: 4 },
      { profileId: 1, activeEnergyCandidateScope, onCandidateProcessed },
      clock,
    );
    expect(recalculate).toHaveBeenCalledWith({
      profileId: 1, activeEnergyCandidateScope, onCandidateProcessed, now: new Date("2026-12-08T22:05:00.000Z"),
    });
  });

  it("returns a failed rebuild as an error so the queue schedules the next, smaller window", async () => {
    recalculate.mockRejectedValue(new Error("bad recent data"));
    await expect(recalculateProductionForAttempt(
      { requestedGeneration: 9, attemptCount: 3 }, { profileId: 1 }, clock,
    )).rejects.toThrow("bad recent data");
  });
});
