import type { PersonalizationCalibrationStatus } from "@/model/personalization-calibration";
import type { PersistedEnergyResolutionV1 } from "@/model/activity/canonical-activity-policy-v1";
import type {
  EcfSimulationPolicy,
  PhysiologicalSimulatorParameters,
  PhysiologicalSimulatorState,
} from "@/model/physiological-simulator";

export type ModelProfileSource = {
  id: number;
  sex: "male" | "female";
  dateOfBirth: string;
  heightCm: number;
};

export type ModelHealthDaySource = {
  date: string;
  weightKg: number | null;
  bodyFatPercent: number | null;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  nutritionSource?: "phone" | "diary";
  nutritionSourceRevision?: "nutrition-source-selection-v1";
  averageWalkingSpeedKmh: number | null;
  walkingDistanceKm: number | null;
  strengthTrainingMinutes: number | null;
  /**
   * Persisted at sync for this calendar day only.
   * true = workout feed observed; false = unavailable; null = legacy unknown.
   */
  workoutFeedObserved: boolean | null;
};

export type ModelSnapshotSource = {
  id: number;
  date: string;
  receivedAt: Date;
  syncedAt: Date | null;
  steps: number | null;
  walkingDistanceKm: number | null;
};

/** Modern non-cumulative Apple Health motion record. */
export type ModelActivityIntervalSource = {
  id: number;
  date: string;
  metric: "steps" | "walking-distance-km";
  startAt: Date;
  endAt: Date;
  value: number;
};

export type ModelHeartRateSampleSource = {
  date: string;
  timestamp: Date;
  bpm: number;
  source: string;
};

export type ModelWorkIntervalSource = {
  id: number;
  date: string;
  startAt: Date;
  endAt: Date;
  timezone: string;
  category: string;
  breakMinutes: number | null;
};

export type ModelWorkoutSource = {
  id: number;
  date: string;
  externalId: string | null;
  /** Stable sync or manual identity. Present when loaded from Workout. */
  sourceIdentity?: string;
  type: string;
  startAt: Date;
  endAt: Date;
  durationMinutes: number | null;
  energyKcal: number | null;
  activeEnergyKcal: number | null;
  /** Declared MS100 steps. Absent is distinct from an Apple step sample. */
  manualStepCount?: number | null;
  manualActiveEnergyKcal?: number | null;
  bodyCastEstimateKcal?: number | null;
  bodyCastEstimateFresh?: boolean;
  strengthSessionCompleted?: boolean;
  mechanicalStepperKcal?: number | null;
  canonicalEnergyResolution?: PersistedEnergyResolutionV1 | null;
};

export type HistoricalModelSources = {
  days: ModelHealthDaySource[];
  snapshots: ModelSnapshotSource[];
  /** Optional to keep historical fixtures and legacy source sets compatible. */
  activityIntervals?: ModelActivityIntervalSource[];
  workIntervals: ModelWorkIntervalSource[];
  /** Present for workout-aware loaders; empty array preserves legacy fixtures. */
  workouts?: ModelWorkoutSource[];
  /** Optional in old source fixtures; values are matched to exact workout intervals. */
  heartRateSamples?: ModelHeartRateSampleSource[];
  /** Completed or active web strength sessions that are not a Garmin workout. */
  webOnlyStrengthSessions?: WebOnlyStrengthSource[];
  /** Open or confirmed stepper reconciliation. Rejected links are omitted. */
  reconciliationLinks?: ReconciliationLinkSource[];
  /** The person's notes on how much they ate on days without a food record. */
  intakeMarks?: import("@/modules/nutrition-source/intake-mark").IntakeMark[];
};

export type WebOnlyStrengthSource = {
  sessionId: number;
  date: string;
  status: string;
  revision: number;
  startAt: Date;
  endAt: Date;
  bodyCastEstimateKcal: number | null;
  bodyCastEstimateFresh?: boolean;
  inputFingerprint: string | null;
  canonicalEnergyResolution?: PersistedEnergyResolutionV1 | null;
};

export type ReconciliationLinkSource = {
  groupId: number;
  status: "pending" | "ambiguous" | "confirmed";
  evaluationRevision: number;
  policyVersion: string;
  sourceRevision: string | null;
  provisionalWorkoutId: number | null;
  manualWorkoutId: number;
  garminWorkoutId: number;
  /**
   * Pending pairs omit Garmin energy so the unresolved pair contributes once
   * from the provisional manual record. Confirmed pairs keep Garmin (canonical).
   */
  suppressGarminEnergy: boolean;
  /**
   * Confirmed pairs omit manual energy (audit-only). Ambiguous pairs suppress
   * every member instead of choosing one by id.
   */
  suppressManualEnergy: boolean;
};

export type MaintenanceBaselineDiagnostics = {
  method: "median-with-theil-sen-weight-stability" | "quality-ranked-variable-window-v5";
  windowStartDate: string;
  windowEndDate: string;
  windowDays: number;
  completeNutritionDayCount: number;
  weightObservationCount: number;
  weightObservationSpanDays: number;
  medianWeightKg: number;
  weightTrendKgPerWeek: number;
  weightTrendPercentPerWeek: number;
  maximumAbsoluteWeightTrendPercentPerWeek: number;
  weightTrendDirection?: "loss" | "stable" | "gain";
};

