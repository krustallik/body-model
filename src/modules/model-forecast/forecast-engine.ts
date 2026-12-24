import { calculateGlycogenAssociatedMassKg, calculateGlycogenAssociatedWaterKg, reconstructBodyWeightKg } from "@/model/body-composition/state";
import { simulateOneDay, type PhysiologicalDailyInput } from "@/model/physiological-simulator";
import { addCalendarDays, calendarDayIndex } from "@/modules/model-episodes/model-calendar";
import { SeededRandom } from "@/modules/model-recovery/recovery-math";
import { createForecastPathErrors } from "./forecast-path-errors";
import { ForecastScenarioEvidenceError } from "./model-forecast.errors";
import {
  cloneForecastWorkoutActivity,
  filterStrengthWorkoutEvents,
  strengthMinutesForWorkoutActivity,
  toForecastWorkoutActivity,
} from "./forecast-workout-scenario";
import {
  DEFAULT_FORECAST_CONFIG,
  FORECAST_ALGORITHM_VERSION,
  type ForecastBehaviorDay,
  type ForecastConfig,
  type ForecastDateSummary,
  type ForecastInitialParticle,
  type ForecastOccupationInterval,
  type ForecastResult,
  type ForecastScenario,
  type PredictiveSummary,
  type RunForecastInput,
  type ScheduledBehavior,
} from "./forecast.types";
import { projectInBodyWaterCompartments } from "./inbody-forecast-baseline";

type PathDay = {
  physiologicalBodyWeightKg: number;
  fatMassKg: number;
  leanTissueKg: number;
  glycogenKg: number;
  glycogenWaterKg: number;
  glycogenAssociatedMassKg: number;
  extracellularFluidDeviationLiters: number;
  adaptiveThermogenesisKcalPerDay: number;
  dynamicRmrKcalPerDay: number;
  tdeeKcalPerDay: number;
  energyIntakeKcal: number;
  netActivityKcalPerDay: number;
  inBodyWater?: ReturnType<typeof projectInBodyWaterCompartments>;
};

const METRICS = [
  "physiologicalBodyWeightKg",
  "fatMassKg",
  "leanTissueKg",
  "glycogenKg",
  "glycogenWaterKg",
  "glycogenAssociatedMassKg",
  "extracellularFluidDeviationLiters",
  "adaptiveThermogenesisKcalPerDay",
  "dynamicRmrKcalPerDay",
  "tdeeKcalPerDay",
  "energyIntakeKcal",
  "netActivityKcalPerDay",
] as const satisfies readonly (keyof PathDay)[];

function resolvedConfig(config?: Partial<ForecastConfig>): ForecastConfig {
  const result = { ...DEFAULT_FORECAST_CONFIG, ...config };
  if (!Number.isInteger(result.pathCount) || result.pathCount <= 0) {
    throw new RangeError("forecast pathCount must be a positive integer");
  }
  if (!(result.minimumValidPathFraction > 0 && result.minimumValidPathFraction <= 1)) {
    throw new RangeError("minimumValidPathFraction must be in (0, 1]");
  }
  if (!Number.isInteger(result.longHorizonThresholdDays) || result.longHorizonThresholdDays < 1
      || !Number.isInteger(result.longHorizonRecommendedPathCount)
      || result.longHorizonRecommendedPathCount < 1) {
    throw new RangeError("long-horizon forecast controls must be positive integers");
  }
  if (!(result.lowerProbability < result.innerLowerProbability
      && result.innerLowerProbability < 0.5
      && result.innerUpperProbability > 0.5
      && result.innerUpperProbability < result.upperProbability)) {
    throw new RangeError("forecast quantile probabilities must be strictly ordered around 0.5");
  }
  return result;
}

function normalizeParticles(particles: readonly ForecastInitialParticle[]): ForecastInitialParticle[] {
  if (particles.length === 0) throw new Error("forecast requires at least one initial particle");
  const total = particles.reduce((sum, particle) => {
    if (!Number.isFinite(particle.weight) || particle.weight < 0) {
      throw new Error("initial particle weights must be finite and non-negative");
    }
    return sum + particle.weight;
  }, 0);
  if (!(total > 0)) throw new Error("at least one initial particle weight must be positive");
  return particles.map((particle) => ({ ...particle, weight: particle.weight / total }));
}

