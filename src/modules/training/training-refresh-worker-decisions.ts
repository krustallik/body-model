import { addCalendarDays } from "@/modules/model-episodes/model-calendar";

export type TrainingRefreshDecisionSourceChange = Readonly<{
  operationKind: string;
  affectedSessionIds: readonly number[];
  affectedWorkoutIds?: readonly number[];
  publicationBlockSourceKeys: readonly string[];
  oldModelDates: readonly string[];
  newModelDates: readonly string[];
  oldEventInstants: unknown;
  newEventInstants: unknown;
  schemaVersion: number;
  evidenceComplete: boolean;
}>;

export type TrainingRefreshCandidateScope = Readonly<{
  strengthSessionIds: number[];
  workoutIds: number[];
}>;

export type TrainingRefreshDerivedInputs = Readonly<{
  affectedSessionIds: number[];
  affectedWorkoutIds: number[];
  candidateScope: TrainingRefreshCandidateScope | undefined;
  publicationBlockSourceKeys: string[];
  stepperPublicationBlockSourceKeys: string[];
  stepperSourceDates: string[];
  healthWeightSourceDates: string[];
}>;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function dateList(changes: readonly Pick<TrainingRefreshDecisionSourceChange, "oldModelDates" | "newModelDates">[]): string[] {
  const values = changes.flatMap((change) => [...change.oldModelDates, ...change.newModelDates]);
  return [...new Set(values.filter((date) => ISO_DATE_PATTERN.test(date)))].sort();
}

export function instantsFromJson(value: unknown): Date[] {
  const candidates = Array.isArray(value) ? value : value === null ? [] : [value];
  return candidates.flatMap((candidate) => {
    if (typeof candidate !== "string") return [];
    const instant = new Date(candidate);
    return Number.isFinite(instant.getTime()) ? [instant] : [];
  });
}

export function uniqueIntegers(values: readonly number[]): number[] {
  return [...new Set(values.filter((value) => Number.isSafeInteger(value) && value > 0))].sort((a, b) => a - b);
}

export function enumerateDates(fromDate: string, toDate: string): string[] {
  const dates: string[] = [];
  for (let date = fromDate; date <= toDate; date = addCalendarDays(date, 1)) dates.push(date);
  return dates;
}

export function deriveTrainingRefreshInputs(input: {
  sourceChanges: readonly TrainingRefreshDecisionSourceChange[];
  affectedSessionIds: readonly number[];
  manualRecalculation: boolean;
}): TrainingRefreshDerivedInputs {
  const { sourceChanges } = input;
  const affectedSessionIds = uniqueIntegers([
    ...input.affectedSessionIds,
    ...sourceChanges.flatMap((change) => change.affectedSessionIds),
  ]);
  const affectedWorkoutIds = uniqueIntegers(sourceChanges.flatMap((change) => change.affectedWorkoutIds ?? []));
  const hasScopedEvidence = sourceChanges.length > 0
    || input.affectedSessionIds.length > 0
    || affectedWorkoutIds.length > 0;
  const candidateScope = !input.manualRecalculation && hasScopedEvidence && sourceChanges.every((change) =>
    change.affectedSessionIds.length > 0 || (change.affectedWorkoutIds?.length ?? 0) > 0)
    ? { strengthSessionIds: affectedSessionIds, workoutIds: affectedWorkoutIds }
    : undefined;
  const publicationBlockSourceKeys = [...new Set(sourceChanges.flatMap((change) => change.publicationBlockSourceKeys))].sort();
  const stepperChanges = sourceChanges.filter((change) => change.operationKind.startsWith("stepper_workout_"));
  const stepperPublicationBlockSourceKeys = [...new Set(stepperChanges.flatMap((change) => change.publicationBlockSourceKeys))].sort();
  const stepperSourceDates = [...new Set(stepperChanges.flatMap((change) => [
    ...change.oldModelDates,
    ...change.newModelDates,
  ]).filter((date) => ISO_DATE_PATTERN.test(date)))].sort();
  const healthWeightSourceDates = dateList(sourceChanges.filter((change) =>
    change.operationKind === "health_weight_accounting_refresh"));

  return {
    affectedSessionIds,
    affectedWorkoutIds,
    candidateScope,
    publicationBlockSourceKeys,
    stepperPublicationBlockSourceKeys,
    stepperSourceDates,
    healthWeightSourceDates,
  };
}

export function hasCompleteSupportedTrainingRefreshEvidence(
  sourceChanges: readonly Pick<TrainingRefreshDecisionSourceChange, "schemaVersion" | "evidenceComplete">[],
): boolean {
  return sourceChanges.every((change) => change.schemaVersion === 1 && change.evidenceComplete);
}

/** Attempts that retry the full period before the model is rebuilt without its newest days. */
export const TRAINING_REFRESH_FULL_PERIOD_ATTEMPTS = 2;
/** Matches the soft-stale window: a model this far behind is still shown, with a warning. */
export const TRAINING_REFRESH_MAX_FALLBACK_DAYS = 7;

/** Newest days left out by the attempts that follow the full-period ones. */
const FALLBACK_DAYS = [1, 3, TRAINING_REFRESH_MAX_FALLBACK_DAYS] as const;
/**
 * After this many failures in a row the same work would only fail again, so it waits for the
 * next scheduled recalculation. A new change or the recalculation button starts it at once.
 */
export const TRAINING_REFRESH_ATTEMPTS_PER_SLOT = TRAINING_REFRESH_FULL_PERIOD_ATTEMPTS + FALLBACK_DAYS.length;

/**
 * How many of the newest days to leave out of a rebuild. Attempts 1 and 2 use the full
 * period, the later ones leave out 1, 3 and 7 days. A new generation, a manual
 * recalculation and every scheduled slot start again from attempt 1.
 */
export function trainingRefreshFallbackDays(attemptCount: number): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount <= TRAINING_REFRESH_FULL_PERIOD_ATTEMPTS) return 0;
  const step = Math.min(attemptCount - TRAINING_REFRESH_FULL_PERIOD_ATTEMPTS, FALLBACK_DAYS.length);
  return FALLBACK_DAYS[step - 1]!;
}

/**
 * The clock a rebuild uses to decide which days are complete. Moving it back by whole
 * days drops the newest days and any InBody report entered after the moved clock. Around
 * a daylight-saving change the result can be one day off, which is harmless for a fallback.
 */
export function trainingRefreshFallbackNow(now: Date, fallbackDays: number): Date | undefined {
  return fallbackDays > 0 ? new Date(now.getTime() - fallbackDays * 86_400_000) : undefined;
}

export function retryDelaySeconds(attemptCount: number): number {
  return Math.min(3_600, 30 * (2 ** Math.min(attemptCount - 1, 7)));
}
