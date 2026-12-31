import {
  missingPhysiologicalTransitionFields,
  simulateDays,
  type PhysiologicalSimulatorState,
} from "@/model/physiological-simulator";
import { estimateMorningWeight, type MorningWeightDay } from "@/model/morning-weight/morning-weight-state-v1";
import { INTAKE_MARK_SHARE_V1 } from "@/modules/nutrition-source/intake-mark";
import { calendarDayIndex } from "./model-calendar";
import type { BuiltSimulationDay, NutritionVector, PersistedEpisode } from "./model-episode.types";
import { usesLongGapBridge } from "./model-version";
import { uncalibratedOffsetKcalPerDay } from "./uncalibrated-offset";

export const SCALE_FIT_GAP_BRIDGE_V1 = "scale-fit-gap-bridge-v1" as const;

export const SCALE_FIT_GAP_POLICY_V1 = {
  maxGapDays: 30,
  /** Recorded days needed before a stretch; with fewer it stays as the short bridges left it. */
  minimumRecordedDaysBefore: 14,
  referenceDayCount: 28,
  fitWindowDays: 7,
  minimumWeighIns: 3,
  /** Prior spread of the unexplained intake of a one-day gap, as a share of its usual day. */
  priorSdShare: 0.6,
  minimumAdjustmentShare: -0.5,
  maximumAdjustmentShare: 2,
} as const;

/** Kept on every day whose food or movement this bridge filled or adjusted. */
export type ScaleFitGapProvenanceV1 = {
  revision: typeof SCALE_FIT_GAP_BRIDGE_V1;
  gapLength: number;
  /** Kilocalories the scale added to (or took from) this day; zero until there are enough weigh-ins. */
  adjustmentKcal: number;
  weighInCount: number;
  referenceDates: string[];
};

export type ScaleFitGapEpisode = Pick<PersistedEpisode,
  "modelVersion" | "initialState" | "simulatorParameters" | "ecfPolicy" | "personalOffsetKcalPerDay">
  & Partial<Pick<PersistedEpisode, "initializationDiagnostics">>;

const FIELDS = ["caloriesKcal", "proteinG", "fatG", "carbsG"] as const;
type Field = (typeof FIELDS)[number];

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const spread = (values: readonly number[]) => {
  const center = median(values);
  return median(values.map((value) => Math.abs(value - center)));
};

const known = (value: number | null | undefined): value is number => value !== null && value !== undefined;

const isRecordedFood = (day: BuiltSimulationDay) => day.sourceQuality.nutrition.source === "observed";

const caloriesUnknown = (day: BuiltSimulationDay) => day.sourceQuality.nutrition.imputedFields.includes("caloriesKcal");

function marker(input: Partial<ScaleFitGapProvenanceV1> & { gapLength: number }): ScaleFitGapProvenanceV1 {
  return {
    revision: SCALE_FIT_GAP_BRIDGE_V1, adjustmentKcal: 0, weighInCount: 0, referenceDates: [], ...input,
  };
}

type Reference = {
  food: NutritionVector;
  foodDays: readonly BuiltSimulationDay[];
  walkingKm: number | null;
  walkingSpeedKmh: number | null;
};

/** The person's usual day, from the newest recorded days before a stretch. */
function recentReference(previous: readonly BuiltSimulationDay[]): Reference | null {
  const foodDays = previous.filter(isRecordedFood).slice(-SCALE_FIT_GAP_POLICY_V1.referenceDayCount);
  if (foodDays.length === 0) return null;
  const walking = previous.filter((day) => known(day.input.outsideWorkWalkingDistanceKm)
      && day.sourceQuality.activityGap === undefined && day.sourceQuality.scaleFitGap === undefined)
    .slice(-SCALE_FIT_GAP_POLICY_V1.referenceDayCount);
  const speeds = walking.flatMap((day) => (known(day.input.averageWalkingSpeedKmh)
    ? [day.input.averageWalkingSpeedKmh] : []));
  return {
    food: Object.fromEntries(FIELDS.map((field) => [
      field, mean(foodDays.map((day) => day.input[field]!)),
    ])) as NutritionVector,
    foodDays,
    walkingKm: walking.length === 0 ? null
      : median(walking.map((day) => day.input.outsideWorkWalkingDistanceKm!)),
    walkingSpeedKmh: speeds.length === 0 ? null : median(speeds),
  };
}

