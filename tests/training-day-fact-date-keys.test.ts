import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { TrainingDayFactRepository } from "@/modules/days/training-day-fact.repository";

describe("TrainingDayFactRepository.listDateKeys", () => {
  it("returns canonical model-local dates for hidden and visible workouts without exposing details", async () => {
    const workoutRows = [
      { id: 1, sourceIdentity: "workout-1", startAt: new Date("2026-03-01T22:30:00.000Z"), hiddenFromHistory: false, matchedDiarySession: null },
      { id: 2, sourceIdentity: "workout-2", startAt: new Date("2026-03-02T10:00:00.000Z"), hiddenFromHistory: false, matchedDiarySession: null },
      { id: 3, sourceIdentity: "workout-3", startAt: new Date("2026-04-01T00:30:00.000Z"), hiddenFromHistory: false, matchedDiarySession: null },
      { id: 4, sourceIdentity: "same-source", startAt: new Date("2026-03-04T10:00:00.000Z"), hiddenFromHistory: false, matchedDiarySession: null },
      { id: 5, sourceIdentity: "same-source", startAt: new Date("2026-03-05T10:00:00.000Z"), hiddenFromHistory: true, matchedDiarySession: null },
      { id: 6, sourceIdentity: "hidden-only", startAt: new Date("2026-03-06T10:00:00.000Z"), hiddenFromHistory: true, matchedDiarySession: null },
    ];
    const diaryRows = [
      { entryMode: "LIVE", trainingLocalDate: null, webStartedAt: new Date("2026-03-02T11:00:00.000Z") },
      { entryMode: "LIVE", trainingLocalDate: null, webStartedAt: null },
      { entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: "2026-03-29", webStartedAt: null },
    ];
    const client = {
      workout: { findMany: vi.fn().mockResolvedValue(workoutRows) },
      strengthDiarySession: { findMany: vi.fn().mockResolvedValue(diaryRows) },
      modelEpisode: { findMany: vi.fn().mockResolvedValue([
        { startDate: "2026-03-01", timezone: "Europe/Bratislava", active: true },
      ]) },
    } as unknown as PrismaClient;

    await expect(new TrainingDayFactRepository(12, client).listDateKeys({ from: "2026-03-01", to: "2026-03-31" }))
      .resolves.toEqual(["2026-03-29", "2026-03-06", "2026-03-05", "2026-03-02", "2026-03-01"]);
    expect(client.workout.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ profileId: 12 }),
      select: { id: true, sourceIdentity: true, startAt: true, hiddenFromHistory: true, matchedDiarySession: { select: { id: true } } },
    }));
    expect(client.strengthDiarySession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        profileId: 12,
        OR: expect.arrayContaining([
          expect.objectContaining({ entryMode: "LIVE", matchedWorkoutId: null }),
          expect.objectContaining({ entryMode: "MANUAL_RETROSPECTIVE", trainingLocalDate: { gte: "2026-03-01", lte: "2026-03-31" } }),
        ]),
      }),
      select: { entryMode: true, trainingLocalDate: true, webStartedAt: true },
    }));
    expect(client.modelEpisode.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { profileId: 12 },
      select: { startDate: true, timezone: true, active: true },
    }));
  });
});

describe("TrainingDayFactRepository.listChartFacts", () => {
  it("preserves canonical duration and unknown-event values using small selects", async () => {
    const date = "2026-03-02";
    const client = {
      workout: { findMany: vi.fn().mockResolvedValue([
        { id: 1, sourceIdentity: "same", startAt: new Date(`${date}T10:00:00.000Z`), endAt: new Date(`${date}T10:30:00.000Z`), durationMinutes: null, hiddenFromHistory: false, matchedDiarySession: null },
        { id: 2, sourceIdentity: "same", startAt: new Date(`${date}T11:00:00.000Z`), endAt: null, durationMinutes: null, hiddenFromHistory: true, matchedDiarySession: null },
        { id: 3, sourceIdentity: "unknown-duration", startAt: new Date(`${date}T12:00:00.000Z`), endAt: null, durationMinutes: null, hiddenFromHistory: false, matchedDiarySession: null },
      ]) },
      strengthDiarySession: { findMany: vi.fn().mockResolvedValue([
        { webStartedAt: new Date(`${date}T14:00:00.000Z`), webEndedAt: new Date(`${date}T14:45:00.000Z`) },
      ]) },
      modelEpisode: { findMany: vi.fn().mockResolvedValue([]) },
    } as unknown as PrismaClient;

    const facts = await new TrainingDayFactRepository(12, client).listChartFacts({ from: date, to: date });
    expect(facts).toEqual([{ date, eventCount: 3, durationMinutes: null }]);
    expect(client.workout.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: {
        id: true, sourceIdentity: true, startAt: true, endAt: true, durationMinutes: true,
        hiddenFromHistory: true, matchedDiarySession: { select: { id: true } },
      },
    }));
    expect(client.strengthDiarySession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: { webStartedAt: true, webEndedAt: true },
    }));
  });
});
