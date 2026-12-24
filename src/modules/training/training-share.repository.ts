import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { localCalendarRangeInstants } from "@/modules/days/calendar-range";
import { STEPPER_TYPE } from "./stepper-workout.repository";
import { SESSION_STATUS } from "./training.constants";
import type { SharedSessionRow } from "./training-share";

type DateRange = { from: string; to: string };

// Narrow on purpose: no body mass, no load accounting, no energy, no device identity.
const sharedSessionSelect = {
  id: true,
  trainingLocalDate: true,
  webStartedAt: true,
  webEndedAt: true,
  matchedWorkout: { select: { startAt: true, durationMinutes: true } },
  program: { select: { name: true } },
  exercises: {
    orderBy: { sortOrder: "asc" as const },
    select: {
      id: true,
      snapshotExerciseName: true,
      resistanceType: true,
      plannedSets: true,
      plannedRepsMin: true,
      plannedRepsMax: true,
      plannedRir: true,
      sourceExerciseCatalog: { select: { stableKey: true } },
      sets: {
        orderBy: { setNumber: "asc" as const },
        select: { setNumber: true, reps: true, weightKg: true, bandNominalResistanceKg: true, rir: true, comment: true, loadAccountingOverride: true },
      },
    },
  },
} satisfies Prisma.StrengthDiarySessionSelect;

/** Finished sessions whose training-calendar day is inside the range. */
function sessionsIn(profileId: number, range: DateRange): Prisma.StrengthDiarySessionWhereInput {
  const instants = localCalendarRangeInstants(range);
  return {
    profileId,
    status: SESSION_STATUS.COMPLETED,
    OR: [
      { trainingLocalDate: { gte: range.from, lte: range.to } },
      { trainingLocalDate: null, matchedWorkout: { is: { startAt: instants } } },
      { trainingLocalDate: null, matchedWorkoutId: null, webStartedAt: instants },
    ],
  };
}

function steppersIn(profileId: number, range: DateRange): Prisma.WorkoutWhereInput {
  return {
    profileId,
    type: { equals: STEPPER_TYPE, mode: "insensitive" },
    hiddenFromHistory: false,
    startAt: localCalendarRangeInstants(range),
  };
}

export class TrainingShareRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  sessions(profileId: number, range: DateRange): Promise<SharedSessionRow[]> {
    return this.client.strengthDiarySession.findMany({ where: sessionsIn(profileId, range), orderBy: { id: "asc" }, select: sharedSessionSelect });
  }

  steppers(profileId: number, range: DateRange) {
    return this.client.workout.findMany({
      where: steppersIn(profileId, range),
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
      select: { id: true, startAt: true, durationMinutes: true, manualStepCount: true },
    });
  }

  /** Only what is needed to place each workout on a day, without exercises and sets. */
  async moments(profileId: number, range: DateRange) {
    const [sessions, steppers] = await Promise.all([
      this.client.strengthDiarySession.findMany({
        where: sessionsIn(profileId, range),
        select: { trainingLocalDate: true, webStartedAt: true, matchedWorkout: { select: { startAt: true } } },
      }),
      this.client.workout.findMany({ where: steppersIn(profileId, range), select: { startAt: true } }),
    ]);
    return { sessions, steppers };
  }
}

export const trainingShareRepository = new TrainingShareRepository();
