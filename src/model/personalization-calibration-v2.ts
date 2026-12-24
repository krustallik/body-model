import {
  activityStatistics,
  boundaryParameters,
  calculateObservationLoss,
  createPersonalizationCalibrationConfig,
  epochDay,
  regularizationPenalty,
  type CalibrationDiagnostics,
  type CalibrationWarning,
  type PersonalizationCalibrationConfig,
  type PersonalizationCalibrationResult,
} from "./personalization-calibration";
import type { ExpenditurePersonalization } from "./dynamic-daily-expenditure";
import {
  initializeWeightFilterState,
  predictWeightFilterState,
  updateWeightFilterWithMeasurement,
  type WeightFilterState,
} from "./weight-observation-filter";

export const PERSONALIZATION_CALIBRATION_V2_REVISION = "personalization-calibration-v2" as const;

/** Held-out forecasts start every week and look two weeks ahead. */
const HELD_OUT_STEP_DAYS = 7;
const HELD_OUT_HORIZON_DAYS = 14;
/** Halvings after the grid search: the last offset step is about 2.6 kcal/day. */
const REFINEMENT_ITERATIONS = 5;

/** One replayed day. Dates are chronological; a calendar jump is an unknown interval. */
export type CalibrationReplayDay = {
  date: string;
  /** Morning reading: it shows the body before this day's food and movement. */
  measuredWeightKg: number | null;
  /** Modeled body-weight change over this day, before any InBody reset. */
  weightChangeKg: number;
  activityKcalPerDay: number;
};

export type CalibrationReplay = (parameters: ExpenditurePersonalization) => readonly CalibrationReplayDay[];

export type CalibrationDiagnosticsV2 = CalibrationDiagnostics & {
  calibrationRevision: typeof PERSONALIZATION_CALIBRATION_V2_REVISION;
  heldOutForecastCount: number;
  defaultHeldOutRmseKg: number | null;
  attemptedOffsetHeldOutRmseKg: number | null;
  attemptedFullHeldOutRmseKg: number | null;
};

export type PersonalizationCalibrationResultV2 = Omit<PersonalizationCalibrationResult, "diagnostics"> & {
  diagnostics: CalibrationDiagnosticsV2;
};

type WeightFilterParameters = {
  processNoiseVarianceKg2PerDay: number;
  measurementNoiseVarianceKg2: number;
};
type FitMode = "offset" | "full";
type FilterRun = {
  state: WeightFilterState | null;
  lossSum: number;
  innovationCount: number;
  largestStandardizedInnovation: number;
  minimumObservationWeight: number;
};
type Fit = { parameters: ExpenditurePersonalization; regularizedLoss: number };
type HeldOutScore = { count: number; forecasts: number; nis: number | null; rmseKg: number | null };

/** Quadratic Lagrange weights of `value` for three nodes. */
function lagrangeWeights(nodes: readonly [number, number, number], value: number): number[] {
  return nodes.map((node, index) => nodes.reduce((product, other, otherIndex) => (
    otherIndex === index ? product : product * (value - other) / (node - other)
  ), 1));
}

/**
 * Daily weight changes are close to linear in both parameters, so nine full
 * replays describe the whole bounded region. Fitting then needs no more replays.
 */
function weightChangeSurface(replay: CalibrationReplay, config: PersonalizationCalibrationConfig) {
  const nodes = (minimum: number, maximum: number) => (
    [minimum, (minimum + maximum) / 2, maximum] as [number, number, number]
  );
  const offsets = nodes(config.personalOffsetMinKcalPerDay, config.personalOffsetMaxKcalPerDay);
  const activities = nodes(config.activityCalibrationMin, config.activityCalibrationMax);
  const replays = offsets.map((personalOffsetKcalPerDay) => activities.map((activityCalibration) => (
    replay({ personalOffsetKcalPerDay, activityCalibration }).map((day) => day.weightChangeKg)
  )));
  return (parameters: ExpenditurePersonalization): number[] => {
    const offsetWeights = lagrangeWeights(offsets, parameters.personalOffsetKcalPerDay);
    const activityWeights = lagrangeWeights(activities, parameters.activityCalibration);
    return replays[0][0].map((_, day) => offsetWeights.reduce((sum, offsetWeight, i) => (
      sum + offsetWeight * activityWeights.reduce((inner, activityWeight, j) => (
        inner + activityWeight * replays[i][j][day]
      ), 0)
    ), 0));
  };
}