/** Fills only what is unknown: recorded food, steps, training and work stay as they are. */
function fillDay(day: BuiltSimulationDay, reference: Reference, gapLength: number): BuiltSimulationDay {
  const input = { ...day.input };
  const unknown: Field[] = FIELDS.filter((field) => !known(input[field]));
  const referenceDates = reference.foodDays.map((item) => item.input.date);
  if (unknown.length > 0) {
    const scale = known(input.caloriesKcal) && reference.food.caloriesKcal > 0
      ? input.caloriesKcal / reference.food.caloriesKcal : 1;
    for (const field of unknown) input[field] = reference.food[field] * (field === "caloriesKcal" ? 1 : scale);
  }
  if (!known(input.outsideWorkWalkingDistanceKm)) input.outsideWorkWalkingDistanceKm = reference.walkingKm;
  if ((input.outsideWorkWalkingDistanceKm ?? 0) > 0 && !known(input.averageWalkingSpeedKmh)) {
    input.averageWalkingSpeedKmh = reference.walkingSpeedKmh;
  }
  if (!known(input.strengthTrainingMinutes)) input.strengthTrainingMinutes = 0;
  const occupation = input.occupationalActivity;
  if (occupation.intervals === undefined && !known(occupation.durationHours)) {
    input.occupationalActivity = { ...occupation, durationHours: 0, intervals: [] };
  }
  const calories = reference.foodDays.map((item) => item.input.caloriesKcal!);
  return {
    input,
    sourceQuality: {
      ...day.sourceQuality,
      ...(unknown.length === 0 ? {} : {
        nutrition: {
          source: "imputed-local" as const,
          method: "recent-mean-before-gap" as const,
          referenceDayCount: referenceDates.length,
          gapLength,
          referenceDates,
          observedFields: FIELDS.filter((field) => !unknown.includes(field)),
          imputedFields: unknown,
          referenceCaloriesMedian: median(calories),
          referenceCaloriesMad: spread(calories),
          referenceMacroMadG: {
            proteinG: spread(reference.foodDays.map((item) => item.input.proteinG!)),
            fatG: spread(reference.foodDays.map((item) => item.input.fatG!)),
            carbsG: spread(reference.foodDays.map((item) => item.input.carbsG!)),
          },
          dependency: "imputed-direct" as const,
        },
      }),
      scaleFitGap: marker({ gapLength, referenceDates }),
    },
  };
}

/** Stretches of up to a month with anything unknown get the usual day, so the model never stops there. */
function fillUnknownStretches(
  days: readonly BuiltSimulationDay[],
  ecfPolicy: ScaleFitGapEpisode["ecfPolicy"],
): BuiltSimulationDay[] {
  const result = [...days];
  const incomplete = (day: BuiltSimulationDay) => missingPhysiologicalTransitionFields(day.input, ecfPolicy).length > 0;
  let recordedBefore = 0;
  for (let start = 0; start < days.length; start += 1) {
    if (!incomplete(days[start]!)) {
      recordedBefore += 1;
      continue;
    }
    let end = start;
    while (end + 1 < days.length && incomplete(days[end + 1]!)) end += 1;
    const gapLength = end - start + 1;
    if (gapLength <= SCALE_FIT_GAP_POLICY_V1.maxGapDays
        && recordedBefore >= SCALE_FIT_GAP_POLICY_V1.minimumRecordedDaysBefore) {
      const reference = recentReference(result.slice(0, start));
      if (reference !== null) {
        for (let index = start; index <= end; index += 1) {
          const filled = fillDay(days[index]!, reference, gapLength);
          if (!incomplete(filled)) result[index] = filled;
        }
      }
    }
    start = end;
  }
  return result;
}

function scaled(day: BuiltSimulationDay, factor: number): BuiltSimulationDay {
  const input = { ...day.input };
  for (const field of day.sourceQuality.nutrition.imputedFields) {
    if (known(input[field])) input[field] = input[field] * factor;
  }
  return { ...day, input };
}

/** A mark applies only to a day with no food record at all. */
function applyIntakeMarks(days: readonly BuiltSimulationDay[]): BuiltSimulationDay[] {
  return days.map((day) => {
    const level = day.sourceQuality.intakeMark;
    const share = level === undefined ? 0 : INTAKE_MARK_SHARE_V1[level];
    const calories = day.input.caloriesKcal;
    if (share === 0 || !known(calories) || day.sourceQuality.nutrition.observedFields.length > 0) return day;
    const marked = scaled(day, 1 + share);
    const previous = day.sourceQuality.scaleFitGap;
    return {
      ...marked,
      sourceQuality: {
        ...marked.sourceQuality,
        scaleFitGap: marker({ ...previous, gapLength: previous?.gapLength ?? day.sourceQuality.nutrition.gapLength }),
      },
    };
  });
}

