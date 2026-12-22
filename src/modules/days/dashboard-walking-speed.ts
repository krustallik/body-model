import { addCalendarDays } from "./calendar-range";

export type WalkingSpeedObservation = {
  date: string;
  averageWalkingSpeedKmh: number | null;
};

/**
 * Resolves the walking speed displayed on the Dashboard:
 * - Today's recorded speed when present;
 * - Otherwise the arithmetic mean of prior positive speeds ending yesterday,
 *   choosing a 30-day window once at least a month of history exists, else
 *   14 days once at least two weeks exist, else 7 days (widening only if the
 *   shorter window has no recorded speed).
 */
export function resolveDashboardWalkingSpeedKmh(input: {
  date: string;
  todaySpeedKmh: number | null;
  history: readonly WalkingSpeedObservation[];
  earliestRecordedDate?: string | null;
}): number | null {
  if (input.todaySpeedKmh !== null && Number.isFinite(input.todaySpeedKmh) && input.todaySpeedKmh > 0) {
    return input.todaySpeedKmh;
  }
  const yesterday = addCalendarDays(input.date, -1);
  const valid = input.history.filter(
    (row): row is { date: string; averageWalkingSpeedKmh: number } =>
      row.date <= yesterday
      && row.averageWalkingSpeedKmh !== null
      && Number.isFinite(row.averageWalkingSpeedKmh)
      && row.averageWalkingSpeedKmh > 0,
  );
  if (valid.length === 0) return null;

  const earliest = input.earliestRecordedDate
    ?? valid.reduce((min, row) => (row.date < min ? row.date : min), valid[0].date);
  const monthStart = addCalendarDays(input.date, -30);
  const twoWeekStart = addCalendarDays(input.date, -14);
  const weekStart = addCalendarDays(input.date, -7);

  const candidateStarts = earliest <= monthStart
    ? [monthStart]
    : earliest <= twoWeekStart
      ? [twoWeekStart, monthStart]
      : [weekStart, twoWeekStart, monthStart];

  for (const from of candidateStarts) {
    const inWindow = valid.filter((row) => row.date >= from && row.date <= yesterday);
    if (inWindow.length > 0) {
      const mean = inWindow.reduce((sum, row) => sum + row.averageWalkingSpeedKmh, 0) / inWindow.length;
      return Math.round(mean * 100) / 100;
    }
  }
  return null;
}
