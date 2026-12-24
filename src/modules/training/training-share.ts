import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { setExecutionOverrideReadSchema, signedAssistanceForUi } from "./load-accounting-v1";
import type { ResistanceType } from "./training.constants";

/**
 * The part of a training diary a person shares with their trainer: what was done, without anything derived from body
 * weight (load accounting, energy) and without device data. Read-only shapes and pure mapping; no I/O and no clock.
 */
export type SharedTrainingSet = {
  setNumber: number;
  reps: number;
  /** Null means not reported, never RIR 0. */
  rir: number | null;
  comment: string | null;
  /** The load written for the exercise type; each is null when it does not apply or was not recorded. */
  weightKg: number | null;
  bandResistanceKg: number | null;
  additionalLoadKg: number | null;
  /** Negative kilograms of help, as the diary shows it. */
  assistanceKg: number | null;
};

export type SharedTrainingExercise = {
  id: number;
  name: string;
  stableKey: string | null;
  resistanceType: ResistanceType;
  plannedSets: number;
  plannedRepsMin: number | null;
  plannedRepsMax: number | null;
  plannedRir: number | null;
  sets: SharedTrainingSet[];
};

export type SharedTrainingSession = {
  id: number;
  /** Calendar date in the diary time zone. */
  date: string;
  /** Null for a session recorded by date only. */
  startAt: string | null;
  durationMinutes: number | null;
  /** Null for a free workout without a program. */
  programName: string | null;
  exercises: SharedTrainingExercise[];
};

export type SharedStepperWorkout = { id: number; date: string; startAt: string; durationMinutes: number | null; steps: number | null };

export type SharedTraining = { sessions: SharedTrainingSession[]; steppers: SharedStepperWorkout[] };

/** A stored decimal, without a Prisma dependency in this file. */
type DecimalValue = { toNumber(): number };

type SessionWhen = { trainingLocalDate: string | null; webStartedAt: Date | null; matchedWorkout: { startAt: Date } | null };

export type SharedSessionRow = SessionWhen & {
  id: number;
  webEndedAt: Date | null;
  matchedWorkout: { startAt: Date; durationMinutes: number | null } | null;
  program: { name: string } | null;
  exercises: Array<{
    id: number;
    snapshotExerciseName: string;
    resistanceType: string;
    plannedSets: number;
    plannedRepsMin: number | null;
    plannedRepsMax: number | null;
    plannedRir: number | null;
    sourceExerciseCatalog: { stableKey: string | null } | null;
    sets: Array<{
      setNumber: number;
      reps: number;
      weightKg: DecimalValue | null;
      bandNominalResistanceKg: DecimalValue | null;
      rir: number | null;
      comment: string | null;
      loadAccountingOverride: unknown;
    }>;
  }>;
};

const localDate = (instant: Date) => instantToLocalDateTime(instant, DEFAULT_TIME_ZONE).date;

/** The day a session belongs to, by the training calendar's rule: the entered date, else the device start, else the live start. */
export function sharedSessionDate(row: SessionWhen): string | null {
  if (row.trainingLocalDate) return row.trainingLocalDate;
  const instant = row.matchedWorkout?.startAt ?? row.webStartedAt;
  return instant ? localDate(instant) : null;
}

function sessionMinutes(row: SharedSessionRow): number | null {
  if (row.matchedWorkout?.durationMinutes != null) return Math.round(row.matchedWorkout.durationMinutes);
  if (!row.webStartedAt || !row.webEndedAt || row.trainingLocalDate) return null;
  const minutes = Math.round((row.webEndedAt.getTime() - row.webStartedAt.getTime()) / 60_000);
  return minutes >= 0 ? minutes : null;
}

export function toSharedSession(row: SharedSessionRow): SharedTrainingSession | null {
  const date = sharedSessionDate(row);
  if (date === null) return null;
  const startAt = row.trainingLocalDate ? null : row.matchedWorkout?.startAt ?? row.webStartedAt;
  return {
    id: row.id,
    date,
    startAt: startAt?.toISOString() ?? null,
    durationMinutes: sessionMinutes(row),
    programName: row.program?.name ?? null,
    exercises: row.exercises.map((exercise) => ({
      id: exercise.id,
      name: exercise.snapshotExerciseName,
      stableKey: exercise.sourceExerciseCatalog?.stableKey ?? null,
      resistanceType: exercise.resistanceType as ResistanceType,
      plannedSets: exercise.plannedSets,
      plannedRepsMin: exercise.plannedRepsMin,
      plannedRepsMax: exercise.plannedRepsMax,
      plannedRir: exercise.plannedRir,
      sets: exercise.sets.map((set) => {
        // Only the two values the diary itself shows are read from the stored execution details.
        const override = setExecutionOverrideReadSchema.safeParse(set.loadAccountingOverride);
        return {
          setNumber: set.setNumber,
          reps: set.reps,
          rir: set.rir,
          comment: set.comment,
          weightKg: set.weightKg?.toNumber() ?? null,
          bandResistanceKg: set.bandNominalResistanceKg?.toNumber() ?? null,
          additionalLoadKg: override.success ? override.data.additionalLoadKg ?? null : null,
          assistanceKg: signedAssistanceForUi(set.loadAccountingOverride) ?? null,
        };
      }),
    })),
  };
}

export function toSharedStepper(row: { id: number; startAt: Date; durationMinutes: number | null; manualStepCount: number | null }): SharedStepperWorkout {
  return {
    id: row.id,
    date: localDate(row.startAt),
    startAt: row.startAt.toISOString(),
    durationMinutes: row.durationMinutes === null ? null : Math.round(row.durationMinutes),
    steps: row.manualStepCount,
  };
}
