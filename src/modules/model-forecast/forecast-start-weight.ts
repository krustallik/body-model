import { estimateMorningWeight, type MorningWeightState } from "@/model/morning-weight/morning-weight-state-v1";
import { missingPhysiologicalTransitionFields } from "@/model/physiological-simulator";
import { simulateWithInBodyAnchors, type InBodyStateAnchor } from "@/modules/model-episodes/episode-calculation";
import { calendarDayIndex } from "@/modules/model-episodes/model-calendar";
import type { BuiltSimulationDay, PersistedEpisode } from "@/modules/model-episodes/model-episode.types";

/**
 * Morning weight on `onDate` from the whole saved history: every weigh-in is
 * compared with the weight the model expected after the day before it. A weigh-in
 * after the last built day (usually today's) belongs in `laterWeighIns`.
 */
export function forecastStartWeight(input: {
  episode: Pick<PersistedEpisode, "initialState" | "simulatorParameters" | "ecfPolicy" | "personalOffsetKcalPerDay" | "activityCalibration">;
  days: readonly BuiltSimulationDay[];
  anchors: readonly InBodyStateAnchor[];
  laterWeighIns: readonly { date: string; weightKg: number | null }[];
  onDate: string;
}): MorningWeightState | null {
  const { episode } = input;
  const complete = input.days.filter((day) => (
    missingPhysiologicalTransitionFields(day.input, episode.ecfPolicy).length === 0
  ));
  const completeDates = new Set(complete.map((day) => day.input.date));
  const changeByDate = new Map(simulateWithInBodyAnchors({
    initialState: episode.initialState,
    parameters: episode.simulatorParameters,
    days: complete.map((day) => day.input),
    options: { ecfPolicy: episode.ecfPolicy },
    personalization: {
      personalOffsetKcalPerDay: episode.personalOffsetKcalPerDay,
      activityCalibration: episode.activityCalibration,
    },
    anchors: input.anchors,
    anchorOnlyDates: new Set(input.days.map((day) => day.input.date).filter((date) => !completeDates.has(date))),
  }).results.flatMap((result) => (result.status === "complete" ? [[
    result.date, result.calculations.predictedPhysiologicalWeightKg - result.calculations.startWeightKg,
  ] as const] : [])));
  const lastBuiltDate = input.days.at(-1)?.input.date ?? "";
  const usable = (weightKg: number | null | undefined) => (
    typeof weightKg === "number" && Number.isFinite(weightKg) && weightKg > 0 ? weightKg : null
  );
  return estimateMorningWeight({
    days: [
      // A day filled or fitted to the scale says nothing new about the level: its change and
      // food count as unknown, so the next weigh-ins move the level more.
      ...input.days.map(({ input: day, sourceQuality }) => ({
        day: calendarDayIndex(day.date),
        weightChangeKg: sourceQuality?.scaleFitGap ? null : changeByDate.get(day.date) ?? null,
        caloriesKcal: sourceQuality?.scaleFitGap ? null : day.caloriesKcal ?? null,
        morningWeightKg: usable(day.measuredWeightKg),
      })),
      ...input.laterWeighIns.filter(({ date }) => date > lastBuiltDate).map(({ date, weightKg }) => ({
        day: calendarDayIndex(date), weightChangeKg: null, caloriesKcal: null, morningWeightKg: usable(weightKg),
      })),
    ],
    onDay: calendarDayIndex(input.onDate),
    referenceCaloriesKcal: episode.simulatorParameters.baselineEnergyIntakeKcalPerDay,
    filter: episode.simulatorParameters.weightFilter,
  });
}
