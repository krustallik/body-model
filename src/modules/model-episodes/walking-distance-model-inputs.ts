import { estimateWalkingDistanceKm } from "@/modules/days/walking-distance-estimate";

type DayWithDistance = { date: string; walkingDistanceKm: number | null };
type SnapshotWithDistance = { date: string; walkingDistanceKm: number | null };
type IntervalWithMetric = { date: string; metric: "steps" | "walking-distance-km" };

export type WalkingDistanceModelSettings = {
  /** The "walking distance" switch. Off: synced distance is ignored. */
  useMeasuredDistance: boolean;
  stepLengthCm: number | null;
};

export type WalkingDistanceModelContext = {
  settings: WalkingDistanceModelSettings;
  stepsByDate: ReadonlyMap<string, number | null>;
  /** Declared steps of manual stepper sessions done with a device worn, per date. */
  deviceWornStepperStepsByDate: ReadonlyMap<string, number>;
};

/**
 * Applies the walking-distance switch and the step-based estimate to the model's
 * normalized sources. With the switch on and no step length set this returns the
 * input untouched, so existing results do not move.
 */
export function applyWalkingDistanceToModelSources<
  TDay extends DayWithDistance,
  TSnapshot extends SnapshotWithDistance,
  TInterval extends IntervalWithMetric,
>(
  sources: { days: TDay[]; snapshots: TSnapshot[]; activityIntervals: TInterval[] },
  context: WalkingDistanceModelContext,
): { days: TDay[]; snapshots: TSnapshot[]; activityIntervals: TInterval[] } {
  const { settings } = context;
  if (settings.useMeasuredDistance && settings.stepLengthCm === null) return sources;

  const snapshots = settings.useMeasuredDistance
    ? sources.snapshots
    : sources.snapshots.map((snapshot) => (snapshot.walkingDistanceKm === null ? snapshot : { ...snapshot, walkingDistanceKm: null }));
  const activityIntervals = settings.useMeasuredDistance
    ? sources.activityIntervals
    : sources.activityIntervals.filter((interval) => interval.metric !== "walking-distance-km");

  const datesWithMeasuredDistance = new Set<string>();
  for (const snapshot of snapshots) if (snapshot.walkingDistanceKm !== null && snapshot.walkingDistanceKm > 0) datesWithMeasuredDistance.add(snapshot.date);
  for (const interval of activityIntervals) if (interval.metric === "walking-distance-km") datesWithMeasuredDistance.add(interval.date);

  const days = sources.days.map((day) => {
    const measured = settings.useMeasuredDistance ? day.walkingDistanceKm : null;
    if (measured !== null && measured > 0) return day;
    if (datesWithMeasuredDistance.has(day.date)) return measured === day.walkingDistanceKm ? day : { ...day, walkingDistanceKm: measured };
    const estimate = estimateWalkingDistanceKm({
      steps: context.stepsByDate.get(day.date),
      stepLengthCm: settings.stepLengthCm,
      deviceWornStepperSteps: context.deviceWornStepperStepsByDate.get(day.date) ?? 0,
    });
    const value = estimate ?? measured;
    return value === day.walkingDistanceKm ? day : { ...day, walkingDistanceKm: value };
  });
  return { days, snapshots, activityIntervals };
}

/** Declared steps of manual stepper sessions done with a calorie-counting device worn, per date. */
export function deviceWornStepperStepsByDate(
  workouts: ReadonlyArray<{ manualDeviceWorn: boolean | null; manualStepCount: number | null; dailyHealthData: { date: string } }>,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const workout of workouts) {
    if (workout.manualDeviceWorn !== true || workout.manualStepCount === null) continue;
    const date = workout.dailyHealthData.date;
    totals.set(date, (totals.get(date) ?? 0) + workout.manualStepCount);
  }
  return totals;
}

/**
 * Applies the switch and estimate to normalized day rows (which still carry steps)
 * and hands the days back without the steps column the model never read.
 */
export function withWalkingDistanceSettings<TDay extends DayWithDistance & { steps: number | null }, TSnapshot extends SnapshotWithDistance, TInterval extends IntervalWithMetric>(
  sources: { days: TDay[]; snapshots: TSnapshot[]; activityIntervals: TInterval[] },
  settings: { preferences: { walkingDistance: boolean; walkingSpeedSync?: boolean }; stepLengthCm: number | null },
  workouts: Parameters<typeof deviceWornStepperStepsByDate>[0],
) {
  const applied = applyWalkingDistanceToModelSources(sources, {
    settings: { useMeasuredDistance: settings.preferences.walkingDistance, stepLengthCm: settings.stepLengthCm },
    stepsByDate: new Map(sources.days.map((day) => [day.date, day.steps])),
    deviceWornStepperStepsByDate: deviceWornStepperStepsByDate(workouts),
  });
  // Speed off: the synced speed is ignored, and the model's own fallback (recent median or its conservative default) applies.
  const ignoreSpeed = settings.preferences.walkingSpeedSync === false;
  return { ...applied, days: applied.days.map((day) => { const rest = { ...day } as Partial<typeof day> & { averageWalkingSpeedKmh?: number | null }; delete rest.steps; if (ignoreSpeed && "averageWalkingSpeedKmh" in rest) rest.averageWalkingSpeedKmh = null; return rest as Omit<TDay, "steps">; }) };
}

/** One day's walking distance as the model should read it (switch off ignores the synced value; estimate fills a gap). */
export function modelWalkingDistanceKm(input: {
  measuredKm: number | null;
  steps: number | null;
  deviceWornStepperSteps: number;
  settings: { preferences: { walkingDistance: boolean }; stepLengthCm: number | null };
}): number | null {
  const measured = input.settings.preferences.walkingDistance ? input.measuredKm : null;
  if (measured !== null && measured > 0) return measured;
  return estimateWalkingDistanceKm({
    steps: input.steps,
    stepLengthCm: input.settings.stepLengthCm,
    deviceWornStepperSteps: input.deviceWornStepperSteps,
  }) ?? measured;
}