/** Low-variance equal-weight conversion of a weighted posterior. */
export function stratifiedResampleIndices(
  weights: readonly number[],
  count: number,
  random: SeededRandom,
): number[] {
  if (!Number.isInteger(count) || count <= 0) throw new RangeError("resample count must be positive");
  const normalized = normalizeParticles(weights.map((weight) => ({ weight, state: {} as never })))
    .map(({ weight }) => weight);
  const cumulative: number[] = [];
  normalized.reduce((sum, weight, index) => (cumulative[index] = sum + weight), 0);
  const result: number[] = [];
  let index = 0;
  for (let stratum = 0; stratum < count; stratum += 1) {
    const target = (stratum + random.next()) / count;
    while (index < cumulative.length - 1 && target > cumulative[index]) index += 1;
    result.push(index);
  }
  return result;
}

function mergeBehavior(base: ForecastBehaviorDay, override?: Partial<ForecastBehaviorDay>): ForecastBehaviorDay {
  const workoutActivity = override !== undefined && Object.prototype.hasOwnProperty.call(override, "workoutActivity")
    ? cloneForecastWorkoutActivity(override.workoutActivity)
    : cloneForecastWorkoutActivity(base.workoutActivity);
  return {
    ...base,
    ...override,
    nutrition: override?.nutrition ? { ...override.nutrition } : { ...base.nutrition },
    occupation: (override?.occupation ?? base.occupation).map((interval) => ({ ...interval })),
    workoutActivity,
    strengthTrainingMinutes: strengthMinutesForWorkoutActivity(
      workoutActivity,
      override?.strengthTrainingMinutes ?? base.strengthTrainingMinutes,
    ),
  };
}

function scheduledDay(schedule: ScheduledBehavior, date: string): ForecastBehaviorDay {
  const weekday = new Date(calendarDayIndex(date) * 86_400_000).getUTCDay() as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  const base = mergeBehavior(schedule.defaultDay, schedule.byDate?.[date]);
  const weekdayWorkouts = schedule.workoutsByWeekday?.[weekday];
  const withWorkouts = weekdayWorkouts === undefined
    ? base
    : mergeBehavior(base, {
      workoutActivity: cloneForecastWorkoutActivity(weekdayWorkouts),
      strengthTrainingMinutes: strengthMinutesForWorkoutActivity(
        weekdayWorkouts,
        base.strengthTrainingMinutes,
      ),
    });
  const scheduledStrength = schedule.strengthByWeekday?.[weekday];
  if (scheduledStrength === undefined) return withWorkouts;
  return {
    ...withWorkouts,
    strengthTrainingMinutes: strengthMinutesForWorkoutActivity(
      withWorkouts.workoutActivity,
      scheduledStrength,
    ),
  };
}

function nonnegativeLogNormal(
  center: number,
  standardDeviation: number,
  random: Pick<SeededRandom, "normal">,
): number {
  if (center === 0) return 0;
  return center * Math.exp(standardDeviation * random.normal() - 0.5 * standardDeviation ** 2);
}

function sampledTargetDay(input: {
  central: ForecastBehaviorDay;
  scenario: Extract<ForecastScenario, { mode: "target-centered" }>;
  config: ForecastConfig;
  evidence: RunForecastInput["variabilityEvidence"];
  random: SeededRandom;
  nutritionRegimeZ: number;
  walkingRegimeZ: number;
}): ForecastBehaviorDay {
  const explicit = input.scenario.variability;
  const nutritionSd = explicit?.nutritionLogStandardDeviation
    ?? input.evidence.nutritionLogStandardDeviation;
  const macroSd = explicit?.macroCompositionLogStandardDeviation
    ?? input.evidence.macroCompositionLogStandardDeviation;
  const walkingSd = explicit?.walkingLogStandardDeviation
    ?? input.evidence.walkingLogStandardDeviation;
  const commonZ = 0.6 * input.nutritionRegimeZ + 0.8 * input.random.normal();
  const nutritionMultiplier = Math.exp(nutritionSd * commonZ - 0.5 * nutritionSd ** 2);
  const composition = [-1, 0, 1].map(() => (
    Math.exp(macroSd * input.random.normal() - 0.5 * macroSd ** 2)
  ));
  const strengthAdherence = explicit?.strengthAdherenceProbability
    ?? input.config.strengthAdherenceProbability;
  const occupationAdherence = explicit?.occupationAdherenceProbability
    ?? input.config.occupationAdherenceProbability;
  const keepStrength = input.random.next() < strengthAdherence;
  const workoutActivity = keepStrength
    ? cloneForecastWorkoutActivity(input.central.workoutActivity)
    : filterStrengthWorkoutEvents(input.central.workoutActivity);
  return {
    nutrition: {
      caloriesKcal: input.central.nutrition.caloriesKcal * nutritionMultiplier,
      proteinG: input.central.nutrition.proteinG * nutritionMultiplier * composition[0],
      fatG: input.central.nutrition.fatG * nutritionMultiplier * composition[1],
      carbsG: input.central.nutrition.carbsG * nutritionMultiplier * composition[2],
    },
    outsideWorkWalkingDistanceKm: nonnegativeLogNormal(
      input.central.outsideWorkWalkingDistanceKm,
      walkingSd,
      { normal: () => 0.6 * input.walkingRegimeZ + 0.8 * input.random.normal() },
    ),
    averageWalkingSpeedKmh: input.central.averageWalkingSpeedKmh,
    strengthTrainingMinutes: keepStrength ? input.central.strengthTrainingMinutes : 0,
    occupation: input.random.next() < occupationAdherence
      ? input.central.occupation.map((interval) => ({ ...interval })) : [],
    workoutActivity,
    workoutFeedObserved: input.central.workoutFeedObserved,
  };
}