export type MaintenanceBaseline = {
  baselineEnergyIntakeKcalPerDay: number;
  baselineCarbIntakeG: number;
  fallbackNutrition: NutritionVector;
  diagnostics: MaintenanceBaselineDiagnostics;
};

export type NutritionVector = {
  caloriesKcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
};

export type NutritionSource =
  | "observed"
  | "imputed-local"
  | "imputed-fallback"
  | "missing";

export type NutritionDependency = "observed" | "imputed-direct" | "imputed-downstream";

export type NutritionProvenance = {
  source: NutritionSource;
  method: "local-joint-donor" | "frozen-baseline-joint-donor" | "recent-mean-before-gap" | null;
  referenceDayCount: number;
  gapLength: number;
  referenceDates: string[];
  observedFields: (keyof NutritionVector)[];
  imputedFields: (keyof NutritionVector)[];
  referenceCaloriesMedian: number | null;
  referenceCaloriesMad: number | null;
  referenceMacroMadG: {
    proteinG: number;
    fatG: number;
    carbsG: number;
  } | null;
  dependency: NutritionDependency;
};

export type PreparedEpisodeInitialization = {
  profileId: number;
  startDate: string;
  timezone: string;
  modelVersion: string;
  ecfPolicy: EcfSimulationPolicy;
  baseline: MaintenanceBaseline;
  initialState: PhysiologicalSimulatorState;
  simulatorParameters: PhysiologicalSimulatorParameters;
  initialRmrKcalPerDay: number;
  bodyFatObservationCount: number;
  bodyFatSpreadPercent: number;
  nutritionMaxBridgeDays: number;
  observedReferenceNutrition?: NutritionVector;
  energyHomeostasisReferenceKcalPerDay?: number;
  glycogenReferenceCarbIntakeG?: number;
  initialPersonalOffsetKcalPerDay?: number;
  appliedPersonalOffsetKcalPerDay?: number;
  initializationApplicationReason?: "strong-estimate-applied" | "weak-estimate-not-applied" | "insufficient-not-applied" | "validated-default-zero";
  initializationStatus?: "strong" | "weak" | "insufficient";
  initializationDiagnostics?: unknown;
};

