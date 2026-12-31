import type { ExpenditurePersonalization } from "@/model/dynamic-daily-expenditure";
import type {
  EcfSimulationPolicy,
  PhysiologicalSimulatorParameters,
  PhysiologicalSimulatorState,
} from "@/model/physiological-simulator";
import type { InBodyWaterProjectionAnchor } from "./inbody-forecast-baseline";
import type { MorningWeightState } from "@/model/morning-weight/morning-weight-state-v1";
import type { OccupationalCategory } from "@/model/occupational-activity";
import type {
  ForecastWorkoutActivity,
  ForecastWorkoutScheduleByWeekday,
} from "./forecast-workout-scenario";

export const FORECAST_ALGORITHM_VERSION = "bodycast-forecast-v1";
export const EXPERIMENTAL_PRODUCTION_FORECAST_VERSION = "experimental-forecast-v1";
export const EXPERIMENTAL_FORECAST_V2_VERSION = "experimental-forecast-v2" as const;
/**
 * v3 starts from the smoothed morning weight instead of one reading, keeps the
 * resting-burn parameters of the saved history after an InBody report, adds the
 * food still in the gut, and widens the interval by reading and burn errors.
 */
export const EXPERIMENTAL_FORECAST_V3_VERSION = "experimental-forecast-v3" as const;
/**
 * v4 is v3 with the day-to-day spread of protein, fat and carbohydrate taken
 * one by one instead of from one mixed list.
 */
export const EXPERIMENTAL_FORECAST_V4_VERSION = "experimental-forecast-v4" as const;

export type ForecastVersion =
  | typeof FORECAST_ALGORITHM_VERSION
  | typeof EXPERIMENTAL_PRODUCTION_FORECAST_VERSION
  | typeof EXPERIMENTAL_FORECAST_V2_VERSION
  | typeof EXPERIMENTAL_FORECAST_V3_VERSION
  | typeof EXPERIMENTAL_FORECAST_V4_VERSION;

export type ForecastNutrition = {
  caloriesKcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
};

export type ForecastOccupationInterval = {
  category: OccupationalCategory;
  durationHours: number;
  breakDurationHours: number | null;
  workWalkingDistanceKm: number | null;
  averageWalkingSpeedKmh: number | null;
};

export type ForecastBehaviorDay = {
  nutrition: ForecastNutrition;
  outsideWorkWalkingDistanceKm: number;
  averageWalkingSpeedKmh: number;
  strengthTrainingMinutes: number;
  occupation: ForecastOccupationInterval[];
  /**
   * Canonical future/historical workout events using the same production event
   * contract as v6 historical simulation. Optional for legacy minute-only plans.
   */
  workoutActivity?: ForecastWorkoutActivity;
  /**
   * Donor/source feed coverage. true = observed (including empty rest),
   * false/null = missing/legacy. Planned scenarios leave this undefined.
   */
  workoutFeedObserved?: boolean | null;
};

export type ScheduledBehavior = {
  defaultDay: ForecastBehaviorDay;
  byDate?: Record<string, Partial<ForecastBehaviorDay>>;
  /** Legacy minute schedule; ignored for a weekday when workoutsByWeekday has strength events. */
  strengthByWeekday?: Partial<Record<0 | 1 | 2 | 3 | 4 | 5 | 6, number>>;
  /** Canonical weekday workout events (strength, stepper, etc.). */
  workoutsByWeekday?: ForecastWorkoutScheduleByWeekday;
};

export type FixedForecastScenario = {
  mode: "fixed";
  schedule: ScheduledBehavior;
};

export type RecentBehaviorForecastScenario = {
  mode: "recent-behavior";
  donorLookbackDays?: number;
  minimumDonorDays?: number;
  blockLengthDays?: number;
};

export type TargetCenteredForecastScenario = {
  mode: "target-centered";
  schedule: ScheduledBehavior;
  variability?: {
    nutritionLogStandardDeviation?: number;
    macroCompositionLogStandardDeviation?: number;
    walkingLogStandardDeviation?: number;
    strengthAdherenceProbability?: number;
    occupationAdherenceProbability?: number;
  };
};