/** Gaussian elimination for the few weigh-ins after a gap; the matrix is positive definite. */
function solve(matrix: readonly (readonly number[])[], values: readonly number[]): number[] {
  const rows = matrix.map((row, index) => [...row, values[index]!]);
  for (let pivot = 0; pivot < rows.length; pivot += 1) {
    for (let other = 0; other < rows.length; other += 1) {
      if (other === pivot) continue;
      const factor = rows[other]![pivot]! / rows[pivot]![pivot]!;
      for (let column = pivot; column <= rows.length; column += 1) rows[other]![column]! -= factor * rows[pivot]![column]!;
    }
  }
  return rows.map((row, index) => row[rows.length]! / row[index]!);
}

/**
 * How many kilocalories a day the scale says were eaten above (or below) the filled food of one gap.
 * The same adjustment is applied to every day of the gap. Null without enough weigh-ins after it.
 */
function fitAdjustment(input: {
  gap: readonly BuiltSimulationDay[];
  after: readonly BuiltSimulationDay[];
  state: PhysiologicalSimulatorState;
  levelDays: readonly MorningWeightDay[];
  episode: ScaleFitGapEpisode;
}): { kcalPerDay: number; usualKcal: number; weighInCount: number } | null {
  const { gap, after, episode } = input;
  const parameters = episode.simulatorParameters;
  const weighIns = after.filter((day) => known(day.input.measuredWeightKg)).length;
  const usualKcal = mean(gap.map((day) => day.input.caloriesKcal!));
  if (weighIns < SCALE_FIT_GAP_POLICY_V1.minimumWeighIns || !(usualKcal > 0)) return null;
  const firstDay = calendarDayIndex(gap[0]!.input.date);
  const level = estimateMorningWeight({
    days: [...input.levelDays, {
      day: firstDay, weightChangeKg: null, caloriesKcal: null, morningWeightKg: gap[0]!.input.measuredWeightKg ?? null,
    }],
    onDay: firstDay,
    referenceCaloriesKcal: parameters.baselineEnergyIntakeKcalPerDay,
    filter: parameters.weightFilter,
  });
  if (level === null) return null;

  /** Modeled weight change from the first morning of the gap to each following morning. */
  const path = (factor: number): number[] | null => {
    const results = simulateDays({
      initialState: input.state,
      parameters,
      days: [...gap.map((day) => scaled(day, factor)), ...after].map((day) => day.input),
      options: { ecfPolicy: episode.ecfPolicy },
      personalization: { personalOffsetKcalPerDay: uncalibratedOffsetKcalPerDay(episode), activityCalibration: 1 },
    });
    const changes = [0];
    for (const result of results) {
      if (result.status !== "complete") return null;
      changes.push(changes.at(-1)!
        + result.calculations.predictedPhysiologicalWeightKg - result.calculations.startWeightKg);
    }
    return changes;
  };
  const probe = 0.2;
  const base = path(1);
  const higher = path(1 + probe);
  if (base === null || higher === null) return null;

  const lastGapKcal = gap.at(-1)!.input.caloriesKcal!;
  const innovations: number[] = [];
  const sensitivities: number[] = [];
  for (const [index, day] of after.entries()) {
    const reading = day.input.measuredWeightKg;
    if (!known(reading)) continue;
    const morning = gap.length + index;
    const eaten = index === 0 ? lastGapKcal : after[index - 1]!.input.caloriesKcal!;
    const predicted = level.levelKg + base[morning]!
      + level.gutKgPer1000Kcal * (eaten - level.referenceCaloriesKcal) / 1_000;
    innovations.push(reading - predicted);
    sensitivities.push((higher[morning]! - base[morning]!) / (probe * usualKcal)
      // The first morning after the gap also carries the last gap day's food in the gut.
      + (index === 0 ? level.gutKgPer1000Kcal * lastGapKcal / usualKcal / 1_000 : 0));
  }

  const priorVariance = (SCALE_FIT_GAP_POLICY_V1.priorSdShare * usualKcal) ** 2 / gap.length;
  const readingVariance = parameters.weightFilter.measurementNoiseVarianceKg2
    + 3 * parameters.weightFilter.processNoiseVarianceKg2PerDay;
  const covariance = sensitivities.map((left, row) => sensitivities.map((right, column) => (
    left * right * priorVariance + level.levelVarianceKg2 + (row === column ? readingVariance : 0)
  )));
  const weights = solve(covariance, innovations);
  const estimate = priorVariance * sensitivities.reduce((sum, value, index) => sum + value * weights[index]!, 0);
  return {
    kcalPerDay: Math.min(SCALE_FIT_GAP_POLICY_V1.maximumAdjustmentShare * usualKcal,
      Math.max(SCALE_FIT_GAP_POLICY_V1.minimumAdjustmentShare * usualKcal, estimate)),
    usualKcal,
    weighInCount: weighIns,
  };
}