export type PersistedEpisode = {
  id: number;
  profileId: number;
  startDate: string;
  timezone: string;
  modelVersion: string;
  active: boolean;
  ecfPolicy: EcfSimulationPolicy;
  baselineEnergyIntakeKcalPerDay: number;
  baselineCarbIntakeG: number;
  baselineNutritionFallback: NutritionVector | null;
  nutritionMaxBridgeDays: number;
  baselineWindowStartDate: string;
  baselineWindowEndDate: string;
  baselineNutritionDayCount: number;
  baselineWeightObservationCount: number;
  baselineWeightTrendKgPerWeek: number;
  baselineWeightTrendPercentPerWeek: number;
  initialState: PhysiologicalSimulatorState;
  simulatorParameters: PhysiologicalSimulatorParameters;
  initialRmrKcalPerDay: number;
  personalOffsetKcalPerDay: number;
  activityCalibration: number;
  calibrationStatus: PersonalizationCalibrationStatus;
  calibrationDiagnostics: unknown;
  initialPersonalOffsetKcalPerDay?: number;
  initializationStatus?: string | null;
  initializationDiagnostics?: unknown;
  latestModeledDate: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ModelDaySourceQuality = {
  status:
    | "complete"
    | "missing-nutrition"
    | "missing-activity"
    | "work-reconstruction-unavailable";
  issues: string[];
  workIntervalCount: number;
  workWalkingDistanceKm: number | null;
  outsideWorkWalkingDistanceKm: number | null;
  sourceObservationFields: string[];
  /** Present when this day's saved state was reset to a dated InBody report. */
  inBodyAnchor?: {
    measurementId: number;
    measuredOn: string;
    deviceModel: string;
    extracellularWaterAnchored: boolean;
    /** Set on a report-only day: the day whose end-of-day glycogen was carried over. */
    glycogenCarriedFrom?: string | null;
  };
  workWalkingReconstruction?: Array<{
    intervalId: number;
    distanceKm: number | null;
    reason: "insufficient-data" | "gap-too-large" | "counter-decreased" | null;
    startMethod: "exact" | "interpolated" | "nearest" | "interval-overlap" | null;
    endMethod: "exact" | "interpolated" | "nearest" | "interval-overlap" | null;
  }>;
  workBreaks?: Array<{
    intervalId: number;
    breakMinutes: number | null;
    source: "user-entered" | "legacy-unreported";
  }>;
  nutrition: NutritionProvenance;
  /** Present when the day had no walking distance and the person's usual walk was used. */
  activityGap?: import("./activity-gap-bridge").ActivityGapProvenanceV1;
  /** The person's own "how much did I eat" note for a day without any food record. */
  intakeMark?: import("@/modules/nutrition-source/intake-mark").IntakeMarkLevel;
  /** Present when a gap of up to a month was filled or fitted to the scale (v8 on). */
  scaleFitGap?: import("./scale-fit-gap-bridge").ScaleFitGapProvenanceV1;
  /** v6 Stair Climbing overlap diagnostics; provenance only. */
  stairWalkingOverlap?: import("@/model/activity/stair-walking-overlap").StairOverlapDiagnostic[];
  /** v7 per-workout selected active-energy methods and HR decision provenance. */
  workoutEnergyResolution?: import("@/model/activity/workout-energy").WorkoutEnergyResolutionSummaryV1;
  /** Set when a long distance sample was placed in time by the timed steps. */
  walkingDistanceTiming?: typeof import("@/model/activity/distance-by-steps-v1").DISTANCE_BY_STEPS_V1;
  workoutCount?: number;
  /** true when sync persisted workout-feed coverage for this day. */
  workoutFeedObserved?: boolean;
  /** Present only for the staged selection-v1 physiology path. */
  selectionV1?: {
    massSource: "same-day-observed" | "unified-start-of-day" | "unavailable";
    distanceComplete: boolean;
    distanceConflicted: boolean;
    partialCoverage: boolean;
    knownAcceptedSubtotalKm: number | null;
    historicalDonorEligible: boolean;
    invalidatedDates: string[];
    calculationPolicyVersion?: string;
    energyCoverage?: {
      knownSubtotalKcal: number;
      unknownEventCount: number;
      fullCoverage: boolean;
    } | null;
  };
};

export type BuiltSimulationDay = {
  input: import("@/model/physiological-simulator").PhysiologicalDailyInput;
  sourceQuality: ModelDaySourceQuality;
};

export type UnknownIntervalWrite = {
  startDate: string;
  lastUnknownDate: string;
  endDate: string | null;
  anchorDate: string | null;
  firstPostGapObservationDate: string | null;
  postGapObservedDayCount: number;
  postGapObservationDates: string[];
  missingTransitionFields: string[];
  /** False when a later dated InBody report closed the run; its days stay unknown. */
  recoveryRequired: boolean;
};

export type UnknownIntervalDto = UnknownIntervalWrite & {
  id: number;
  durationDays: number;
  open: boolean;
};

export type DailyModelStateWrite = {
  date: string;
  status: "complete" | "incomplete" | "blocked";
  dataQuality: "observed" | "estimated" | "incomplete" | "blocked";
  nutrition: NutritionProvenance;
  sourceQuality: ModelDaySourceQuality;
  missingFields: string[];
  modelVersion: string;
  startWeightKg: number | null;
  endWeightKg: number | null;
  fatMassKg: number | null;
  leanTissueKg: number | null;
  glycogenKg: number | null;
  extracellularFluidDeviationLiters: number | null;
  dynamicRmrKcalPerDay: number | null;
  tefKcalPerDay: number | null;
  activityKcalPerDay: number | null;
  adaptiveThermogenesisKcalPerDay: number | null;
  energyIntakeKcal: number | null;
  energyExpenditureKcal: number | null;
  energyBalanceKcal: number | null;
  deltaFatKg: number | null;
  deltaLeanTissueKg: number | null;
  deltaGlycogenKg: number | null;
  filteredWeightKg: number | null;
  weightFilterVarianceKg2: number | null;
};

export type ModelStatusDto = {
  episodeId: number;
  episodeStartDate: string;
  /** Episode timezone used to decide whether a new local day is complete. */
  timezone?: string;
  productionCurrent: boolean;
  productionDirtyFromDate: string | null;
  latestModeledDate: string | null;
  /** Display only: the latest saved complete day, even while it waits for a recalculation. */
  savedLatestModeledDate?: string | null;
  modelVersion: string;
  calibrationStatus: PersonalizationCalibrationStatus | null;
  personalOffsetKcalPerDay: number | null;
  activityCalibration: number | null;
  daysModeled: number;
  incompleteDays: number;
  observedNutritionDays: number;
  imputedNutritionDays: number;
  unbridgeableNutritionDays: number;
  currentPredictedWeightKg: number | null;
  currentFilteredWeightKg: number | null;
  currentFatMassKg: number | null;
  currentLeanTissueKg: number | null;
  currentDynamicRmrKcalPerDay: number | null;
  currentModeledTdeeKcalPerDay: number | null;
  /** A live worker is recalculating right now. Queued writes do not set this. */
  refreshRunning?: boolean;
  /** Next daily slot for a queued recalculation; null when nothing is waiting for a future slot. */
  refreshScheduledFor?: string | null;
  continuityStatus: "resolved" | "awaiting-recovery";
  lastResolvedDate: string | null;
  recoveryRequired: boolean;
  unknownIntervalCount: number;
  unresolvedDayCount: number;
  postGapObservedDayCount: number;
  unknownIntervals: UnknownIntervalDto[];
};
