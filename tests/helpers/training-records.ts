import { Prisma } from "@prisma/client";
import { vi } from "vitest";
import type { SessionDetailRecord } from "@/modules/training/session-records";

/** Invented training rows and a stand-in for the database, for tests of the training repositories. */

type SetRow = SessionDetailRecord["exercises"][number]["sets"][number];
type ExerciseRow = SessionDetailRecord["exercises"][number];
export const at = (time: string) => new Date(`2026-10-12T${time}:00.000Z`);

export function setRow(overrides: Partial<Omit<SetRow, "weightKg" | "bandNominalResistanceKg">> & { weightKg?: number | null; bandNominalResistanceKg?: number | null } = {}): SetRow {
  const decimal = (value: number | null | undefined) => value == null ? null : new Prisma.Decimal(value);
  return {
    id: 501, sessionExerciseId: 31, setNumber: 1, reps: 10, rir: null, restBeforeSeconds: null, comment: null,
    completedAt: at("08:10"), createdAt: at("08:10"), updatedAt: at("08:10"), loadAccountingOverride: null,
    ...overrides, weightKg: decimal(overrides.weightKg === undefined ? 20 : overrides.weightKg), bandNominalResistanceKg: decimal(overrides.bandNominalResistanceKg),
  };
}

export function exerciseRow(overrides: Partial<ExerciseRow> = {}): ExerciseRow {
  return {
    id: 31, sourceExerciseCatalogId: 7, snapshotExerciseName: "Жим гантелей сидячи", sortOrder: 0, plannedSets: 3, plannedRepsMin: null, plannedRepsMax: null, plannedRir: null,
    resistanceType: "EXTERNAL_WEIGHT", origin: "PLANNED", muscleMappingSnapshot: null, loadAccountingConfigSnapshot: null,
    sourceExerciseCatalog: { stableKey: "seated_dumbbell_press" }, sets: [setRow()], ...overrides,
  };
}

export function sessionRow(overrides: Partial<SessionDetailRecord> = {}): SessionDetailRecord {
  return {
    id: 12, profileId: 7, status: "COMPLETED", entryMode: "LIVE", trainingLocalDate: null, revision: 3, accountingInputRevision: 2,
    effectiveAccountingAt: at("08:00"), accountingTimeZone: "UTC", accountingTimeZoneProvenance: "client-session", currentSnapshotRevision: null,
    programId: 4, programVersionId: 40, sessionIntent: null, trainingBlockLabel: null, trainingWeekNumber: null,
    webStartedAt: at("08:00"), webEndedAt: at("09:00"), matchStatus: "PENDING", matchMethod: null, matchedAt: null, matchedWorkoutId: null,
    createdAt: at("08:00"), updatedAt: at("09:00"), program: { id: 4, name: "Верх" }, profile: { autoAdvanceExercises: true }, programVersion: { id: 40, versionNumber: 2 },
    matchedWorkout: null, currentAccountingSnapshot: null, accountingOperations: [], exercises: [exerciseRow()], ...overrides,
  };
}

export function workoutRow(overrides: Partial<NonNullable<SessionDetailRecord["matchedWorkout"]>> = {}): NonNullable<SessionDetailRecord["matchedWorkout"]> {
  return {
    id: 45, type: "Traditional Strength Training", startAt: at("08:05"), endAt: at("09:05"), durationMinutes: 60, activeEnergyKcal: 200, manualActiveEnergyKcal: null,
    sourceIdentity: "garmin:45", updatedAt: at("10:00"), externalId: "45", dailyHealthData: { date: "2026-10-12", weightKg: null }, ...overrides,
  };
}

const answers: Record<string, () => unknown> = {
  findMany: () => [], findFirst: () => null, findUnique: () => null, count: () => 0, aggregate: () => ({ _max: {} }), create: () => ({ id: 900 }), createMany: () => ({ count: 1 }),
  update: () => ({ revision: 4, accountingInputRevision: 3 }), updateMany: () => ({ count: 1 }), delete: () => ({}), deleteMany: () => ({ count: 1 }), upsert: () => ({}),
};

type Call = ReturnType<typeof vi.fn>;
export type FakeDatabase = Record<string, Record<string, Call>> & { $transaction: Call; $queryRaw: Call };

/** Every table answers "nothing there" unless a test gives its own answer; each call is recorded. */
export function fakeDatabase(given: Record<string, Record<string, unknown>> = {}): FakeDatabase {
  const tables = new Map<string, unknown>();
  const table = (name: string) => new Proxy({} as Record<string, Call>, {
    get(calls, method: string) {
      const own = given[name]?.[method];
      return calls[method] ??= vi.fn(async (...args: unknown[]) => typeof own === "function" ? own(...args) : own !== undefined ? own : answers[method]?.());
    },
  });
  const db: FakeDatabase = new Proxy({} as FakeDatabase, {
    get(_, name: string) {
      if (!tables.has(name)) tables.set(name, name === "$transaction" ? vi.fn((work: (tx: unknown) => unknown) => work(db)) : name === "$queryRaw" ? vi.fn(async () => []) : table(name));
      return tables.get(name);
    },
  });
  return db;
}