export type ForecastScenario =
  | FixedForecastScenario
  | RecentBehaviorForecastScenario
  | TargetCenteredForecastScenario;

export type ForecastConfig = {
  pathCount: number;
  lowerProbability: number;
  innerLowerProbability: number;
  innerUpperProbability: number;
  upperProbability: number;
  recentDonorLookbackDays: number;
  minimumReliableDonorDays: number;
  blockLengthDays: number;
  fallbackNutritionLogStandardDeviation: number;
  fallbackMacroCompositionLogStandardDeviation: number;
  fallbackWalkingLogStandardDeviation: number;
  strengthAdherenceProbability: number;
  occupationAdherenceProbability: number;
  minimumValidPathFraction: number;
  longHorizonThresholdDays: number;
  longHorizonRecommendedPathCount: number;
};

export const DEFAULT_FORECAST_CONFIG: ForecastConfig = {
  pathCount: 512,
  lowerProbability: 0.05,
  innerLowerProbability: 0.25,
  innerUpperProbability: 0.75,
  upperProbability: 0.95,
  recentDonorLookbackDays: 56,
  minimumReliableDonorDays: 14,
  blockLengthDays: 7,
  fallbackNutritionLogStandardDeviation: 0.25,
  fallbackMacroCompositionLogStandardDeviation: 0.12,
  fallbackWalkingLogStandardDeviation: 0.35,
  strengthAdherenceProbability: 0.8,
  occupationAdherenceProbability: 0.9,
  minimumValidPathFraction: 0.9,
  longHorizonThresholdDays: 180,
  longHorizonRecommendedPathCount: 1_024,
};

export type ForecastInitialParticle = {
  state: PhysiologicalSimulatorState;
  weight: number;
  sourceParticleIndex?: number;
};

export type ForecastInitialStateQuality =
  | "deterministic"
  | "recovered"
  | "bootstrap"
  | "degraded"
  | "awaiting"
  | "degenerate";

export type ForecastVariabilityEvidence = {
  donorDayCount: number;
  source: "observed-history" | "engineering-fallback" | "explicit-scenario";
  nutritionLogStandardDeviation: number;
  macroCompositionLogStandardDeviation: number;
  walkingLogStandardDeviation: number;
};

export type PredictiveSummary = {
  mean: number;
  p05: number;
  p25: number;
  median: number;
  p75: number;
  p95: number;
};

export type ForecastDateSummary = {
  date: string;
  physiologicalBodyWeightKg: PredictiveSummary;
  fatMassKg: PredictiveSummary;
  leanTissueKg: PredictiveSummary;
  glycogenKg: PredictiveSummary | null;
  glycogenWaterKg: PredictiveSummary | null;
  glycogenAssociatedMassKg: PredictiveSummary | null;
  extracellularFluidDeviationLiters: PredictiveSummary;
  adaptiveThermogenesisKcalPerDay: PredictiveSummary;
  dynamicRmrKcalPerDay: PredictiveSummary;
  tdeeKcalPerDay: PredictiveSummary;
  energyIntakeKcal: PredictiveSummary;
  netActivityKcalPerDay: PredictiveSummary;
  /** Present only when an as-of InBody water reference can anchor compartments. */
  inBodyWater?: {
    totalBodyWaterL: PredictiveSummary | null;
    intracellularWaterL: PredictiveSummary | null;
    extracellularWaterL: PredictiveSummary;
    ecwToTbw: PredictiveSummary | null;
  };
};

