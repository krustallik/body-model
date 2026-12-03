import { describe, expect, it, vi } from "vitest";
import { DIARY_COMPLETENESS, TRAINING_LIMITS } from "@/modules/training/training.constants";
import { TrainingRepository } from "@/modules/training/training.repository";

describe("TrainingRepository retrospective read contracts", () => {
  it("returns eligible historical strength workouts with diary progress and requested offset", async () => {
    const startAt = new Date("2026-10-12T08:30:00.000Z");
    const endAt = new Date("2026-10-12T09:15:00.000Z");
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 22,
        type: "Traditional Strength Training",
        startAt,
        endAt,
        durationMinutes: 45,
        activeEnergyKcal: 280,
        matchedDiarySession: {
          id: 91,
          program: { name: "Upper body" },
          exercises: [{ _count: { sets: 2 } }, { _count: { sets: 0 } }],
        },
      },
      {
        id: 21,
        type: "traditional strength training",
        startAt,
        endAt,
        durationMinutes: 20,
        activeEnergyKcal: 90,
        matchedDiarySession: null,
      },
    ]);
    const repository = new TrainingRepository({ workout: { findMany } } as never);

    await expect(repository.listHistoricalStrengthWorkouts({
      profileId: 7,
      limit: 25,
      offset: 10,
    })).resolves.toEqual([{
      workoutId: 22,
      type: "Traditional Strength Training",
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
      durationMinutes: 45,
      activeEnergyKcal: 280,
      linkedSessionId: 91,
      linkedProgramName: "Upper body",
      diaryCompleteness: DIARY_COMPLETENESS.DIARY_PARTIAL,
    }, {
      workoutId: 21,
      type: "traditional strength training",
      startAt: startAt.toISOString(),
      endAt: endAt.toISOString(),
      durationMinutes: 20,
      activeEnergyKcal: 90,
      linkedSessionId: null,
      linkedProgramName: null,
      diaryCompleteness: DIARY_COMPLETENESS.NO_DIARY,
    }]);

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        profileId: 7,
        hiddenFromHistory: false,
        type: { equals: "Traditional Strength Training", mode: "insensitive" },
      }),
      take: 25,
      skip: 10,
    }));
    expect(findMany.mock.calls[0]?.[0]).not.toHaveProperty("cursor");
  });

  it("uses an exclusive cursor when no offset is requested and normalizes a linked empty diary", async () => {
    const findMany = vi.fn().mockResolvedValue([{
      id: 30,
      type: "TRADITIONAL STRENGTH TRAINING",
      startAt: new Date("2026-10-14T08:00:00.000Z"),
      endAt: new Date("2026-10-14T09:00:00.000Z"),
      durationMinutes: null,
      activeEnergyKcal: null,
      matchedDiarySession: { id: 99, program: null, exercises: [] },
    }]);
    const repository = new TrainingRepository({ workout: { findMany } } as never);

    await expect(repository.listHistoricalStrengthWorkouts({ profileId: 7, cursor: 15 })).resolves.toMatchObject([
      {
        workoutId: 30,
        linkedSessionId: 99,
        linkedProgramName: null,
        diaryCompleteness: DIARY_COMPLETENESS.DIARY_EMPTY,
      },
    ]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ cursor: { id: 15 }, skip: 1 }));
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: TRAINING_LIMITS.recentSessionsDefaultLimit }));
  });

  it("counts only visible canonical strength workouts and applies the missing-diary filter", async () => {
    const count = vi.fn().mockResolvedValue(4);
    const repository = new TrainingRepository({ workout: { count } } as never);

    await expect(repository.countHistoricalStrengthWorkouts({ profileId: 7, onlyMissingDiary: true })).resolves.toBe(4);
    expect(count).toHaveBeenCalledWith({
      where: {
        profileId: 7,
        hiddenFromHistory: false,
        type: { equals: "Traditional Strength Training", mode: "insensitive" },
        matchedDiarySession: null,
      },
    });
  });

  it("loads an explicitly requested program version and its ordered exercise snapshot", async () => {
    const program = { id: 8, name: "Retired plan", archivedAt: new Date("2026-01-01"), currentVersionId: 12 };
    const version = { id: 11, versionNumber: 3, exercises: [{ exerciseCatalogId: 4, sortOrder: 0 }] };
    const findFirst = vi.fn().mockResolvedValueOnce(program).mockResolvedValueOnce(version);
    const repository = new TrainingRepository({
      trainingProgram: { findFirst },
      trainingProgramVersion: { findFirst },
    } as never);

    await expect(repository.loadProgramVersion({ programId: 8, programVersionId: 11, profileId: 7 }))
      .resolves.toEqual({ ...program, version });
    expect(findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: { id: 8, profileId: 7 },
    }));
    expect(findFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: { id: 11, programId: 8, profileId: 7 },
      select: expect.objectContaining({ exercises: expect.objectContaining({ orderBy: { sortOrder: "asc" } }) }),
    }));
  });

  it("returns a program without a version when the current version is absent", async () => {
    const program = { id: 8, name: "Empty plan", archivedAt: null, currentVersionId: null };
    const findFirst = vi.fn().mockResolvedValue(program);
    const versionFindFirst = vi.fn();
    const repository = new TrainingRepository({
      trainingProgram: { findFirst },
      trainingProgramVersion: { findFirst: versionFindFirst },
    } as never);

    await expect(repository.loadProgramVersion({ programId: 8, profileId: 7 })).resolves.toEqual({
      ...program,
      version: null,
    });
    expect(versionFindFirst).not.toHaveBeenCalled();
  });

  it("lists versions newest first as compact summaries and skips the query for an unknown program", async () => {
    const programFindFirst = vi.fn().mockResolvedValueOnce({ id: 8 }).mockResolvedValueOnce(null);
    const versionFindMany = vi.fn().mockResolvedValue([{
      id: 12,
      programId: 8,
      versionNumber: 4,
      createdAt: new Date("2026-10-15T12:00:00.000Z"),
      _count: { exercises: 3 },
    }]);
    const repository = new TrainingRepository({
      trainingProgram: { findFirst: programFindFirst },
      trainingProgramVersion: { findMany: versionFindMany },
    } as never);

    await expect(repository.listProgramVersions(8, 7)).resolves.toEqual([{
      id: 12,
      programId: 8,
      versionNumber: 4,
      exerciseCount: 3,
      createdAt: "2026-10-15T12:00:00.000Z",
    }]);
    expect(versionFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { programId: 8, profileId: 7 },
      orderBy: [{ versionNumber: "desc" }],
    }));

    await expect(repository.listProgramVersions(404, 7)).resolves.toBeNull();
    expect(versionFindMany).toHaveBeenCalledOnce();
  });

  it("loads the current program version for starting a session", async () => {
    const program = { id: 8, currentVersionId: 12, currentVersion: { id: 12, versionNumber: 4, exercises: [] } };
    const findFirst = vi.fn().mockResolvedValue(program);
    const repository = new TrainingRepository({ trainingProgram: { findFirst } } as never);

    await expect(repository.loadProgramForStart(8, 7)).resolves.toBe(program);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 8, profileId: 7 },
      select: expect.objectContaining({
        currentVersion: expect.objectContaining({
          select: expect.objectContaining({ exercises: expect.objectContaining({ orderBy: { sortOrder: "asc" } }) }),
        }),
      }),
    }));
  });

  it("keeps recent session summaries in canonical occurrence order and skips details for an empty page", async () => {
    const now = new Date("2026-10-16T12:00:00.000Z");
    const summary = (id: number) => ({
      id,
      status: "COMPLETED",
      entryMode: "LIVE",
      programId: 5,
      program: { name: "Evening" },
      webStartedAt: now,
      webEndedAt: new Date(now.getTime() + 3_600_000),
      matchStatus: "PENDING",
      matchMethod: null,
      matchedWorkoutId: null,
      matchedWorkout: null,
      exercises: [{ snapshotExerciseName: "Press", plannedSets: 3, _count: { sets: 2 } }],
    });
    const queryRaw = vi.fn().mockResolvedValueOnce([{ id: 2 }, { id: 1 }]).mockResolvedValueOnce([]);
    const findMany = vi.fn().mockResolvedValue([summary(1), summary(2)]);
    const repository = new TrainingRepository({
      $queryRaw: queryRaw,
      strengthDiarySession: { findMany },
    } as never);

    await expect(repository.listRecentSessions({ profileId: 7, limit: 500, offset: -4 }))
      .resolves.toMatchObject([
        { id: 2, occurrenceAt: now.toISOString(), loggedSets: 2, plannedSets: 3 },
        { id: 1, occurrenceAt: now.toISOString(), loggedSets: 2, plannedSets: 3 },
      ]);
    expect(queryRaw).toHaveBeenCalledOnce();
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 7, id: { in: [2, 1] } },
    }));

    await expect(repository.listRecentSessions({ profileId: 7 })).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledOnce();
  });

  it("counts completed and cancelled sessions within the profile", async () => {
    const count = vi.fn().mockResolvedValue(6);
    const repository = new TrainingRepository({ strengthDiarySession: { count } } as never);

    await expect(repository.countRecentSessions(7)).resolves.toBe(6);
    expect(count).toHaveBeenCalledWith({
      where: { profileId: 7, status: { in: ["COMPLETED", "CANCELLED"] } },
    });
  });

  it("includes ambiguous sessions and only old pending sessions in match attention", async () => {
    const threshold = new Date("2026-10-01T00:00:00.000Z");
    const rows = [{
      id: 12,
      status: "COMPLETED",
      entryMode: "LIVE",
      programId: null,
      program: null,
      webStartedAt: null,
      webEndedAt: new Date("2026-10-02T00:00:00.000Z"),
      matchStatus: "AMBIGUOUS",
      matchMethod: null,
      matchedWorkoutId: null,
      matchedWorkout: null,
      exercises: [],
    }];
    const findMany = vi.fn().mockResolvedValue(rows);
    const count = vi.fn().mockResolvedValue(2);
    const repository = new TrainingRepository({ strengthDiarySession: { findMany, count } } as never);

    await expect(repository.listMatchAttention({ profileId: 7, longPendingBefore: threshold, limit: 0, offset: -2 }))
      .resolves.toMatchObject([{ id: 12, matchStatus: "AMBIGUOUS" }]);
    const where = expect.objectContaining({
      profileId: 7,
      status: "COMPLETED",
      OR: [
        { matchStatus: "AMBIGUOUS" },
        { matchStatus: "PENDING", webEndedAt: { lte: threshold } },
      ],
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where,
      take: 1,
      skip: 0,
    }));
    await expect(repository.countMatchAttention({ profileId: 7, longPendingBefore: threshold })).resolves.toBe(2);
    expect(count).toHaveBeenCalledWith({ where });
  });

  it("maps match candidates with timestamps and does not mark the current session's own match as taken", () => {
    const startAt = new Date("2026-10-17T08:00:00.000Z");
    const repository = new TrainingRepository({} as never);

    expect(repository.toMatchCandidateDtos([
      {
        id: 50,
        type: "Traditional Strength Training",
        startAt,
        endAt: new Date(startAt.getTime() + 3_600_000),
        durationMinutes: 60,
        activeEnergyKcal: 300,
        externalId: "workout-50",
        matchedDiarySession: { id: 7 },
      },
      {
        id: 51,
        type: "Other",
        startAt,
        endAt: startAt,
        durationMinutes: null,
        activeEnergyKcal: null,
        externalId: null,
        matchedDiarySession: null,
      },
      {
        id: 52,
        type: "Traditional Strength Training",
        startAt,
        endAt: startAt,
        durationMinutes: null,
        activeEnergyKcal: null,
        externalId: null,
        matchedDiarySession: { id: 8 },
      },
    ], 7)).toEqual([
      expect.objectContaining({ id: 50, startAt: startAt.toISOString(), alreadyMatched: false }),
      expect.objectContaining({ id: 51, externalId: null, alreadyMatched: false }),
      expect.objectContaining({ id: 52, alreadyMatched: true }),
    ]);
  });

  it("queries workouts that overlap a padded interval while excluding hidden history", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repository = new TrainingRepository({ workout: { findMany } } as never);
    const startAt = new Date("2026-10-18T08:00:00.000Z");
    const endAt = new Date("2026-10-18T09:00:00.000Z");

    await expect(repository.findWorkoutsNearInterval({ profileId: 7, startAt, endAt, padMs: 120_000 }))
      .resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        profileId: 7,
        hiddenFromHistory: false,
        startAt: { lt: new Date(endAt.getTime() + 120_000) },
        endAt: { gt: new Date(startAt.getTime() - 120_000) },
      },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
    }));
  });
});