type BehaviorPathSampler = (date: string, dayIndex: number) => ForecastBehaviorDay;

/** The planned day depends on the date alone, so every path of one run reads the same copy. */
function plannedDays(scenario: ForecastScenario): (date: string) => ForecastBehaviorDay {
  const days = new Map<string, ForecastBehaviorDay>();
  return (date) => {
    if (scenario.mode === "recent-behavior") throw new Error("recent-behavior has no planned schedule");
    const day = days.get(date) ?? scheduledDay(scenario.schedule, date);
    days.set(date, day);
    return day;
  };
}

function forecastDates(startDate: string, horizonDays: number): string[] {
  return Array.from({ length: horizonDays }, (_, dayIndex) => addCalendarDays(startDate, dayIndex));
}

function behaviorSampler(input: {
  scenario: ForecastScenario;
  reliableDonorDays: readonly ForecastBehaviorDay[];
  engineeringFallbackDay?: ForecastBehaviorDay | null;
  evidence: RunForecastInput["variabilityEvidence"];
  config: ForecastConfig;
  random: SeededRandom;
  plannedDay: (date: string) => ForecastBehaviorDay;
}): BehaviorPathSampler {
  if (input.scenario.mode === "fixed") return input.plannedDay;
  if (input.scenario.mode === "recent-behavior") {
    const donors = input.reliableDonorDays.length > 0
      ? input.reliableDonorDays
      : input.engineeringFallbackDay ? [input.engineeringFallbackDay] : [];
    if (donors.length === 0) throw new ForecastScenarioEvidenceError(
      "recent-behavior requires a complete observed donor or explicit engineering fallback",
    );
    const blockLength = input.scenario.blockLengthDays ?? input.config.blockLengthDays;
    let blockStart = 0;
    return (_date, dayIndex) => {
      if (dayIndex % blockLength === 0) {
        blockStart = Math.floor(input.random.next() * donors.length);
      }
      const donor = donors[(blockStart + (dayIndex % blockLength)) % donors.length];
      return mergeBehavior(donor);
    };
  }
  const scenario = input.scenario;
  const nutritionRegimeZ = input.random.normal();
  const walkingRegimeZ = input.random.normal();
  return (date) => sampledTargetDay({
    central: input.plannedDay(date),
    scenario,
    config: input.config,
    evidence: input.evidence,
    random: input.random,
    nutritionRegimeZ,
    walkingRegimeZ,
  });
}

/** Samples exactly the future-input distribution consumed by the forecast engine. */
export function sampleForecastBehaviorPath(input: {
  scenario: ForecastScenario;
  startDate: string;
  horizonDays: number;
  reliableDonorDays: readonly ForecastBehaviorDay[];
  engineeringFallbackDay?: ForecastBehaviorDay | null;
  evidence: RunForecastInput["variabilityEvidence"];
  config?: Partial<ForecastConfig>;
  random: SeededRandom;
  /** Shared between the paths of one run; computed here when left out. */
  dates?: readonly string[];
  plannedDay?: (date: string) => ForecastBehaviorDay;
}): ForecastBehaviorDay[] {
  const config = resolvedConfig(input.config);
  const sampler = behaviorSampler({
    scenario: input.scenario,
    reliableDonorDays: input.reliableDonorDays,
    engineeringFallbackDay: input.engineeringFallbackDay,
    evidence: input.evidence,
    config,
    random: input.random,
    plannedDay: input.plannedDay ?? plannedDays(input.scenario),
  });
  return (input.dates ?? forecastDates(input.startDate, input.horizonDays)).map(sampler);
}

