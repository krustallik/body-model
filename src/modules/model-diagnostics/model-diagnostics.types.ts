import type { PersonalizationCalibrationStatus } from "@/model/personalization-calibration";

export type DiagnosticLevel = "good" | "limited" | "blocked" | "informational";

export type DiagnosticGate = {
  id: "offset-observations" | "offset-span" | "full-observations" | "full-span" | "activity-standard-deviation" | "activity-coefficient-of-variation";
  current: number | null;
  required: number;
  unit: "observations" | "days" | "kcal/day-sd" | "coefficient-of-variation";
  met: boolean;
};

export type DiagnosticsDto = {
  refreshPending?: boolean;
  refreshScheduledFor?: string | null;
  /** Workouts after the saved model's last day; activeEnergyKcal comes from the workout record, not the model. */
  unsavedWorkouts?: { count: number; activeEnergyKcal: number | null; fromDate: string } | null;
  /** Which days the saved model holds and which of them are counted as current (display only). */
  coverage?: { startDate: string; savedThroughDate: string | null; currentThroughDate: string | null; staleFromDate: string | null; savedAt: string };
  episode: { id: number; modelVersion: string; timezone: string; startDate: string; latestModeledDate: string | null; updatedAt: string };
  currentState: {
    level: DiagnosticLevel;
    status: "available" | "awaiting-recovery" | "unavailable";
    source: "deterministic" | "recovered" | "degraded" | null;
    predictedWeightKg: number | null;
    filteredWeightKg: number | null;
    fatMassKg: number | null;
    /**
     * Hall lean-tissue compartment only — excludes glycogen-associated mass
     * and extracellular fluid. Not FFM and not skeletal muscle.
     */
    leanTissueKg: number | null;
    /**
     * Residual Hall compartments that complete body weight:
     * predictedWeightKg − fatMassKg − leanTissueKg
     * (= glycogen + glycogen water + ECF mass).
     */
    glycogenAndExtracellularFluidMassKg: number | null;
    dynamicRmrKcalPerDay: number | null;
    modeledTdeeKcalPerDay: number | null;
  };
  experimentalEnergySummary?: {
    restingRmrKcalPerDay: number | null;
    recentTypicalMaintenanceKcalPerDay: number | null;
    /** @deprecated Legacy UTC-day API field; the Diagnostics UI intentionally does not present it. */
    todayEstimatedExpenditureKcalPerDay: number | null;
    latestModeledExpenditureKcalPerDay: number | null;
    typicalMaintenanceEligibleDays: number;
    typicalMaintenanceWindowDays: 28;
  } | null;
  /** Mean modeled expenditure over the last 7, 14 and 28 days that end at the latest modeled expenditure day. */
  energyWindows?: Array<{
    days: 7 | 14 | 28;
    maintenanceKcalPerDay: number | null;
    restingKcalPerDay: number | null;
    eligibleDays: number;
  }>;
  energyHistory: {
    latestModeledDay: { date: string; status: "complete" | "incomplete"; expenditureKcalPerDay: number | null } | null;
    previousCompletedDays: Array<{ date: string; expenditureKcalPerDay: number | null }>;
  };
  dataContinuity: {
    level: DiagnosticLevel;
    recentWindowDays: 28;
    windowStartDate: string | null;
    windowEndDate: string | null;
    modeledDayCount: number;
    completeDayCount: number;
    incompleteDayCount: number;
    nutrition: { observedDayCount: number; recordedDayCount: number; imputedDayCount: number; unresolvedDayCount: number };
    weightObservationCount: number;
    unknownIntervalCount: number;
    unresolvedDayCount: number;
    noWorkIntervalSemantics: "zero-occupational-work-not-missing";
    fullHistory: {
      startDate: string;
      endDate: string | null;
      calendarDayCount: number;
      modeledDayCount: number;
      completeDayCount: number;
      incompleteDayCount: number;
      unmodeledCalendarDayCount: number;
      observedNutritionDayCount: number;
      imputedNutritionDayCount: number;
      unresolvedNutritionDayCount: number;
      weightObservationCount: number;
    };
  };
  personalization: {
    level: DiagnosticLevel;
    status: PersonalizationCalibrationStatus;
    accepted: boolean;
    activeParameters: Array<"personal-offset" | "activity-calibration">;
    calibrationDecision: {
      attemptEligibility: "ineligible" | "offset-only" | "full";
      outcome: "not-attempted" | "invalid" | "rejected" | "accepted-offset" | "accepted-full";
      validation: "not-run" | "failed" | "passed";
      reasons: string[];
    };
    personalOffsetKcalPerDay: number;
    activityCalibration: number;
    initialization: {
      estimatedCorrectionKcalPerDay: number;
      confidence: string;
      appliedCorrectionKcalPerDay: number;
      applied: boolean;
      explanation: string;
    };
    evidence: {
      completeDayCount: number | null;
      observationCount: number | null;
      observationSpanDays: number | null;
      activityStandardDeviationKcalPerDay: number | null;
      activityCoefficientOfVariation: number | null;
    };
    gates: DiagnosticGate[];
    nextGate: DiagnosticGate | null;
    warnings: string[];
  };
  recovery: {
    level: DiagnosticLevel;
    status: "not-required" | "recovered" | "degraded" | "awaiting-observations" | "degenerate" | "stale";
    usableForForecast: boolean;
    observationCount: number | null;
    validParticleFraction: number | null;
    normalizedEffectiveSampleSize: number | null;
    maximumWeight: number | null;
    algorithmVersion: string | null;
    qualityReasons: string[];
    supportWarnings: string[];
    /** `open`: the calculation stops at this gap. A closed gap was bridged by a later InBody report. */
    gaps: Array<{ startDate: string; endDate: string | null; durationDays: number; missingFields: string[]; open: boolean }>;
  };
  forecastReadiness: {
    level: DiagnosticLevel;
    allowed: boolean;
    initialStateSource: "deterministic" | "recovered" | "degraded" | null;
    reasons: string[];
  };
  limitations: Array<{
    id: "latent-state-not-scale-reading" | "future-behavior-conditional" | "measurement-noise-not-modeled" | "parameter-uncertainty-not-modeled" | "hold-ecf" | "long-horizon-numerical-quality";
    scope: "current-state" | "forecast" | "model";
  }>;
};

export type DiagnosticsEvidence = {
  modeledDayCount: number;
  completeDayCount: number;
  incompleteDayCount: number;
  observedNutritionDayCount: number;
  recordedNutritionDayCount: number;
  imputedNutritionDayCount: number;
  unresolvedNutritionDayCount: number;
  weightObservationCount: number;
  fullHistoryWeightObservationCount: number;
  experimentalEnergySummary?: DiagnosticsDto["experimentalEnergySummary"];
  energyHistory?: DiagnosticsDto["energyHistory"];
  energyWindows?: DiagnosticsDto["energyWindows"];
};
