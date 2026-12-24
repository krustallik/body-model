import { selectPersistedEnergyResolutionV1 } from "@/model/activity/canonical-activity-policy-v1";
import type { ForecastWorkoutActivity, ForecastWorkoutEvent } from "./forecast-workout-scenario";
import type { ForecastBehaviorDay, ForecastScenario } from "./forecast.types";

type Classification = ForecastWorkoutEvent["classification"];
export type PersonalWorkoutRates = Partial<Record<Classification, number>>;

/** Fewer past workouts of a kind than this and the plan keeps the standard rule for it. */
const MIN_WORKOUTS_FOR_RATE = 3;

/** Active kcal per minute by workout kind, from the energy the history already resolved for this person. */
export function personalWorkoutRates(days: readonly ForecastBehaviorDay[]): PersonalWorkoutRates {
  const totals = new Map<Classification, { kcal: number; minutes: number; count: number }>();
  for (const event of days.flatMap((day) => day.workoutActivity?.events ?? [])) {
    if (!event.canonicalEnergyResolution || event.durationMinutes === null || !(event.durationMinutes > 0)) continue;
    const { selectedKcal } = selectPersistedEnergyResolutionV1({
      resolution: event.canonicalEnergyResolution, classification: event.classification,
    });
    if (selectedKcal === null || !(selectedKcal > 0)) continue;
    const total = totals.get(event.classification) ?? { kcal: 0, minutes: 0, count: 0 };
    totals.set(event.classification, {
      kcal: total.kcal + selectedKcal, minutes: total.minutes + event.durationMinutes, count: total.count + 1,
    });
  }
  return Object.fromEntries([...totals]
    .filter(([, total]) => total.count >= MIN_WORKOUTS_FOR_RATE)
    .map(([classification, total]) => [classification, total.kcal / total.minutes]));
}

/**
 * Planned workouts carry only minutes. A planned stepper workout then burned nothing
 * and a planned strength workout used a general formula, while the history counts both
 * from the person's own data. This gives planned minutes the person's own rate.
 */
export function withPersonalWorkoutRates(scenario: ForecastScenario, rates: PersonalWorkoutRates): ForecastScenario {
  if (scenario.mode === "recent-behavior" || Object.keys(rates).length === 0) return scenario;
  const activity = <T extends ForecastWorkoutActivity>(value: T): T => ({
    ...value,
    events: value.events.map((event) => {
      const rate = rates[event.classification];
      return rate === undefined || event.activeEnergyKcal !== null || !event.durationMinutes ? event : {
        ...event, activeEnergyKcal: rate * event.durationMinutes, energyProvenance: "personal-history-rate" as const,
      };
    }),
  });
  const day = <T extends Partial<ForecastBehaviorDay>>(value: T): T => (
    value.workoutActivity ? { ...value, workoutActivity: activity(value.workoutActivity) } : value
  );
  const { schedule } = scenario;
  return {
    ...scenario,
    schedule: {
      ...schedule,
      defaultDay: day(schedule.defaultDay),
      ...(schedule.byDate ? {
        byDate: Object.fromEntries(Object.entries(schedule.byDate).map(([date, value]) => [date, day(value)])),
      } : {}),
      ...(schedule.workoutsByWeekday ? {
        workoutsByWeekday: Object.fromEntries(
          Object.entries(schedule.workoutsByWeekday).map(([weekday, value]) => [weekday, activity(value)]),
        ),
      } : {}),
    },
  };
}
