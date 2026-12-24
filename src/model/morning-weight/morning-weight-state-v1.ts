/**
 * Morning body weight, version 1. Frozen: a change is a new version.
 *
 * People weigh themselves in the morning, before eating. The scale therefore
 * shows the body after the PREVIOUS day's food and movement, plus the food from
 * that day still in the gut, plus reading noise:
 *
 *   reading(D) = level(D) + gut * (kcal(D-1) - reference) / 1000 + noise
 *   level(D)   = level(D-1) + modeled weight change over day D-1 + drift
 *
 * `level` and the personal `gut` coefficient are estimated together by a linear
 * Kalman filter, so both come with an uncertainty and use only past readings.
 *
 * A second pass also lets the modeled daily burn be wrong by a constant. Its
 * result is used only as the size of a possible error (forecast interval), never
 * as a correction: on held-out dates such a correction made forecasts worse.
 */
export const MORNING_WEIGHT_STATE_VERSION = "morning-weight-state-v1" as const;

/** Weak prior: 1000 kcal of mixed food is about 0.5-0.7 kg wet, and part of it is still in the gut next morning. */
export const GUT_CONTENT_PRIOR_KG_PER_1000_KCAL = { mean: 0.2, standardDeviation: 0.2 } as const;
/** Population formulas miss one person's daily burn by about this much (about 10% of resting plus activity error). */
export const BURN_ERROR_PRIOR_SD_KCAL_PER_DAY = 200;
export const KCAL_PER_KG_BODY_WEIGHT_CHANGE = 7_700;

/** Before the first reading the level is unknown. */
const INITIAL_LEVEL_VARIANCE_KG2 = 100;
/** Weight may move about this much on a day whose food or movement was not recorded. */
const UNKNOWN_DAY_CHANGE_SD_KG = 0.5;

export type MorningWeightDay = {
  /** Day index; consecutive calendar days differ by one. */
  day: number;
  /** Modeled body-weight change over this day; null when its inputs are incomplete. */
  weightChangeKg: number | null;
  /** Energy eaten on this day; null when unknown. */
  caloriesKcal: number | null;
  /** Reading on the morning of this day, before that day's food. */
  morningWeightKg: number | null;
};

export type MorningWeightFilterParameters = {
  measurementNoiseVarianceKg2: number;
  processNoiseVarianceKg2PerDay: number;
};

export type MorningWeightState = {
  version: typeof MORNING_WEIGHT_STATE_VERSION;
  /** Weight on the requested morning without the previous day's extra food. */
  levelKg: number;
  levelVarianceKg2: number;
  gutKgPer1000Kcal: number;
  gutVariance: number;
  /** Energy intake at which the gut term is zero. */
  referenceCaloriesKcal: number;
  /** Likely size of a constant error in the modeled daily burn, from this person's own readings. */
  burnErrorSdKcalPerDay: number;
  readingCount: number;
  filter: MorningWeightFilterParameters;
};

/** Extra kilograms on the next morning's scale from one day's food. */
export function gutContentKg(
  state: Pick<MorningWeightState, "gutKgPer1000Kcal" | "referenceCaloriesKcal">,
  caloriesKcal: number,
): number {
  return state.gutKgPer1000Kcal * (caloriesKcal - state.referenceCaloriesKcal) / 1_000;
}

type Input = {
  days: readonly MorningWeightDay[];
  /** The morning the state is wanted for. */
  onDay: number;
  referenceCaloriesKcal: number;
  filter: MorningWeightFilterParameters;
};

type Vector = [number, number, number];
const INDICES = [0, 1, 2] as const;

