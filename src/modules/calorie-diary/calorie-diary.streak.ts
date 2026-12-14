import { addCalendarDays } from "@/modules/days/calendar-range";

// A streak survives up to two days without an entry. While the last entry is one or two days old the flame is
// "crying" (the streak is still alive but needs an entry today). When the last entry is three or more days old, two
// full days passed with nothing logged: the streak burns out and starts again from the next entry.
export const STREAK_MAX_IDLE_DAYS = 2;

export type StreakState =
  /** Nothing was ever logged. */
  | "none"
  /** There is an entry today. */
  | "lit"
  /** No entry today, but the streak is still alive (last entry one or two days ago). */
  | "crying"
  /** Two days or more passed with no entry: the streak burned out. */
  | "burnt";

export type StreakStatus = {
  /** Days with entries in the run that is still alive; 0 when none or burnt. */
  streak: number;
  state: StreakState;
  /** Days since the last entry on or before today (0 when logged today); null when nothing was logged. */
  daysSinceLastEntry: number | null;
};

export function streakStatus(loggedDates: readonly string[], today: string): StreakStatus {
  // Entries dated after today (a planned day) never count toward the streak.
  const logged = new Set(loggedDates.filter((date) => date <= today));
  if (logged.size === 0) return { streak: 0, state: "none", daysSinceLastEntry: null };

  let idle = 0;
  while (idle <= STREAK_MAX_IDLE_DAYS && !logged.has(addCalendarDays(today, -idle))) idle += 1;
  if (idle > STREAK_MAX_IDLE_DAYS) {
    const latest = [...logged].sort().at(-1) as string;
    return { streak: 0, state: "burnt", daysSinceLastEntry: daysBetween(latest, today) };
  }

  // Walk back from the last entry; one missed day between two entries does not break the run, two do.
  let cursor = addCalendarDays(today, -idle);
  let streak = 1;
  for (;;) {
    const previous = addCalendarDays(cursor, -1);
    const beforePrevious = addCalendarDays(cursor, -2);
    if (logged.has(previous)) cursor = previous;
    else if (logged.has(beforePrevious)) cursor = beforePrevious;
    else break;
    streak += 1;
  }
  return { streak, state: idle === 0 ? "lit" : "crying", daysSinceLastEntry: idle };
}

function daysBetween(from: string, to: string): number {
  const millis = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(millis / 86_400_000);
}

export function currentStreak(loggedDates: readonly string[], today: string): number {
  return streakStatus(loggedDates, today).streak;
}
