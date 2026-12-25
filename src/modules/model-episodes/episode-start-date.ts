import { missingPhysiologicalTransitionFields } from "@/model/physiological-simulator";
import { addCalendarDays } from "./model-calendar";
import type { HistoricalModelSources } from "./model-episode.types";
import { CURRENT_MODEL_VERSION } from "./model-version";
import { buildSimulationDays } from "./simulation-input-builder";

const START_WINDOW_DAYS = 7;

/**
 * The first day of a new model: the latest of the last seven completed days that the person has
 * recorded in full, or at least with walking. Starting on a day the phone has not synced yet would
 * leave nothing before it to fill the gap from, and the model would begin blocked.
 */
export function latestRecordedStartDate(input: {
  sources: HistoricalModelSources;
  latestCompletedDate: string;
  timeZone: string;
}): string {
  const days = buildSimulationDays({
    from: addCalendarDays(input.latestCompletedDate, -(START_WINDOW_DAYS - 1)),
    to: input.latestCompletedDate,
    sources: input.sources,
    baselineNutritionFallback: null,
    nutritionGapPolicy: { maxBridgeDays: 0 },
    modelVersion: CURRENT_MODEL_VERSION,
    timeZone: input.timeZone,
  }).map(({ input: day }) => ({
    date: day.date,
    complete: missingPhysiologicalTransitionFields(day, "hold-ecf").length === 0,
    walking: (day.outsideWorkWalkingDistanceKm ?? null) !== null,
  }));
  return (days.findLast(({ complete }) => complete) ?? days.findLast(({ walking }) => walking))?.date
    ?? input.latestCompletedDate;
}
