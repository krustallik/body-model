import { calendarDayIndex } from "./model-calendar";
import type { BuiltSimulationDay } from "./model-episode.types";

export const ACTIVITY_GAP_BRIDGE_V1 = "activity-gap-bridge-v1" as const;

export const ACTIVITY_GAP_POLICY_V1 = {
  maxBridgeDays: 7,
  localWindowDays: 7,
  maximumReferenceDaysPerSide: 3,
} as const;

/** Kept on a filled day so the estimate is never mistaken for a recorded walk. */
export type ActivityGapProvenanceV1 = {
  revision: typeof ACTIVITY_GAP_BRIDGE_V1;
  gapLength: number;
  referenceDates: string[];
  outsideWorkWalkingDistanceKm: number;
};

const walkOf = (day: BuiltSimulationDay): number | null => day.input.outsideWorkWalkingDistanceKm ?? null;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function referenceDays(days: readonly BuiltSimulationDay[], gapStart: number, gapEnd: number): BuiltSimulationDay[] {
  const startDay = calendarDayIndex(days[gapStart]!.input.date);
  const endDay = calendarDayIndex(days[gapEnd]!.input.date);
  const recorded = days.filter((day) => walkOf(day) !== null);
  const before = recorded.filter(({ input }) => {
    const distance = startDay - calendarDayIndex(input.date);
    return distance > 0 && distance <= ACTIVITY_GAP_POLICY_V1.localWindowDays;
  }).slice(-ACTIVITY_GAP_POLICY_V1.maximumReferenceDaysPerSide);
  const after = recorded.filter(({ input }) => {
    const distance = calendarDayIndex(input.date) - endDay;
    return distance > 0 && distance <= ACTIVITY_GAP_POLICY_V1.localWindowDays;
  }).slice(0, ACTIVITY_GAP_POLICY_V1.maximumReferenceDaysPerSide);
  return [...before, ...after];
}

/**
 * Fills days without a walking distance (the phone has not synced, or was not carried) with the
 * person's usual walk from the nearest recorded days, for gaps of up to a week. Longer gaps and gaps
 * without a recorded neighbour stay unknown. `days` are consecutive calendar days in order.
 * The day keeps its "missing-activity" quality, so it never becomes a forecast donor.
 */
export function bridgeActivityGapsV1(days: readonly BuiltSimulationDay[]): BuiltSimulationDay[] {
  const result = [...days];
  for (let index = 0; index < days.length; index += 1) {
    if (walkOf(days[index]!) !== null) continue;
    const gapStart = index;
    while (index + 1 < days.length && walkOf(days[index + 1]!) === null) index += 1;
    const gapLength = index - gapStart + 1;
    if (gapLength > ACTIVITY_GAP_POLICY_V1.maxBridgeDays) continue;
    const references = referenceDays(days, gapStart, index);
    if (references.length === 0) continue;
    const outsideWorkWalkingDistanceKm = median(references.map((day) => walkOf(day)!));
    for (let gapIndex = gapStart; gapIndex <= index; gapIndex += 1) {
      const day = days[gapIndex]!;
      const occupation = day.input.occupationalActivity;
      result[gapIndex] = {
        input: {
          ...day.input,
          outsideWorkWalkingDistanceKm,
          // No work interval means no work, the same as on a day that has a phone row.
          occupationalActivity: occupation.intervals === undefined && occupation.durationHours === null
            ? { ...occupation, durationHours: 0, intervals: [] }
            : occupation,
        },
        sourceQuality: {
          ...day.sourceQuality,
          activityGap: {
            revision: ACTIVITY_GAP_BRIDGE_V1,
            gapLength,
            referenceDates: references.map(({ input }) => input.date),
            outsideWorkWalkingDistanceKm,
          },
        },
      };
    }
  }
  return result;
}
