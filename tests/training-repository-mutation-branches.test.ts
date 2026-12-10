import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENTRY_MODE, MATCH_METHOD, MATCH_STATUS, SESSION_STATUS } from "@/modules/training/training.constants";

const { lockProfile, rebaseSnapshot, invalidateActiveEnergy } = vi.hoisted(() => ({
  lockProfile: vi.fn(),
  rebaseSnapshot: vi.fn(),
  invalidateActiveEnergy: vi.fn(),
}));

vi.mock("@/modules/model-episodes/physiology-v7-persistence.repository", () => ({
  PhysiologyV7PersistenceRepository: class {
    lockProfile = lockProfile;
  },
}));

vi.mock("@/modules/training/rebase-current-accounting-snapshot", () => ({
  rebaseCurrentAccountingSnapshotTimestamp: rebaseSnapshot,
}));

vi.mock("@/modules/activity/active-energy-invalidation", () => ({
  invalidateActiveEnergySourcesInTransactionV1: invalidateActiveEnergy,
}));

import { TrainingRepository } from "@/modules/training/training.repository";

describe("TrainingRepository mutation branches", () => {
  beforeEach(() => {
    lockProfile.mockReset();
    rebaseSnapshot.mockReset();
    invalidateActiveEnergy.mockReset();
  });

  it("refuses empty-live deletion when an operation is pending or a set is committed", async () => {
    const tx = {
      strengthDiarySession: {
        findFirst: vi.fn().mockResolvedValue({
          profileId: 7,
          status: SESSION_STATUS.ACTIVE,
          entryMode: ENTRY_MODE.LIVE,
          matchedWorkoutId: null,
        }),
      },
      trainingSetCreateOperation: { count: vi.fn().mockResolvedValue(1) },
      strengthSet: { count: vi.fn() },
      strengthDiarySessionDelete: vi.fn(),
    };
    const repository = new TrainingRepository({
      strengthDiarySession: {
        findFirst: vi.fn().mockResolvedValue({ id: 12, matchedWorkoutId: null }),
      },
      $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    } as never);

    await expect(repository.deleteDiarySession(12, 7, { onlyIfEmptyActiveLive: true }))
      .resolves.toEqual({ deleted: false, matchedWorkoutId: null });
    expect(tx.trainingSetCreateOperation.count).toHaveBeenCalledWith({
      where: { profileId: 7, sessionId: 12, state: "PENDING" },
    });
    expect(tx.strengthSet.count).not.toHaveBeenCalled();
  });

  it("rebases a current snapshot when a match moves the event time within the same local date", async () => {
    const startedAt = new Date("2026-10-12T08:00:00.000Z");
    const nextAt = new Date("2026-10-12T09:00:00.000Z");
    const session = {
      id: 12,
      profileId: 7,
      status: SESSION_STATUS.ACTIVE,
      entryMode: ENTRY_MODE.LIVE,
      webEndedAt: null,
      effectiveAccountingAt: startedAt,
      accountingTimeZone: "UTC",
      accountingTimeZoneProvenance: "profile",
      webStartedAt: startedAt,
      createdAt: startedAt,
      matchedWorkoutId: null,
      matchStatus: MATCH_STATUS.PENDING,
      matchMethod: null,
      matchedAt: null,
    };
    const tx = {
      strengthDiarySession: {
        findFirst: vi.fn().mockResolvedValue(session),
        update: vi.fn().mockResolvedValue(undefined),
      },
      workout: {
        findUnique: vi.fn().mockResolvedValue({
          id: 45,
          sourceIdentity: "garmin:45",
          startAt: nextAt,
          endAt: new Date("2026-10-12T10:00:00.000Z"),
        }),
      },
    };
    const repository = new TrainingRepository({
      $transaction: vi.fn((work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    } as never);

    await repository.applyMatchResult({
      profileId: 7,
      sessionId: 12,
      matchStatus: MATCH_STATUS.MATCHED,
      matchMethod: MATCH_METHOD.AUTO,
      matchedWorkoutId: 45,
      matchedAt: new Date("2026-10-12T09:05:00.000Z"),
    });

    expect(tx.strengthDiarySession.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        effectiveAccountingAt: nextAt,
        matchStatus: MATCH_STATUS.MATCHED,
        matchedWorkoutId: 45,
      }),
    }));
    expect(rebaseSnapshot).toHaveBeenCalledWith(tx, expect.objectContaining({
      sessionId: 12,
      effectiveAccountingAt: nextAt,
      effectiveLocalDate: "2026-10-12",
      timeZone: "UTC",
      timeZoneProvenance: "profile",
    }));
    expect(invalidateActiveEnergy).toHaveBeenCalledOnce();
  });

  it("loads only eligible pending sessions whose live interval overlaps the match window", async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 21, entryMode: ENTRY_MODE.LIVE }]);
    const repository = new TrainingRepository({ strengthDiarySession: { findMany } } as never);
    const windowStart = new Date("2026-10-12T08:30:00.000Z");
    const windowEnd = new Date("2026-10-12T09:30:00.000Z");

    await expect(repository.findPendingCompletedSessionsOverlapping({
      profileId: 7,
      windowStart,
      windowEnd,
    })).resolves.toEqual([{ id: 21, entryMode: ENTRY_MODE.LIVE }]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        profileId: 7,
        status: SESSION_STATUS.COMPLETED,
        matchStatus: MATCH_STATUS.PENDING,
        entryMode: { not: ENTRY_MODE.RETROSPECTIVE },
        webStartedAt: { not: null, lt: windowEnd },
        OR: [
          { matchMethod: null },
          { matchMethod: { notIn: [MATCH_METHOD.MANUAL, MATCH_METHOD.DIRECT_BACKFILL] } },
        ],
        AND: [{ OR: [
          { webEndedAt: { gt: windowStart } },
          { webEndedAt: null },
        ] }],
      },
      select: {
        id: true,
        entryMode: true,
        webStartedAt: true,
        webEndedAt: true,
        matchMethod: true,
        matchedWorkoutId: true,
      },
    });
  });

  it("returns inactivity actions only for LIVE sessions and preserves the last completed set time", async () => {
    const now = new Date("2026-10-12T12:00:00.000Z");
    const recent = new Date("2026-10-12T11:45:00.000Z");
    const expired = new Date("2026-10-12T11:00:00.000Z");
    const started = new Date("2026-10-12T10:00:00.000Z");
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 1,
        entryMode: ENTRY_MODE.RETROSPECTIVE,
        webStartedAt: started,
        createdAt: started,
        exercises: [],
      },
      {
        id: 2,
        entryMode: ENTRY_MODE.LIVE,
        webStartedAt: started,
        createdAt: started,
        exercises: [{ sets: [{ completedAt: recent, createdAt: expired }] }],
      },
      {
        id: 3,
        entryMode: ENTRY_MODE.LIVE,
        webStartedAt: started,
        createdAt: started,
        exercises: [{ sets: [{ completedAt: expired, createdAt: recent }] }],
      },
      {
        id: 4,
        entryMode: ENTRY_MODE.LIVE,
        webStartedAt: started,
        createdAt: started,
        exercises: [],
      },
    ]);
    const repository = new TrainingRepository({ strengthDiarySession: { findMany } } as never);

    await expect(repository.finishInactiveSessions({ profileId: 7, now })).resolves.toEqual([
      { id: 3, action: "finish", endAt: expired, lastSetAt: expired },
      { id: 4, action: "delete-empty" },
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 7, status: SESSION_STATUS.ACTIVE },
    }));
  });
});