function toPhysiologyInput(date: string, behavior: ForecastBehaviorDay): PhysiologicalDailyInput {
  const workoutActivity = toForecastWorkoutActivity(behavior.workoutActivity);
  return {
    date,
    ...behavior.nutrition,
    outsideWorkWalkingDistanceKm: behavior.outsideWorkWalkingDistanceKm,
    averageWalkingSpeedKmh: behavior.averageWalkingSpeedKmh,
    strengthTrainingMinutes: strengthMinutesForWorkoutActivity(
      behavior.workoutActivity,
      behavior.strengthTrainingMinutes,
    ),
    ...(workoutActivity === undefined ? {} : { workoutActivity }),
    occupationalActivity: {
      category: null,
      durationHours: 0,
      intervals: behavior.occupation.map((interval: ForecastOccupationInterval) => ({ ...interval })),
    },
    sodiumChangeMgPerDay: 0,
    measuredWeightKg: null,
  };
}

export function empiricalPredictiveSummary(
  values: readonly number[],
  config: Pick<ForecastConfig, "lowerProbability" | "innerLowerProbability" | "innerUpperProbability" | "upperProbability"> = DEFAULT_FORECAST_CONFIG,
): PredictiveSummary {
  if (values.length === 0) throw new Error("predictive summary requires at least one path");
  if (!values.every(Number.isFinite)) throw new Error("predictive summary requires finite values");
  // Every path weighs the same, so this is weightedQuantile with one sort for all five levels.
  const sorted = Float64Array.from(values).sort();
  const quantile = (probability: number) => sorted[Math.max(1, Math.ceil(probability * sorted.length)) - 1]!;
  return {
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    p05: quantile(config.lowerProbability),
    p25: quantile(config.innerLowerProbability),
    median: quantile(0.5),
    p75: quantile(config.innerUpperProbability),
    p95: quantile(config.upperProbability),
  };
}

function* summarizeDates(
  paths: readonly PathDay[][],
  dates: readonly string[],
  config: ForecastConfig,
): Generator<undefined, ForecastDateSummary[]> {
  const result: ForecastDateSummary[] = [];
  for (const [dayIndex, date] of dates.entries()) {
    yield;
    const summaries = Object.fromEntries(METRICS.map((metric) => [
      metric,
      empiricalPredictiveSummary(paths.map((path) => path[dayIndex][metric]), config),
    ])) as unknown as Omit<ForecastDateSummary, "date">;
    const waterSamples = paths.map((path) => path[dayIndex].inBodyWater);
    const water = waterSamples.every((sample) => sample !== undefined)
      ? {
        totalBodyWaterL: waterSamples[0]!.totalBodyWaterL === null ? null : empiricalPredictiveSummary(
          waterSamples.map((sample) => sample!.totalBodyWaterL!), config,
        ),
        intracellularWaterL: waterSamples[0]!.intracellularWaterL === null ? null : empiricalPredictiveSummary(
          waterSamples.map((sample) => sample!.intracellularWaterL!), config,
        ),
        extracellularWaterL: empiricalPredictiveSummary(
          waterSamples.map((sample) => sample!.extracellularWaterL), config,
        ),
        ecwToTbw: waterSamples[0]!.ecwToTbw === null ? null : empiricalPredictiveSummary(
          waterSamples.map((sample) => sample!.ecwToTbw!), config,
        ),
      }
      : undefined;
    result.push({ date, ...summaries, ...(water ? { inBodyWater: water } : {}) });
  }
  return result;
}

function invalidReason(error: unknown): string {
  if (error instanceof Error) return `${error.name}:${error.message}`.slice(0, 200);
  return "unknown-forecast-path-error";
}

export type ForecastInternalArtifacts = {
  result: ForecastResult;
  initialPhysiologicalBodyWeightKg: number;
  terminalPhysiologicalBodyWeightSamplesKg: readonly number[];
};

