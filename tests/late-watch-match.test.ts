import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ logEvent: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()), logEvent: mocks.logEvent,
}));

import { matchLateWatchWorkouts, withSessionsOfSameTime } from "@/modules/training/late-watch-match";
import type { HistoricalStrengthWorkoutDto } from "@/modules/training/training.types";

const row = (workoutId: number, linkedSessionId: number | null = null) => ({ workoutId, linkedSessionId }) as HistoricalStrengthWorkoutDto;
const database = (rows: unknown[]) => ({ $queryRaw: vi.fn().mockResolvedValue(rows) });

describe("late watch workouts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("matches every listed session and goes on after a failure", async () => {
    const service = { matchLateWatchWorkout: vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(undefined) };
    const db = database([{ profileId: 1, sessionId: 10 }, { profileId: 2, sessionId: 20 }]);
    await expect(matchLateWatchWorkouts(db as never, service)).resolves.toBe(2);
    expect(service.matchLateWatchWorkout.mock.calls).toEqual([[10, 1], [20, 2]]);
    expect(mocks.logEvent).toHaveBeenCalledExactlyOnceWith(
      "error", "training_late_watch_match_failed", expect.objectContaining({ profileId: 1 }),
    );
  });

  it("points a workout without a diary at the session of the same time", async () => {
    const db = database([{ workoutId: 5, sessionId: 50 }]);
    await expect(withSessionsOfSameTime(db as never, 1, Promise.resolve([row(5), row(6), row(7, 70)]))).resolves.toEqual([
      { ...row(5), sameTimeSessionId: 50 }, { ...row(6), sameTimeSessionId: null }, { ...row(7, 70), sameTimeSessionId: null },
    ]);
  });

  it("does not ask the database when every workout has its diary", async () => {
    const db = database([]);
    await withSessionsOfSameTime(db as never, 1, Promise.resolve([row(7, 70)]));
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