/** Fits an expenditure offset and activity scale to the observed weight history. */
export function calibratePersonalizationV2(input: {
  replay: CalibrationReplay;
  weightFilter: WeightFilterParameters;
  /** Parameters without personal calibration; also the center of the prior. */
  defaultParameters: ExpenditurePersonalization;
  config?: PersonalizationCalibrationConfig;
}): PersonalizationCalibrationResultV2 {
  const config = input.config ?? createPersonalizationCalibrationConfig();
  const defaults = { ...input.defaultParameters };
  const days = input.replay(defaults);
  const epochDays = days.map((day) => epochDay(day.date));
  const lastDay = epochDays.at(-1) ?? 0;
  const defaultChanges = days.map((day) => day.weightChangeKg);
  const observationDays = epochDays.filter((_, index) => days[index].measuredWeightKg !== null);
  const observationCount = observationDays.length;
  const observationSpanDays = observationCount === 0 ? 0 : observationDays.at(-1)! - observationDays[0] + 1;
  const activity = activityStatistics(days.map((day) => day.activityKcalPerDay));

  /**
   * One-step filter through `endDay`. Each correction is carried into the next
   * day, so a wrong starting weight or a water shift is absorbed by the state
   * instead of being explained by a calorie offset. After an unknown interval
   * the level restarts from the next measurement.
   */
  const runFilter = (changes: readonly number[], endDay: number, onDay?: (index: number, lossSum: number) => void): FilterRun => {
    const run: FilterRun = {
      state: null, lossSum: 0, innovationCount: 0,
      largestStandardizedInnovation: 0, minimumObservationWeight: 1,
    };
    for (let index = 0; index < days.length && epochDays[index] <= endDay; index += 1) {
      onDay?.(index, run.lossSum);
      const { measuredWeightKg } = days[index];
      if (index > 0 && epochDays[index] !== epochDays[index - 1] + 1) run.state = null;
      if (run.state === null) {
        if (measuredWeightKg !== null) {
          run.state = initializeWeightFilterState({
            measuredWeightKg,
            measurementNoiseVarianceKg2: input.weightFilter.measurementNoiseVarianceKg2,
          });
        }
        continue;
      }
      const update = updateWeightFilterWithMeasurement({
        predictedState: predictWeightFilterState({
          state: run.state,
          // A morning reading follows the previous day, so that day's change comes first.
          predictedWeightKg: run.state.estimatedWeightKg + changes[index - 1],
          processNoiseVarianceKg2PerDay: input.weightFilter.processNoiseVarianceKg2PerDay,
        }),
        measuredWeightKg,
        measurementNoiseVarianceKg2: input.weightFilter.measurementNoiseVarianceKg2,
      });
      run.state = update.state;
      if (update.innovationKg === null || update.innovationVarianceKg2 === null) continue;
      const loss = calculateObservationLoss({
        innovationKg: update.innovationKg,
        innovationVarianceKg2: update.innovationVarianceKg2,
        config: config.observationLoss,
      });
      run.lossSum += loss.negativeLogLikelihood;
      run.innovationCount += 1;
      run.largestStandardizedInnovation = Math.max(
        run.largestStandardizedInnovation,
        Math.abs(update.innovationKg) / Math.sqrt(update.innovationVarianceKg2),
      );
      run.minimumObservationWeight = Math.min(run.minimumObservationWeight, loss.observationWeight);
    }
    return run;
  };

  const surface = observationCount < config.minOffsetObservationCount
      || observationSpanDays < config.minOffsetObservationSpanDays
    ? null : weightChangeSurface(input.replay, config);
  /** Loss accumulated through each day, so one filter pass serves every held-out origin. */
  const lossThroughDay = new Map<string, number[]>();
  const evaluate = (parameters: ExpenditurePersonalization, endDay: number): Fit => {
    const key = `${parameters.personalOffsetKcalPerDay}|${parameters.activityCalibration}`;
    let losses = lossThroughDay.get(key);
    if (losses === undefined) {
      const before: number[] = [];
      const { lossSum } = runFilter(surface!(parameters), lastDay, (index, sum) => { before[index] = sum; });
      losses = [...before.slice(1), lossSum];
      lossThroughDay.set(key, losses);
    }
    return {
      parameters,
      regularizedLoss: losses[epochDays.findLastIndex((day) => day <= endDay)]
        + regularizationPenalty(parameters, config, defaults),
    };
  };

  /** Bounded deterministic grid search with halving refinement, using data through `endDay` only. */
  const fit = (mode: FitMode, endDay: number): Fit => {
    const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));
    let offsetStep = (config.personalOffsetMaxKcalPerDay - config.personalOffsetMinKcalPerDay) / config.gridIntervals;
    let activityStep = (config.activityCalibrationMax - config.activityCalibrationMin) / config.gridIntervals;
    let best = evaluate(defaults, endDay);
    const consider = (personalOffsetKcalPerDay: number, activityCalibration: number) => {
      const candidate = evaluate({
        personalOffsetKcalPerDay: clamp(
          personalOffsetKcalPerDay, config.personalOffsetMinKcalPerDay, config.personalOffsetMaxKcalPerDay,
        ),
        activityCalibration: clamp(activityCalibration, config.activityCalibrationMin, config.activityCalibrationMax),
      }, endDay);
      if (candidate.regularizedLoss < best.regularizedLoss - 1e-12) best = candidate;
    };
    for (let i = 0; i <= config.gridIntervals; i += 1) {
      const offset = config.personalOffsetMinKcalPerDay + offsetStep * i;
      if (mode === "offset") consider(offset, defaults.activityCalibration);
      else {
        for (let j = 0; j <= config.gridIntervals; j += 1) {
          consider(offset, config.activityCalibrationMin + activityStep * j);
        }
      }
    }
    for (let iteration = 0; iteration < REFINEMENT_ITERATIONS; iteration += 1) {
      offsetStep /= 2;
      activityStep /= 2;
      const center = best.parameters;
      for (const offsetDirection of [-1, 0, 1]) {
        for (const activityDirection of mode === "full" ? [-1, 0, 1] : [0]) {
          consider(
            center.personalOffsetKcalPerDay + offsetDirection * offsetStep,
            center.activityCalibration + activityDirection * activityStep,
          );
        }
      }
    }
    return best;
  };

  /**
   * Rolling held-out test: parameters may use data through each origin only, and
   * the following days are forecast without correcting on their measurements.
   */
  const scoreHeldOut = (
    minimumTrainingObservations: number,
    changesAt: (originDay: number) => readonly number[],
  ): HeldOutScore => {
    let count = 0;
    let forecasts = 0;
    let nisSum = 0;
    let squaredErrorSum = 0;
    for (let origin = observationDays[minimumTrainingObservations - 1]; origin < lastDay; origin += HELD_OUT_STEP_DAYS) {
      const changes = changesAt(origin);
      let { state } = runFilter(changes, origin);
      const countBefore = count;
      let previousDay = origin;
      for (let index = epochDays.findIndex((day) => day > origin); index < days.length; index += 1) {
        if (state === null || epochDays[index] !== previousDay + 1
            || epochDays[index] > origin + HELD_OUT_HORIZON_DAYS) break;
        previousDay = epochDays[index];
        state = predictWeightFilterState({
          state,
          predictedWeightKg: state.estimatedWeightKg + changes[index - 1],
          processNoiseVarianceKg2PerDay: input.weightFilter.processNoiseVarianceKg2PerDay,
        });
        const { measuredWeightKg } = days[index];
        if (measuredWeightKg === null) continue;
        const squaredError = (measuredWeightKg - state.estimatedWeightKg) ** 2;
        nisSum += squaredError / (state.varianceKg2 + input.weightFilter.measurementNoiseVarianceKg2);
        squaredErrorSum += squaredError;
        count += 1;
      }
      if (count > countBefore) forecasts += 1;
    }
    return {
      count,
      forecasts,
      nis: count === 0 ? null : nisSum / count,
      rmseKg: count === 0 ? null : Math.sqrt(squaredErrorSum / count),
    };
  };

  const defaultRun = runFilter(defaultChanges, lastDay);
  const meanLoss = (run: FilterRun) => (run.innovationCount === 0 ? null : run.lossSum / run.innovationCount);
  const warnings = new Set<CalibrationWarning>();
  const diagnostics: CalibrationDiagnosticsV2 = {
    calibrationRevision: PERSONALIZATION_CALIBRATION_V2_REVISION,
    historyDays: days.length,
    completeDayCount: days.length,
    observationCount,
    observationSpanDays,
    trainingObservationCount: observationCount,
    validationObservationCount: 0,
    activityMeanKcalPerDay: activity.mean,
    activityStandardDeviationKcalPerDay: activity.standardDeviation,
    activityCoefficientOfVariation: activity.coefficientOfVariation,
    defaultTrainingLoss: meanLoss(defaultRun),
    trainingLoss: meanLoss(defaultRun),
    regularizedTrainingLoss: defaultRun.lossSum,
    defaultValidationLoss: null,
    validationLoss: null,
    defaultValidationNis: null,
    validationNis: null,
    attemptedOffsetPersonalOffsetKcalPerDay: null,
    attemptedOffsetValidationNis: null,
    attemptedFullPersonalOffsetKcalPerDay: null,
    attemptedFullActivityCalibration: null,
    attemptedFullValidationNis: null,
    observationLossType: config.observationLoss.type,
    studentTDegreesOfFreedom: config.observationLoss.type === "student-t"
      ? config.observationLoss.degreesOfFreedom : null,
    largestStandardizedInnovation: defaultRun.innovationCount === 0 ? null : defaultRun.largestStandardizedInnovation,
    minimumObservationWeight: defaultRun.innovationCount === 0 ? null : defaultRun.minimumObservationWeight,
    parameterAtBound: [],
    twoParameterIdentifiability: "not-evaluated",
    personalizationAccepted: false,
    invalidDayDate: null,
    missingFields: [],
    warnings: [],
    heldOutForecastCount: 0,
    defaultHeldOutRmseKg: null,
    attemptedOffsetHeldOutRmseKg: null,
    attemptedFullHeldOutRmseKg: null,
  };
  if (surface === null) {
    return { status: "insufficient-history", parameters: defaults, loss: meanLoss(defaultRun), diagnostics };
  }

  const atBound = new Set<keyof ExpenditurePersonalization>();
  const attempt = (mode: FitMode): PersonalizationCalibrationResultV2 | null => {
    const minimumObservations = mode === "full" ? config.minFullObservationCount : config.minOffsetObservationCount;
    const firstTraining = Math.ceil(minimumObservations * (1 - config.validationFraction));
    const candidate = fit(mode, lastDay);
    const candidateRun = runFilter(surface(candidate.parameters), lastDay);
    const standard = scoreHeldOut(firstTraining, () => defaultChanges);
    const personal = scoreHeldOut(firstTraining, (origin) => surface(fit(mode, origin).parameters));
    const candidateAtBound = boundaryParameters(candidate.parameters, config)
      .filter((parameter) => mode === "full" || parameter === "personalOffsetKcalPerDay");
    candidateAtBound.forEach((parameter) => atBound.add(parameter));
    if (candidateAtBound.length > 0) warnings.add("parameter-at-bound");

    let weak = false;
    if (mode === "full") {
      weak = [-1, 1].some((direction) => {
        const parameters = {
          activityCalibration: candidate.parameters.activityCalibration + direction * config.ridgeProbeActivityDelta,
          personalOffsetKcalPerDay: candidate.parameters.personalOffsetKcalPerDay
            - direction * config.ridgeProbeActivityDelta * activity.mean!,
        };
        if (parameters.activityCalibration < config.activityCalibrationMin
            || parameters.activityCalibration > config.activityCalibrationMax
            || parameters.personalOffsetKcalPerDay < config.personalOffsetMinKcalPerDay
            || parameters.personalOffsetKcalPerDay > config.personalOffsetMaxKcalPerDay) return false;
        return (evaluate(parameters, lastDay).regularizedLoss - candidate.regularizedLoss)
          / candidateRun.innovationCount <= config.ridgeMaxMeanNllIncrease;
      });
      diagnostics.twoParameterIdentifiability = weak ? "weak" : "adequate";
      if (weak) warnings.add("weak-two-parameter-identifiability");
      diagnostics.attemptedFullPersonalOffsetKcalPerDay = candidate.parameters.personalOffsetKcalPerDay;
      diagnostics.attemptedFullActivityCalibration = candidate.parameters.activityCalibration;
      diagnostics.attemptedFullValidationNis = personal.nis;
      diagnostics.attemptedFullHeldOutRmseKg = personal.rmseKg;
    } else {
      diagnostics.attemptedOffsetPersonalOffsetKcalPerDay = candidate.parameters.personalOffsetKcalPerDay;
      diagnostics.attemptedOffsetValidationNis = personal.nis;
      diagnostics.attemptedOffsetHeldOutRmseKg = personal.rmseKg;
    }

    const improved = standard.nis !== null && personal.nis !== null
      && standard.nis - personal.nis >= Math.max(
        config.minimumValidationNisImprovementAbsolute,
        standard.nis * config.minimumValidationNisImprovementFraction,
      );
    if (mode === "offset" && !improved) warnings.add("validation-improvement-too-small");
    const accepted = improved && !weak && candidateAtBound.length === 0
      && standard.count >= config.minValidationObservationCount;
    Object.assign(diagnostics, {
      validationObservationCount: standard.count,
      heldOutForecastCount: standard.forecasts,
      defaultValidationNis: standard.nis,
      validationNis: accepted ? personal.nis : standard.nis,
      defaultHeldOutRmseKg: standard.rmseKg,
      parameterAtBound: [...atBound],
      warnings: [...warnings],
    } satisfies Partial<CalibrationDiagnosticsV2>);
    if (!accepted) return null;
    return {
      status: mode === "full" ? "fully-calibrated" : "offset-only",
      parameters: { ...candidate.parameters },
      loss: candidate.regularizedLoss,
      diagnostics: {
        ...diagnostics,
        trainingLoss: meanLoss(candidateRun),
        regularizedTrainingLoss: candidate.regularizedLoss,
        largestStandardizedInnovation: candidateRun.largestStandardizedInnovation,
        minimumObservationWeight: candidateRun.minimumObservationWeight,
        personalizationAccepted: true,
      },
    };
  };

  const hasFullHistory = observationCount >= config.minFullObservationCount
    && observationSpanDays >= config.minFullObservationSpanDays;
  const hasActivityVariation = activity.standardDeviation !== null
    && activity.coefficientOfVariation !== null
    && activity.standardDeviation >= config.minActivityStandardDeviationKcalPerDay
    && activity.coefficientOfVariation >= config.minActivityCoefficientOfVariation;
  if (hasFullHistory && hasActivityVariation) {
    const full = attempt("full");
    if (full !== null) return full;
  } else if (hasFullHistory) {
    diagnostics.twoParameterIdentifiability = "insufficient-variation";
    warnings.add("insufficient-activity-variation");
  }
  return attempt("offset") ?? {
    status: "defaults-retained",
    parameters: defaults,
    loss: defaultRun.lossSum,
    diagnostics,
  };
}
