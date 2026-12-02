export type SessionPaceSet = {
  id: number;
  completedAt: string | null;
};

export type SessionPaceSummary = {
  firstHalfMeanSeconds: number;
  firstHalfIntervalCount: number;
  secondHalfMeanSeconds: number;
  secondHalfIntervalCount: number;
};

/**
 * Derives training pace from adjacent live-set completion timestamps.
 * Intervals may include rest and logging delay; they are not set durations.
 */
export function summarizeLiveSessionPace(sets: readonly SessionPaceSet[]): SessionPaceSummary | null {
  const completed = sets.flatMap((set) => {
    if (set.completedAt === null) return [];
    const time = Date.parse(set.completedAt);
    return Number.isFinite(time) ? [{ id: set.id, time }] : [];
  }).sort((left, right) => left.time - right.time || left.id - right.id);

  const intervals = completed.slice(1).flatMap((set, index) => {
    const seconds = (set.time - completed[index]!.time) / 1_000;
    return seconds > 0 ? [seconds] : [];
  });
  if (intervals.length < 2) return null;

  const firstHalfLength = Math.ceil(intervals.length / 2);
  const firstHalf = intervals.slice(0, firstHalfLength);
  const secondHalf = intervals.slice(firstHalfLength);

  return {
    firstHalfMeanSeconds: firstHalf.reduce((sum, value) => sum + value, 0) / firstHalf.length,
    firstHalfIntervalCount: firstHalf.length,
    secondHalfMeanSeconds: secondHalf.reduce((sum, value) => sum + value, 0) / secondHalf.length,
    secondHalfIntervalCount: secondHalf.length,
  };
}