/** One pass over [level kg, gut kg per 1000 kcal, burn error kcal/day]. */
function runFilter(input: Input, burnPriorSd: number): { mean: Vector; covariance: Vector[]; readingCount: number } | null {
  let mean: Vector | null = null;
  let covariance: Vector[] = [];
  let readingCount = 0;
  let previous: MorningWeightDay | null = null;

  const advance = (to: number) => {
    if (previous === null || mean === null) return;
    const [level, gut, burn] = covariance;
    if (previous.weightChangeKg !== null && to === previous.day + 1) {
      // level' = level + change - burnError / KCAL_PER_KG
      const loss = 1 / KCAL_PER_KG_BODY_WEIGHT_CHANGE;
      mean = [mean[0] + previous.weightChangeKg - mean[2] * loss, mean[1], mean[2]];
      const levelLevel = level[0] - 2 * loss * level[2] + loss ** 2 * burn[2]
        + input.filter.processNoiseVarianceKg2PerDay;
      const levelGut = level[1] - loss * burn[1];
      const levelBurn = level[2] - loss * burn[2];
      covariance = [[levelLevel, levelGut, levelBurn], [levelGut, gut[1], gut[2]], [levelBurn, burn[1], burn[2]]];
    } else {
      covariance = [[level[0] + UNKNOWN_DAY_CHANGE_SD_KG ** 2 * (to - previous.day), level[1], level[2]], gut, burn];
    }
  };

  for (const day of input.days) {
    if (day.day > input.onDay) break;
    if (previous !== null && day.day <= previous.day) throw new RangeError("morning weight days must be chronological");
    advance(day.day);
    if (day.morningWeightKg !== null) {
      const eaten: number | null = previous !== null && previous.day === day.day - 1 ? previous.caloriesKcal : null;
      const row: Vector = [1, eaten === null ? 0 : (eaten - input.referenceCaloriesKcal) / 1_000, 0];
      if (mean === null) {
        const gutPrior = GUT_CONTENT_PRIOR_KG_PER_1000_KCAL;
        mean = [day.morningWeightKg - gutPrior.mean * row[1], gutPrior.mean, 0];
        covariance = [
          [INITIAL_LEVEL_VARIANCE_KG2, 0, 0], [0, gutPrior.standardDeviation ** 2, 0], [0, 0, burnPriorSd ** 2],
        ];
      }
      const current: Vector = mean;
      const projected = INDICES.map((i) => INDICES.reduce<number>((sum, j) => sum + covariance[i][j] * row[j], 0)) as Vector;
      const variance = INDICES.reduce<number>((sum, i) => sum + row[i] * projected[i], 0)
        + input.filter.measurementNoiseVarianceKg2;
      const innovation = day.morningWeightKg - INDICES.reduce<number>((sum, i) => sum + row[i] * current[i], 0);
      mean = INDICES.map((i) => current[i] + projected[i] / variance * innovation) as Vector;
      covariance = INDICES.map((i) => (
        INDICES.map((j) => covariance[i][j] - projected[i] * projected[j] / variance) as Vector
      ));
      readingCount += 1;
    }
    previous = day;
  }
  if (previous !== null && previous.day < input.onDay) advance(input.onDay);
  return mean === null ? null : { mean, covariance, readingCount };
}

/**
 * Estimates the state on the morning of `onDay`. `days` must be chronological; a
 * calendar jump counts as days with an unknown weight change: the level keeps its
 * value and becomes less certain, so the next reading moves it more. Returns null
 * without any reading.
 */
export function estimateMorningWeight(input: Input): MorningWeightState | null {
  if (!(input.filter.measurementNoiseVarianceKg2 > 0) || !(input.filter.processNoiseVarianceKg2PerDay >= 0)
      || !Number.isFinite(input.referenceCaloriesKcal)) {
    throw new RangeError("morning weight needs positive reading noise and a finite reference intake");
  }
  const estimate = runFilter(input, 0);
  const withBurn = runFilter(input, BURN_ERROR_PRIOR_SD_KCAL_PER_DAY);
  if (estimate === null || withBurn === null) return null;
  return {
    version: MORNING_WEIGHT_STATE_VERSION,
    levelKg: estimate.mean[0],
    levelVarianceKg2: Math.max(0, estimate.covariance[0][0]),
    gutKgPer1000Kcal: estimate.mean[1],
    gutVariance: Math.max(0, estimate.covariance[1][1]),
    referenceCaloriesKcal: input.referenceCaloriesKcal,
    burnErrorSdKcalPerDay: Math.sqrt(withBurn.mean[2] ** 2 + Math.max(0, withBurn.covariance[2][2])),
    readingCount: estimate.readingCount,
    filter: { ...input.filter },
  };
}
