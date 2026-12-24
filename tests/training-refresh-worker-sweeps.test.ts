import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listProfilesWithExpiredLiveSessions: vi.fn(),
  listProfilesWithExpiredPendingMatches: vi.fn(),
  finalizeExpiredLiveSessions: vi.fn(),
  expirePendingMatchWaits: vi.fn(),
  matchLateWatchWorkouts: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

vi.mock("@/modules/training/late-watch-match", () => ({ matchLateWatchWorkouts: mocks.matchLateWatchWorkouts }));

vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logEvent: mocks.logEvent,
}));

vi.mock("@/modules/training/training.repository", () => ({
  TrainingRepository: class {
    listProfilesWithExpiredLiveSessions = mocks.listProfilesWithExpiredLiveSessions;
    listProfilesWithExpiredPendingMatches = mocks.listProfilesWithExpiredPendingMatches;
  },
}));

vi.mock("@/modules/training/training.service", () => ({
  TrainingService: class {
    finalizeExpiredLiveSessions = mocks.finalizeExpiredLiveSessions;
    expirePendingMatchWaits = mocks.expirePendingMatchWaits;
  },
}));

import {
  finalizeExpiredLiveTrainingSessions,
  finalizeExpiredPendingMatchWaits,
} from "@/modules/training/training-refresh-worker";

describe("training refresh expiry sweeps", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("finalizes each profile with expired live sessions and reports the count", async () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    mocks.listProfilesWithExpiredLiveSessions.mockResolvedValue([1, 2]);
    mocks.finalizeExpiredLiveSessions.mockResolvedValue(undefined);

    await expect(finalizeExpiredLiveTrainingSessions(now)).resolves.toBe(2);

    expect(mocks.listProfilesWithExpiredLiveSessions).toHaveBeenCalledWith(now);
    expect(mocks.finalizeExpiredLiveSessions).toHaveBeenCalledWith(1, now);
    expect(mocks.finalizeExpiredLiveSessions).toHaveBeenCalledWith(2, now);
  });

  it("keeps sweeping the remaining profiles when one profile fails and logs that failure", async () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    mocks.listProfilesWithExpiredLiveSessions.mockResolvedValue([7, 8]);
    mocks.finalizeExpiredLiveSessions
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);

    await expect(finalizeExpiredLiveTrainingSessions(now)).resolves.toBe(2);

    expect(mocks.finalizeExpiredLiveSessions).toHaveBeenCalledTimes(2);
    expect(mocks.logEvent).toHaveBeenCalledWith(
      "error",
      "training_session_inactivity_finalize_failed",
      expect.objectContaining({ profileId: 7 }),
    );
  });

  it("expires pending match waits for listed profiles and sums the finalized count", async () => {
    const now = new Date("2026-12-10T12:00:00.000Z");
    mocks.listProfilesWithExpiredPendingMatches.mockResolvedValue([3, 4]);
    mocks.expirePendingMatchWaits.mockResolvedValueOnce(2).mockResolvedValueOnce(1);

    await expect(finalizeExpiredPendingMatchWaits(now)).resolves.toBe(3);

    expect(mocks.expirePendingMatchWaits).toHaveBeenCalledWith(3, now);
    expect(mocks.expirePendingMatchWaits).toHaveBeenCalledWith(4, now);
    expect(mocks.logEvent).toHaveBeenCalledWith("info", "training_pending_match_timeout_completed", { finalized: 3 });
    // The same sweep gives timed-out sessions a chance to meet watch data that came later.
    expect(mocks.matchLateWatchWorkouts).toHaveBeenCalledOnce();
  });

  it("does not sweep again inside the throttle interval", async () => {
    const now = new Date("2026-12-10T13:00:00.000Z");
    mocks.listProfilesWithExpiredPendingMatches.mockResolvedValue([]);

    await finalizeExpiredPendingMatchWaits(now);
    const callsAfterFirstSweep = mocks.listProfilesWithExpiredPendingMatches.mock.calls.length;

    await expect(finalizeExpiredPendingMatchWaits(new Date(now.getTime() + 1_000))).resolves.toBe(0);
    expect(mocks.listProfilesWithExpiredPendingMatches.mock.calls.length).toBe(callsAfterFirstSweep);
  });
});