/** Walks the history once and moves the food of each gap of up to a month towards what the scale shows. */
function fitFoodGaps(days: readonly BuiltSimulationDay[], episode: ScaleFitGapEpisode): BuiltSimulationDay[] {
  const result = [...days];
  const complete = (day: BuiltSimulationDay) => (
    missingPhysiologicalTransitionFields(day.input, episode.ecfPolicy).length === 0
  );
  const levelDays: MorningWeightDay[] = [];
  const personalization = {
    personalOffsetKcalPerDay: uncalibratedOffsetKcalPerDay(episode), activityCalibration: 1,
  };
  let state = episode.initialState;
  let recorded = 0;
  const advance = (day: BuiltSimulationDay) => {
    const [step] = complete(day) ? simulateDays({
      initialState: state,
      parameters: episode.simulatorParameters,
      days: [day.input],
      options: { ecfPolicy: episode.ecfPolicy },
      personalization,
    }) : [];
    if (step?.status === "complete") state = step.endState;
    // An estimated day says nothing about the level: its change and food stay unknown.
    const estimated = day.sourceQuality.scaleFitGap !== undefined;
    levelDays.push({
      day: calendarDayIndex(day.input.date),
      weightChangeKg: step?.status === "complete" && !estimated
        ? step.calculations.predictedPhysiologicalWeightKg - step.calculations.startWeightKg : null,
      caloriesKcal: estimated ? null : day.input.caloriesKcal ?? null,
      morningWeightKg: day.input.measuredWeightKg ?? null,
    });
    if (complete(day) && !estimated) recorded += 1;
  };

  for (let start = 0; start < result.length;) {
    if (!caloriesUnknown(result[start]!) || !complete(result[start]!)) {
      advance(result[start]!);
      start += 1;
      continue;
    }
    let end = start;
    while (end + 1 < result.length && caloriesUnknown(result[end + 1]!) && complete(result[end + 1]!)) end += 1;
    const gapLength = end - start + 1;
    const after: BuiltSimulationDay[] = [];
    for (let index = end + 1; index < result.length && after.length < SCALE_FIT_GAP_POLICY_V1.fitWindowDays; index += 1) {
      if (!complete(result[index]!)) break;
      after.push(result[index]!);
    }
    const fit = gapLength <= SCALE_FIT_GAP_POLICY_V1.maxGapDays
      && recorded >= SCALE_FIT_GAP_POLICY_V1.minimumRecordedDaysBefore
      ? fitAdjustment({ gap: result.slice(start, end + 1), after, state, levelDays, episode })
      : null;
    for (let index = start; index <= end; index += 1) {
      if (fit !== null) {
        const day = result[index]!;
        const adjusted = scaled(day, 1 + fit.kcalPerDay / fit.usualKcal);
        result[index] = {
          ...adjusted,
          sourceQuality: {
            ...adjusted.sourceQuality,
            scaleFitGap: marker({
              ...day.sourceQuality.scaleFitGap,
              gapLength,
              adjustmentKcal: adjusted.input.caloriesKcal! - day.input.caloriesKcal!,
              weighInCount: fit.weighInCount,
            }),
          },
        };
      }
      advance(result[index]!);
    }
    start = end + 1;
  }
  return result;
}

/**
 * The one place that decides what an unrecorded stretch holds (v8 on). Days up to a week come in
 * already filled from their neighbours; longer ones up to a month get the usual day before them.
 * The person's intake mark shifts an empty day, and weigh-ins after the gap move its food to what
 * the scale shows. Recorded values are never changed. `days` are consecutive calendar days.
 */
export function bridgeScaleFitGaps(
  days: readonly BuiltSimulationDay[],
  episode: ScaleFitGapEpisode,
): BuiltSimulationDay[] {
  if (!usesLongGapBridge(episode.modelVersion)) return [...days];
  return fitFoodGaps(applyIntakeMarks(fillUnknownStretches(days, episode.ecfPolicy)), episode);
}
