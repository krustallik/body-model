import type { HealthSyncPreferences } from "@/modules/profile/profile.preferences";

/**
 * A watch or phone counted roughly this share of the steps taken on a stepper,
 * so only this share is taken out of the day's steps when a device was worn.
 */
export const STEPPER_STEPS_COUNTED_BY_DEVICE = 0.8;

export type DistanceEstimateContext = {
  stepLengthCm: number | null;
  /** Declared stepper steps per date, only for sessions that were done with a device worn. */
  deviceWornStepperStepsByDate: ReadonlyMap<string, number>;
};

export const NO_DISTANCE_ESTIMATE: DistanceEstimateContext = {
  stepLengthCm: null,
  deviceWornStepperStepsByDate: new Map(),
};

/** Steps that are walking: the day's steps minus the share of device-counted stepper steps. */
export function walkingSteps(steps: number, deviceWornStepperSteps: number): number {
  return Math.max(0, steps - STEPPER_STEPS_COUNTED_BY_DEVICE * deviceWornStepperSteps);
}

/** Walking distance in km from steps and the person's step length; null when it cannot be estimated. */
export function estimateWalkingDistanceKm(input: {
  steps: number | null | undefined;
  stepLengthCm: number | null;
  deviceWornStepperSteps?: number;
}): number | null {
  const { steps, stepLengthCm } = input;
  if (steps === null || steps === undefined || !Number.isFinite(steps) || steps <= 0) return null;
  if (stepLengthCm === null || !Number.isFinite(stepLengthCm) || stepLengthCm <= 0) return null;
  const kilometres = (walkingSteps(steps, input.deviceWornStepperSteps ?? 0) * stepLengthCm) / 100_000;
  return Math.round(kilometres * 100) / 100;
}

type DistanceDay = {
  date: string;
  steps: number | null;
  walkingDistanceKm: number | null;
  walkingDistanceEstimated?: boolean;
};

/**
 * Fills a missing measured walking distance with the estimate and says so. A
 * measured value is never replaced, and an estimate is never presented as measured.
 */
export function withWalkingDistanceEstimate<T extends DistanceDay>(day: T, context: DistanceEstimateContext): T {
  if (day.walkingDistanceKm !== null && day.walkingDistanceKm > 0) return day;
  const estimate = estimateWalkingDistanceKm({
    steps: day.steps,
    stepLengthCm: context.stepLengthCm,
    deviceWornStepperSteps: context.deviceWornStepperStepsByDate.get(day.date) ?? 0,
  });
  if (estimate === null) return day;
  return { ...day, walkingDistanceKm: estimate, walkingDistanceEstimated: true };
}

export type DistanceEstimateSettings = { preferences: HealthSyncPreferences; stepLengthCm: number | null };

/** Builds the estimate context; the stepper lookup is skipped while there is no step length to estimate with. */
export async function loadDistanceEstimateContext(
  source: { deviceWornStepperStepsByDate(dates: readonly string[]): Promise<Map<string, number>> },
  settings: Pick<DistanceEstimateSettings, "stepLengthCm">,
  dates: readonly string[],
): Promise<DistanceEstimateContext> {
  if (settings.stepLengthCm === null) return NO_DISTANCE_ESTIMATE;
  return { stepLengthCm: settings.stepLengthCm, deviceWornStepperStepsByDate: await source.deviceWornStepperStepsByDate(dates) };
}