/** Internal simulation artifacts for consumers that need the empirical paths. */
export function runForecastWithInternalArtifacts(input: RunForecastInput): ForecastInternalArtifacts {
  const steps = forecastSteps(input);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** The same calculation with a pause after every path and summary day, for a caller that shares its thread. */
export function* forecastSteps(input: RunForecastInput): Generator<undefined, ForecastInternalArtifacts> {
  if (!Number.isInteger(input.horizonDays) || input.horizonDays <= 0) {
    throw new RangeError("forecast horizonDays must be a positive integer");
  }
  const config = resolvedConfig(input.config);
  const random = new SeededRandom(input.seed);
  const particles = normalizeParticles(input.initialParticles);
  const startingIndices = particles.length === 1
    ? Array.from({ length: config.pathCount }, () => 0)
    : stratifiedResampleIndices(particles.map(({ weight }) => weight), config.pathCount, random);
  const validPaths: PathDay[][] = [];
  const validStartingIndices: number[] = [];
  const terminalWeightsKg: number[] = [];
  const invalidPathReasons: Record<string, number> = {};
  const pathErrors = input.morningWeight ? createForecastPathErrors(input.morningWeight, input.seed, config.pathCount) : null;
  const dates = forecastDates(input.startDate, input.horizonDays);
  const plannedDay = plannedDays(input.scenario);
  for (const [pathIndex, startingIndex] of startingIndices.entries()) {
    yield;
    const errors = pathErrors?.(pathIndex);
    let state = particles[startingIndex].state;
    const behaviorPath = sampleForecastBehaviorPath({
      scenario: input.scenario,
      startDate: input.startDate,
      horizonDays: input.horizonDays,
      reliableDonorDays: input.reliableDonorDays,
      engineeringFallbackDay: input.engineeringFallbackDay,
      evidence: input.variabilityEvidence,
      config,
      random,
      dates,
      plannedDay,
    });
    const path: PathDay[] = [];
    try {
      const startWeightKg = errors?.startWeightKg ?? input.anchorWeightKg ?? null;
      const observedAnchorOffsetKg = startWeightKg === null ? 0 : startWeightKg - reconstructBodyWeightKg(state);
      const personalization = errors === undefined ? input.personalization : {
        ...input.personalization,
        personalOffsetKcalPerDay: input.personalization.personalOffsetKcalPerDay + errors.burnErrorKcalPerDay,
      };
      let terminalWeightKg = 0;
      for (let dayIndex = 0; dayIndex < input.horizonDays; dayIndex += 1) {
        const date = dates[dayIndex]!;
        const behavior = behaviorPath[dayIndex];
        const result = simulateOneDay({
          state,
          parameters: input.parameters,
          day: toPhysiologyInput(date, behavior),
          options: { ecfPolicy: input.ecfPolicy },
          personalization,
        });
        if (result.status !== "complete") {
          throw new Error(`incomplete:${result.missingFields.join(",")}`);
        }
        // The compartment model is deliberately latent: it can differ from
        // the scale because of water, gut content, and other unmodelled mass.
        // Forecast deltas must nevertheless start from the latest observed
        // weight when one is available. Apply one constant offset to the
        // physiological trajectory instead of changing energy/composition
        // calculations or pretending the observation was a full-day state.
        const glycogenWaterKg = calculateGlycogenAssociatedWaterKg(result.endState.glycogenKg);
        const dayErrors = errors?.nextDay(behavior.nutrition.caloriesKcal);
        terminalWeightKg = result.calculations.endWeightKg + observedAnchorOffsetKg + (dayErrors?.bodyWeightKg ?? 0);
        path.push({
          physiologicalBodyWeightKg: terminalWeightKg + (dayErrors?.readingNoiseKg ?? 0),
          fatMassKg: result.endState.fatMassKg,
          leanTissueKg: result.endState.leanTissueKg,
          glycogenKg: result.endState.glycogenKg,
          glycogenWaterKg,
          glycogenAssociatedMassKg: calculateGlycogenAssociatedMassKg(result.endState.glycogenKg),
          extracellularFluidDeviationLiters: result.endState.extracellularFluidDeviationLiters,
          adaptiveThermogenesisKcalPerDay: result.endState.adaptiveThermogenesisKcalPerDay,
          dynamicRmrKcalPerDay: result.calculations.expenditure.dynamicRmrKcalPerDay,
          tdeeKcalPerDay: result.calculations.expenditure.personalizedTdeeKcalPerDay!,
          energyIntakeKcal: behavior.nutrition.caloriesKcal,
          netActivityKcalPerDay: result.calculations.expenditure.calibratedActivityKcalPerDay!,
          ...(input.inBodyWaterAnchor ? {
            inBodyWater: projectInBodyWaterCompartments({ anchor: input.inBodyWaterAnchor, state: result.endState }),
          } : {}),
        });
        state = result.endState;
      }
      validPaths.push(path);
      terminalWeightsKg.push(terminalWeightKg);
      validStartingIndices.push(startingIndex);
    } catch (error) {
      const reason = invalidReason(error);
      invalidPathReasons[reason] = (invalidPathReasons[reason] ?? 0) + 1;
    }
  }
  if (validPaths.length === 0) throw new Error("all forecast paths were invalid");
  const validFraction = validPaths.length / config.pathCount;
  const futureBehaviorUncertain = input.scenario.mode !== "fixed";
  const degraded = input.initialStateQuality === "degraded"
    || validFraction < 1
    || (futureBehaviorUncertain && input.variabilityEvidence.source === "engineering-fallback");
  const uniqueStartingStateCount = new Set(startingIndices).size;
  const longHorizonLimited = input.horizonDays > config.longHorizonThresholdDays
    && config.pathCount < config.longHorizonRecommendedPathCount;
  const result: ForecastResult = {
    status: degraded || validFraction < config.minimumValidPathFraction ? "degraded" : "ok",
    forecastVersion: FORECAST_ALGORITHM_VERSION,
    modelVersion: input.modelVersion,
    recoveryVersion: input.recoveryVersion,
    sourceFingerprint: input.sourceFingerprint,
    scenarioFingerprint: input.scenarioFingerprint,
    initialStateQuality: input.initialStateQuality,
    horizonDays: input.horizonDays,
    scenarioProvenance: {
      mode: input.scenario.mode,
      nutrition: input.scenario.mode === "fixed" ? "fixed"
        : input.scenario.mode === "recent-behavior" && input.reliableDonorDays.length === 0 ? "engineering-fallback"
          : input.scenario.mode === "recent-behavior" ? "observed-joint-block-resampling"
          : "joint-target-distribution",
      activity: input.scenario.mode === "fixed" ? "fixed-scheduled"
        : input.scenario.mode === "recent-behavior" && input.reliableDonorDays.length === 0 ? "engineering-fallback"
          : input.scenario.mode === "recent-behavior" ? "observed-joint-block-resampling"
          : "stochastic-adherence",
      donorEvidence: input.variabilityEvidence,
    },
    dates: yield* summarizeDates(validPaths, dates, config),
    diagnostics: {
      seed: input.seed,
      generatedPathCount: config.pathCount,
      validPathCount: validPaths.length,
      invalidPathCount: config.pathCount - validPaths.length,
      invalidPathReasons,
      startingParticleCount: particles.length,
      startingParticleResampling: particles.length === 1 ? "none-single-state" : "stratified",
      uncertaintySources: {
        initialState: particles.length > 1 || pathErrors !== null,
        futureBehavior: futureBehaviorUncertain,
        measurement: pathErrors !== null,
        modelParameters: pathErrors !== null,
      },
      ecfPolicy: input.ecfPolicy,
      ecfLimitation: input.ecfPolicy === "hold-ecf"
        ? "Sodium-driven extracellular-fluid forcing is held; latent scale weight may deviate through unmodeled fluid and gut-content effects."
        : null,
      latentPhysiologicalWeightOnly: true,
      current: true,
      numericalQuality: {
        classification: longHorizonLimited ? "limited-long-horizon" : "standard",
        pathCount: config.pathCount,
        recommendedMinimumPathCount: input.horizonDays > config.longHorizonThresholdDays
          ? config.longHorizonRecommendedPathCount : DEFAULT_FORECAST_CONFIG.pathCount,
        pathCountAdequateForHorizon: !longHorizonLimited,
        uniqueStartingStateCount,
        availableStartingStateCount: particles.length,
        outerQuantileRankStandardErrorProbability: Math.sqrt(
          config.lowerProbability * (1 - config.lowerProbability) / config.pathCount,
        ),
        note: "Numerical Monte Carlo quality is separate from physiological predictive uncertainty; intervals are not widened by this diagnostic.",
      },
    },
  };
  const initialPhysiologicalBodyWeightKg = empiricalPredictiveSummary(
    validStartingIndices.map((index) => input.morningWeight?.levelKg ?? input.anchorWeightKg
      ?? reconstructBodyWeightKg(particles[index].state)),
  ).median;
  return {
    result,
    initialPhysiologicalBodyWeightKg,
    // Body weight without the noise of one scale reading: a goal is about the body, not one reading.
    terminalPhysiologicalBodyWeightSamplesKg: terminalWeightsKg,
  };
}

export function runForecast(input: RunForecastInput): ForecastResult {
  return runForecastWithInternalArtifacts(input).result;
}