export type ForecastResult = {
  status: "ok" | "degraded" | "insufficient-scenario-evidence";
  forecastVersion: ForecastVersion;
  modelVersion: string;
  recoveryVersion: string | null;
  sourceFingerprint: string;
  scenarioFingerprint: string;
  initialStateQuality: ForecastInitialStateQuality;
  experimentalQuality?: "standard" | "limited-history" | "bootstrap" | "degraded" | "unavailable";
  experimentalProvenance?: {
    source: "observed-history" | "engineering-fallback" | "profile-bootstrap" | "unavailable";
    nutritionSource?: "complete-recent-donor" | "episode-engineering-fallback" | "explicit-scenario";
    nutritionFallback?: ForecastNutrition | null;
    nutritionUncertainty?: Pick<ForecastVariabilityEvidence,
      "nutritionLogStandardDeviation" | "macroCompositionLogStandardDeviation">;
    anchor: "observed-weight" | "profile-weight" | "none";
    reasons: string[];
    improvements: string[];
  };
  experimentalCurrent?: {
    modeledWeightKg: number | null;
    glycogenKg?: number | null;
    fatMassKg: number | null;
    slowNonFatKg: number | null;
    glycogenWaterKg: number | null;
    transientWaterKg: number | null;
    restingRmrKcalPerDay: number | null;
    typicalMaintenanceKcalPerDay: number | null;
    latestExpenditureKcalPerDay: number | null;
    eligibleDays: number;
    requestedWindowDays: number;
    physicalGlycogenProvenance?: "production-daily-model-state" | "episode-initial-state";
  };
  /** What the forecast learned from this person's own weigh-ins (v3). */
  personal?: { readingCount: number; gutKgPer1000Kcal: number; burnErrorSdKcalPerDay: number };
  horizonDays: number;
  scenarioProvenance: {
    mode: ForecastScenario["mode"];
    nutrition: "fixed" | "joint-target-distribution" | "observed-joint-block-resampling" | "engineering-fallback";
    activity: "fixed-scheduled" | "stochastic-adherence" | "observed-joint-block-resampling" | "engineering-fallback";
    donorEvidence: ForecastVariabilityEvidence;
  };
  dates: ForecastDateSummary[];
  diagnostics: {
    seed: number;
    generatedPathCount: number;
    validPathCount: number;
    invalidPathCount: number;
    invalidPathReasons: Record<string, number>;
    startingParticleCount: number;
    startingParticleResampling: "none-single-state" | "stratified";
    uncertaintySources: {
      initialState: boolean;
      futureBehavior: boolean;
      measurement: boolean;
      modelParameters: boolean;
    };
    ecfPolicy: EcfSimulationPolicy;
    ecfLimitation: string | null;
    latentPhysiologicalWeightOnly: true;
    current: true;
    numericalQuality: {
      classification: "standard" | "limited-long-horizon";
      pathCount: number;
      recommendedMinimumPathCount: number;
      pathCountAdequateForHorizon: boolean;
      uniqueStartingStateCount: number;
      availableStartingStateCount: number;
      outerQuantileRankStandardErrorProbability: number;
      note: string;
    };
  };
};

export type ForecastBlockedResult = {
  status: "initial-state-unreliable" | "initial-state-unavailable";
  forecastVersion: ForecastVersion;
  modelVersion: string;
  recoveryVersion: string | null;
  initialStateQuality: "degenerate" | "awaiting";
  reason: string;
  reasonCode?: "unified-v4-not-current" | "physical-glycogen-unavailable" | "production-glycogen-null" | "nutrition-evidence-unavailable" | "inbody-baseline-unavailable";
};

export type RunForecastInput = {
  seed: number;
  startDate: string;
  horizonDays: number;
  modelVersion: string;
  recoveryVersion: string | null;
  sourceFingerprint: string;
  scenarioFingerprint: string;
  initialStateQuality: Exclude<ForecastInitialStateQuality, "awaiting" | "degenerate">;
  initialParticles: readonly ForecastInitialParticle[];
  /** Latest observed scale weight used only to anchor the future trajectory. */
  anchorWeightKg?: number | null;
  /** v3: smoothed morning weight with its errors. Replaces `anchorWeightKg` and the exact interval. */
  morningWeight?: MorningWeightState | null;
  parameters: PhysiologicalSimulatorParameters;
  personalization: ExpenditurePersonalization;
  ecfPolicy: EcfSimulationPolicy;
  /** Dated report anchor for forecast-only water compartment projections. */
  inBodyWaterAnchor?: InBodyWaterProjectionAnchor | null;
  scenario: ForecastScenario;
  reliableDonorDays: readonly ForecastBehaviorDay[];
  engineeringFallbackDay?: ForecastBehaviorDay | null;
  variabilityEvidence: ForecastVariabilityEvidence;
  config?: Partial<ForecastConfig>;
};
