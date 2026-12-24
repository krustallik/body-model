import { DEFAULT_TIME_ZONE, localDateTimeToInstant } from "@/model/time-zone";

export type StrengthOccurrenceRow = {
  matchedWorkout?: { startAt: Date } | null;
  effectiveAccountingAt?: Date | null;
  webStartedAt?: Date | null;
  /** Set only for a workout entered by date, without a time. */
  trainingLocalDate?: string | null;
  createdAt: Date;
};

/**
 * The instant a diary workout counts from. A workout entered by date alone counts from
 * noon of that date, not from the moment it was typed in: noon stays on the same calendar
 * day in every nearby timezone.
 */
export function strengthOccurrenceInstant(row: StrengthOccurrenceRow): Date {
  const recorded = row.matchedWorkout?.startAt ?? row.effectiveAccountingAt ?? row.webStartedAt;
  if (recorded) return recorded;
  return row.trainingLocalDate
    ? localDateTimeToInstant(row.trainingLocalDate, "12:00", DEFAULT_TIME_ZONE)
    : row.createdAt;
}
