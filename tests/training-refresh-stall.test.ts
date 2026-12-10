import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  executeRaw: vi.fn(),
  queryRaw: vi.fn(),
  logEvent: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $executeRaw: mocks.executeRaw,
    $queryRaw: mocks.queryRaw,
  },
}));

vi.mock("@/lib/logger", () => ({ logEvent: mocks.logEvent }));

import {
  auditTrainingRefreshLiveness,
  LIVENESS_AUDIT_INTERVAL_MS,
  trainingRefreshJobHasStalledProgress,
  trainingRefreshJobIsStuck,
  trainingRefreshJobShouldRevokeLease,
} from "@/modules/training/training-refresh-stall";

const NOW = new Date("2026-12-10T12:00:00.000Z").getTime();
const STALE = new Date(NOW - 11 * 60_000);
let auditNumber = 0;

describe("training refresh liveness audit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW + auditNumber++ * LIVENESS_AUDIT_INTERVAL_MS);
    vi.clearAllMocks();
    mocks.executeRaw.mockResolvedValue(0);
    mocks.queryRaw.mockResolvedValue([]);
  });

  it("identifies stale progress and only treats due attempted jobs or live stale leases as stuck", () => {
    expect(trainingRefreshJobHasStalledProgress({ lastProgressAt: null, now: NOW })).toBe(true);
    expect(trainingRefreshJobHasStalledProgress({ lastProgressAt: STALE, now: NOW })).toBe(true);
    expect(trainingRefreshJobHasStalledProgress({
      lastProgressAt: new Date(NOW - 9 * 60_000), now: NOW,
    })).toBe(false);

    expect(trainingRefreshJobIsStuck({ dueAt: new Date(NOW), attemptCount: 1, lastProgressAt: STALE, now: NOW })).toBe(true);
    expect(trainingRefreshJobIsStuck({ dueAt: new Date(NOW + 1), attemptCount: 1, lastProgressAt: STALE, now: NOW })).toBe(false);
    expect(trainingRefreshJobIsStuck({ dueAt: new Date(NOW), attemptCount: 0, lastProgressAt: STALE, now: NOW })).toBe(false);
    expect(trainingRefreshJobShouldRevokeLease({ leaseUntil: new Date(NOW + 1), lastProgressAt: STALE, now: NOW })).toBe(true);
    expect(trainingRefreshJobShouldRevokeLease({ leaseUntil: new Date(NOW), lastProgressAt: STALE, now: NOW })).toBe(false);
    expect(trainingRefreshJobShouldRevokeLease({ leaseUntil: null, lastProgressAt: STALE, now: NOW })).toBe(false);
  });

  it("repairs null deadlines, revokes stale live leases, and logs only genuinely stuck pending jobs", async () => {
    const now = Date.now();
    const stale = new Date(now - 11 * 60_000);
    mocks.executeRaw.mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    mocks.queryRaw.mockResolvedValue([
      {
        profileId: 11, requestedGeneration: 4, completedGeneration: 2, dirtyFromDate: "2026-12-01",
        dueAt: new Date(now), leaseUntil: null, attemptCount: 1, lastErrorType: "Timeout",
        lastErrorAt: stale, lastProgressStage: "loading", lastProgressAt: stale,
      },
      {
        profileId: 12, requestedGeneration: 3, completedGeneration: 1, dirtyFromDate: null,
        dueAt: new Date(now + 60_000), leaseUntil: null, attemptCount: 2, lastErrorType: null,
        lastErrorAt: null, lastProgressStage: "queued", lastProgressAt: stale,
      },
      {
        profileId: 13, requestedGeneration: 2, completedGeneration: 1, dirtyFromDate: null,
        dueAt: new Date(now), leaseUntil: null, attemptCount: 0, lastErrorType: null,
        lastErrorAt: null, lastProgressStage: null, lastProgressAt: null,
      },
    ]);

    await expect(auditTrainingRefreshLiveness()).resolves.toBe(1);

    expect(mocks.executeRaw).toHaveBeenCalledTimes(2);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    expect(mocks.logEvent).toHaveBeenCalledWith("warn", "training_refresh_null_deadline_recovered", { count: 2 });
    expect(mocks.logEvent).toHaveBeenCalledWith("error", "training_refresh_stalled_lease_revoked", { count: 1 });
    expect(mocks.logEvent).toHaveBeenCalledTimes(3);
    expect(mocks.logEvent).toHaveBeenCalledWith("error", "training_refresh_job_stuck", expect.objectContaining({
      profileId: 11,
      generation: 4,
      completedGeneration: 2,
      dirtyFromDate: "2026-12-01",
      lastProgressStage: "loading",
      lastErrorType: "Timeout",
      leaseExpired: true,
    }));
    expect(mocks.logEvent.mock.calls[2][2]).toMatchObject({ profileId: 11, progressAgeMs: 11 * 60_000 });
  });

  it("does not log zero-count repairs and throttles a second audit in the interval", async () => {
    await expect(auditTrainingRefreshLiveness()).resolves.toBe(0);
    expect(mocks.logEvent).not.toHaveBeenCalled();

    const calls = mocks.executeRaw.mock.calls.length;
    vi.setSystemTime(NOW + LIVENESS_AUDIT_INTERVAL_MS - 1);
    await expect(auditTrainingRefreshLiveness()).resolves.toBe(0);
    expect(mocks.executeRaw).toHaveBeenCalledTimes(calls);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
  });
});
