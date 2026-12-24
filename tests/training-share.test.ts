import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { TrainingShareRepository } from "@/modules/training/training-share.repository";
import { TrainingShareService } from "@/modules/training/training-share.service";
import { sharedSessionDate, toSharedSession, toSharedStepper, type SharedSessionRow } from "@/modules/training/training-share";

const kg = (value: number) => ({ toNumber: () => value });
const at = (iso: string) => new Date(iso);
const set = (over: object = {}) => ({ setNumber: 1, reps: 8, weightKg: null, bandNominalResistanceKg: null, rir: null, comment: null, loadAccountingOverride: null, ...over });
const exercise = (resistanceType: string, sets: object[]) => ({
  id: 7, snapshotExerciseName: "Жим лежачи", resistanceType, plannedSets: 3, plannedRepsMin: 6, plannedRepsMax: 8, plannedRir: 2,
  sourceExerciseCatalog: { stableKey: "bench_press" }, sets,
});
const row = (over: object = {}) => ({
  id: 1, trainingLocalDate: null, webStartedAt: at("2026-12-20T17:00:00Z"), webEndedAt: at("2026-12-20T18:04:40Z"), matchedWorkout: null,
  program: { name: "А" }, exercises: [], ...over,
}) as SharedSessionRow;

describe("shared training", () => {
  it("puts a session on the day the training calendar shows", () => {
    // Late evening UTC is already the next day in the diary time zone.
    expect(sharedSessionDate(row({ webStartedAt: at("2026-12-20T23:30:00Z") }))).toBe("2026-12-21");
    expect(sharedSessionDate(row({ matchedWorkout: { startAt: at("2026-12-19T10:00:00Z") } }))).toBe("2026-12-19");
    expect(sharedSessionDate(row({ trainingLocalDate: "2026-11-02" }))).toBe("2026-11-02");
    expect(sharedSessionDate(row({ webStartedAt: null }))).toBeNull();
    expect(toSharedSession(row({ webStartedAt: null }))).toBeNull();
  });
  it("takes the duration from the device, else from the live session, and never invents it", () => {
    expect(toSharedSession(row())!.durationMinutes).toBe(65);
    expect(toSharedSession(row({ matchedWorkout: { startAt: at("2026-12-20T17:00:00Z"), durationMinutes: 58.6 } }))!.durationMinutes).toBe(59);
    expect(toSharedSession(row({ webEndedAt: null }))!.durationMinutes).toBeNull();
    expect(toSharedSession(row({ webEndedAt: at("2026-12-20T16:00:00Z") }))!.durationMinutes).toBeNull();
    expect(toSharedSession(row({ trainingLocalDate: "2026-12-20" }))).toMatchObject({ startAt: null, durationMinutes: null });
  });
  it("shares the written load and nothing calculated from body weight", () => {
    const shared = toSharedSession(row({ program: null, exercises: [
      exercise("EXTERNAL_WEIGHT", [set({ weightKg: kg(62.5), rir: 0, comment: "легко" })]),
      exercise("RESISTANCE_BAND", [set({ bandNominalResistanceKg: kg(15) })]),
      exercise("BODYWEIGHT", [set({ loadAccountingOverride: { additionalLoadKg: 5 } })]),
      exercise("ASSISTANCE", [set({ loadAccountingOverride: { assistanceLoadKg: 20 } }), set({ setNumber: 2 })]),
    ] }))!;
    expect(shared.programName).toBeNull();
    const empty = { weightKg: null, bandResistanceKg: null, additionalLoadKg: null, assistanceKg: null };
    expect(shared.exercises.map((item) => item.sets)).toEqual([
      [{ setNumber: 1, reps: 8, rir: 0, comment: "легко", ...empty, weightKg: 62.5 }],
      [{ setNumber: 1, reps: 8, rir: null, comment: null, ...empty, bandResistanceKg: 15 }],
      [{ setNumber: 1, reps: 8, rir: null, comment: null, ...empty, additionalLoadKg: 5 }],
      [{ setNumber: 1, reps: 8, rir: null, comment: null, ...empty, assistanceKg: -20 }, { setNumber: 2, reps: 8, rir: null, comment: null, ...empty }],
    ]);
    expect(shared.exercises[0]).toMatchObject({ name: "Жим лежачи", stableKey: "bench_press", plannedSets: 3, plannedRepsMin: 6, plannedRepsMax: 8, plannedRir: 2 });
  });
  it("shares time, duration and steps of a stepper workout", () => {
    expect(toSharedStepper({ id: 3, startAt: at("2026-12-20T07:00:00Z"), durationMinutes: 30.4, manualStepCount: null }))
      .toEqual({ id: 3, date: "2026-12-20", startAt: "2026-12-20T07:00:00.000Z", durationMinutes: 30, steps: null });
    expect(toSharedStepper({ id: 3, startAt: at("2026-12-20T07:00:00Z"), durationMinutes: null, manualStepCount: 900 })).toMatchObject({ durationMinutes: null, steps: 900 });
  });
});

describe("shared training service", () => {
  const range = { from: "2026-12-01", to: "2026-12-31" };
  it("orders workouts newest first and lists the day of each", async () => {
    const repository = {
      sessions: vi.fn().mockResolvedValue([row({ id: 1 }), row({ id: 2, trainingLocalDate: "2026-12-22" }), row({ id: 3 }), row({ id: 4, webStartedAt: null })]),
      steppers: vi.fn().mockResolvedValue([{ id: 8, startAt: at("2026-12-02T08:00:00Z"), durationMinutes: 20, manualStepCount: 5 }, { id: 9, startAt: at("2026-12-03T08:00:00Z"), durationMinutes: 20, manualStepCount: 5 }]),
      moments: vi.fn().mockResolvedValue({ sessions: [row(), row({ webStartedAt: null })], steppers: [{ startAt: at("2026-12-02T08:00:00Z") }] }),
    };
    const service = new TrainingShareService(repository as never);
    const shared = await service.training(5, range);
    expect(shared.sessions.map((item) => item.id)).toEqual([2, 3, 1]);
    expect(shared.steppers.map((item) => item.id)).toEqual([9, 8]);
    expect(await service.workoutDates(5, range)).toEqual(["2026-12-02", "2026-12-20"]);
    expect(repository.sessions).toHaveBeenCalledWith(5, range);
  });
  it("asks the database only for finished sessions of that profile and range, without body or energy columns", async () => {
    const client = { strengthDiarySession: { findMany: vi.fn().mockResolvedValue([]) }, workout: { findMany: vi.fn().mockResolvedValue([]) } };
    const repository = new TrainingShareRepository(client as never);
    await repository.sessions(5, range);
    await repository.steppers(5, range);
    await repository.moments(5, range);
    for (const [query] of client.strengthDiarySession.findMany.mock.calls) expect(query.where).toMatchObject({ profileId: 5, status: "COMPLETED" });
    for (const [query] of client.workout.findMany.mock.calls) expect(query.where).toMatchObject({ profileId: 5, hiddenFromHistory: false });
    const selects = JSON.stringify([...client.strengthDiarySession.findMany.mock.calls, ...client.workout.findMany.mock.calls].map(([query]) => query.select));
    expect(selects).not.toMatch(/bodyweight|bodyMass|energy|snapshotRevision|dailyHealthData|heart/i);
  });
});
