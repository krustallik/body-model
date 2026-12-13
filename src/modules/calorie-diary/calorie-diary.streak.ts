import { addCalendarDays } from "@/modules/days/calendar-range";

// Consecutive days with at least one entry, counted back from today. A day with nothing logged yet does not
// break the run, so counting starts from yesterday until today has an entry.
export function currentStreak(loggedDates: readonly string[], today: string): number {
  const logged = new Set(loggedDates);
  let cursor = logged.has(today) ? today : addCalendarDays(today, -1);
  let streak = 0;
  while (logged.has(cursor)) {
    streak += 1;
    cursor = addCalendarDays(cursor, -1);
  }
  return streak;
}
