// Pure description of which days the saved model covers and which of them the Diagnostics screen counts as current.
// Display only: it reads dates the status already holds and never decides what a value means.

export type ModelCoverage = {
  /** First day of the model episode. */
  startDate: string;
  /** Latest saved complete day, even while part of it waits for a recalculation. */
  savedThroughDate: string | null;
  /** Latest complete day before the first day that needs a recalculation: what this screen counts as current. */
  currentThroughDate: string | null;
  /** First day marked as needing a recalculation after new data arrived; null when everything saved is current. */
  staleFromDate: string | null;
  /** When the saved model last changed (ISO instant). */
  savedAt: string;
};

export type CoverageView = {
  savedDayCount: number;
  /** Saved days that are not yet current; 0 when none. */
  waitingDayCount: number;
  hasWaitingDays: boolean;
};

const DAY_MS = 86_400_000;

export function calendarDaysInclusive(from: string, to: string): number {
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  return Number.isFinite(span) && span > 0 ? span : 0;
}

export function describeCoverage(coverage: ModelCoverage): CoverageView {
  const saved = coverage.savedThroughDate;
  const savedDayCount = saved ? calendarDaysInclusive(coverage.startDate, saved) : 0;
  const waiting = saved && coverage.staleFromDate && coverage.staleFromDate <= saved
    ? calendarDaysInclusive(coverage.staleFromDate, saved)
    : 0;
  return { savedDayCount, waitingDayCount: waiting, hasWaitingDays: waiting > 0 };
}
