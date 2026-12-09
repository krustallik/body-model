import { missingPhysiologicalTransitionFields } from "@/model/physiological-simulator";
import { calendarDayIndex } from "./model-calendar";
import type {
  BuiltSimulationDay,
  UnknownIntervalWrite,
} from "./model-episode.types";

export type StateContinuityAnalysis = {
  resolvedDays: BuiltSimulationDay[];
  lastResolvedDate: string | null;
  unknownIntervals: UnknownIntervalWrite[];
  /**
   * InBody days whose inputs are missing. They are not simulated: the report
   * alone resets the state on that date, with glycogen carried from the last
   * resolved day.
   */
  anchorOnlyDays: BuiltSimulationDay[];
};

type MissingRun = {
  startIndex: number;
  endIndex: number;
  missingTransitionFields: string[];
};

function missingRuns(
  days: readonly BuiltSimulationDay[],
  missing: readonly (readonly string[])[],
): MissingRun[] {
  const runs: MissingRun[] = [];
  for (let index = 0; index < missing.length;) {
    if (missing[index].length === 0) {
      index += 1;
      continue;
    }
    const startIndex = index;
    const fields = new Set<string>();
    while (index < missing.length && missing[index].length > 0) {
      for (const field of missing[index]) fields.add(field);
      index += 1;
    }
    runs.push({
      startIndex,
      endIndex: index - 1,
      missingTransitionFields: [...fields].sort(),
    });
  }
  void days;
  return runs;
}

/**
 * Finds source-level unavailable transition runs. The deterministic state is
 * retained up to the first unresolved run; later days stay unknown until a
 * recovery closes that run.
 */
export function analyzeStateContinuity(
  days: readonly BuiltSimulationDay[],
  ecfPolicy: Parameters<typeof missingPhysiologicalTransitionFields>[1],
): StateContinuityAnalysis {
  return analyzeStateContinuityThroughInBody(days, ecfPolicy, new Set());
}

/**
 * Like {@link analyzeStateContinuity}, but a run that is followed by a dated
 * InBody report is closed by that report. The run's days stay unknown (no
 * nutrition or state is invented for them); the saved state is anchored on the
 * report day, and the simulation continues from there. A run is closed only
 * when a usable day (no missing transition fields) carries the anchor date.
 * Runs without such a day stay unresolved and block later days exactly as
 * before.
 */
export function analyzeStateContinuityThroughInBody(
  days: readonly BuiltSimulationDay[],
  ecfPolicy: Parameters<typeof missingPhysiologicalTransitionFields>[1],
  inBodyAnchorDates: ReadonlySet<string>,
): StateContinuityAnalysis {
  const missing = days.map(({ input }) => missingPhysiologicalTransitionFields(input, ecfPolicy));
  // An InBody day with missing inputs separates runs: it is never part of an unknown run.
  const anchorOnly = days.map(({ input }, index) => missing[index].length > 0 && inBodyAnchorDates.has(input.date));
  const effectiveMissing = missing.map((fields, index) => (anchorOnly[index] ? [] : fields));
  const runs = missingRuns(days, effectiveMissing);
  const resolvedDays: BuiltSimulationDay[] = [];
  const anchorOnlyDays: BuiltSimulationDay[] = [];
  const unknownIntervals: UnknownIntervalWrite[] = [];
  const nextRunStartAfter = (runIndex: number) => runs[runIndex + 1]?.startIndex ?? days.length;

  const anchorIndexAfter = (afterIndex: number): number => {
    if (inBodyAnchorDates.size === 0) return -1;
    for (let index = afterIndex + 1; index < days.length; index += 1) {
      if (effectiveMissing[index].length === 0 && inBodyAnchorDates.has(days[index].input.date)) return index;
    }
    return -1;
  };

  const intervalFor = (runIndex: number, recoveryRequired: boolean, anchorDate: string | null): UnknownIntervalWrite => {
    const run = runs[runIndex];
    const nextRunStart = nextRunStartAfter(runIndex);
    const postGapObservationDates = days
      .slice(run.endIndex + 1, nextRunStart)
      .filter(({ sourceQuality }) => sourceQuality.sourceObservationFields.length > 0)
      .map(({ input }) => input.date);
    const open = run.endIndex === days.length - 1;
    return {
      startDate: days[run.startIndex].input.date,
      lastUnknownDate: days[run.endIndex].input.date,
      endDate: open ? null : days[run.endIndex].input.date,
      anchorDate,
      firstPostGapObservationDate: postGapObservationDates[0] ?? null,
      postGapObservedDayCount: postGapObservationDates.length,
      postGapObservationDates,
      missingTransitionFields: run.missingTransitionFields,
      recoveryRequired,
    };
  };

  let index = 0;
  let runIndex = 0;
  let blockedAt: number | null = null;
  while (index < days.length) {
    if (anchorOnly[index]) {
      anchorOnlyDays.push({ ...days[index] });
      index += 1;
      continue;
    }
    if (effectiveMissing[index].length === 0) {
      resolvedDays.push({ ...days[index] });
      index += 1;
      continue;
    }
    // `index` starts the run at `runIndex`: runs are maximal and ordered.
    const anchorIndex = anchorIndexAfter(runs[runIndex].endIndex);
    if (anchorIndex === -1) {
      blockedAt = runIndex;
      break;
    }
    const anchorDate = resolvedDays.at(-1)?.input.date ?? null;
    unknownIntervals.push(intervalFor(runIndex, false, anchorDate));
    runIndex += 1;
    // Runs lying entirely before the anchor day are closed by the same report.
    while (runIndex < runs.length && runs[runIndex].startIndex < anchorIndex) {
      unknownIntervals.push(intervalFor(runIndex, false, anchorDate));
      runIndex += 1;
    }
    index = anchorIndex;
  }

  const lastResolvedDate = resolvedDays.at(-1)?.input.date ?? null;
  if (blockedAt !== null) {
    for (let unresolved = blockedAt; unresolved < runs.length; unresolved += 1) {
      unknownIntervals.push(intervalFor(unresolved, true, lastResolvedDate));
    }
  }
  return { resolvedDays, lastResolvedDate, unknownIntervals, anchorOnlyDays };
}

export function unknownIntervalDurationDays(interval: {
  startDate: string;
  lastUnknownDate: string;
}): number {
  return calendarDayIndex(interval.lastUnknownDate) - calendarDayIndex(interval.startDate) + 1;
}
