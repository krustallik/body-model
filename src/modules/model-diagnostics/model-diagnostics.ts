import {
  DEFAULT_PERSONALIZATION_CALIBRATION_CONFIG as calibrationConfig,
  type CalibrationDiagnostics,
  type PersonalizationCalibrationStatus,
} from "@/model/personalization-calibration";
import type { ModelStatusDto, PersistedEpisode } from "@/modules/model-episodes/model-episode.types";
import { calendarDayIndex } from "@/modules/model-episodes/model-calendar";
import type { DiagnosticsDto, DiagnosticsEvidence, DiagnosticGate } from "./model-diagnostics.types";

type RecoverySnapshot = {
  algorithmVersion: string;
  status: string;
  observationCount: number;
  validParticleCount: number;
  generatedParticleCount: number;
  normalizedEffectiveSampleSize: number;
  maximumWeight: number;
  diagnostics: unknown;
  posteriorSummary: unknown;
  stale: boolean;
} | null;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function calibrationDiagnostics(value: unknown): Partial<CalibrationDiagnostics> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const candidate = record.scientificCalibration;
  return candidate && typeof candidate === "object" && !Array.isArray(candidate)
    ? candidate as Partial<CalibrationDiagnostics>
    : record as Partial<CalibrationDiagnostics>;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function personalizationDiagnostics(input: {
  status: PersonalizationCalibrationStatus;
  personalOffsetKcalPerDay: number;
  activityCalibration: number;
  diagnostics: unknown;
}): Omit<DiagnosticsDto["personalization"], "initialization"> {
  const d = calibrationDiagnostics(input.diagnostics);
  const observationCount = finite(d.observationCount);
  const observationSpanDays = finite(d.observationSpanDays);
  const activitySd = finite(d.activityStandardDeviationKcalPerDay);
  const activityCv = finite(d.activityCoefficientOfVariation);
  const gates: DiagnosticGate[] = [
    { id: "offset-observations", current: observationCount, required: calibrationConfig.minOffsetObservationCount, unit: "observations", met: observationCount !== null && observationCount >= calibrationConfig.minOffsetObservationCount },
    { id: "offset-span", current: observationSpanDays, required: calibrationConfig.minOffsetObservationSpanDays, unit: "days", met: observationSpanDays !== null && observationSpanDays >= calibrationConfig.minOffsetObservationSpanDays },
    { id: "full-observations", current: observationCount, required: calibrationConfig.minFullObservationCount, unit: "observations", met: observationCount !== null && observationCount >= calibrationConfig.minFullObservationCount },
    { id: "full-span", current: observationSpanDays, required: calibrationConfig.minFullObservationSpanDays, unit: "days", met: observationSpanDays !== null && observationSpanDays >= calibrationConfig.minFullObservationSpanDays },
    { id: "activity-standard-deviation", current: activitySd, required: calibrationConfig.minActivityStandardDeviationKcalPerDay, unit: "kcal/day-sd", met: activitySd !== null && activitySd >= calibrationConfig.minActivityStandardDeviationKcalPerDay },
    { id: "activity-coefficient-of-variation", current: activityCv, required: calibrationConfig.minActivityCoefficientOfVariation, unit: "coefficient-of-variation", met: activityCv !== null && activityCv >= calibrationConfig.minActivityCoefficientOfVariation },
  ];
  const activeParameters: DiagnosticsDto["personalization"]["activeParameters"] = [];
  if (input.status === "offset-only" || input.status === "fully-calibrated") activeParameters.push("personal-offset");
  if (input.status === "fully-calibrated") activeParameters.push("activity-calibration");
  const accepted = input.status === "offset-only" || input.status === "fully-calibrated";
  const offsetReady = gates[0].met && gates[1].met;
  const fullReady = gates.every((gate) => gate.met);
  const warnings = stringList(d.warnings);
  const nextGate = !offsetReady ? gates.find((gate) => !gate.met && (gate.id === "offset-observations" || gate.id === "offset-span")) ?? null
    : gates.find((gate) => !gate.met && (gate.id === "full-observations" || gate.id === "full-span" || gate.id.startsWith("activity-"))) ?? null;
  const outcome: DiagnosticsDto["personalization"]["calibrationDecision"]["outcome"] = input.status === "invalid-history"
    ? "invalid"
    : input.status === "offset-only"
      ? "accepted-offset"
      : input.status === "fully-calibrated"
        ? "accepted-full"
        : input.status === "defaults-retained"
          ? "rejected"
          : "not-attempted";
  return {
    level: accepted ? "good" : input.status === "invalid-history" ? "blocked" : "limited",
    status: input.status,
    accepted,
    activeParameters,
    calibrationDecision: {
      attemptEligibility: fullReady ? "full" : offsetReady ? "offset-only" : "ineligible",
      outcome,
      validation: accepted ? "passed"
        : warnings.includes("validation-improvement-too-small") ? "failed" : "not-run",
      reasons: warnings,
    },
    personalOffsetKcalPerDay: input.personalOffsetKcalPerDay,
    activityCalibration: input.activityCalibration,
    evidence: {
      completeDayCount: finite(d.completeDayCount), observationCount, observationSpanDays,
      activityStandardDeviationKcalPerDay: activitySd,
      activityCoefficientOfVariation: activityCv,
    },
    gates,
    nextGate,
    warnings,
  };
}

export const MODEL_DIAGNOSTICS_RECENT_WINDOW_DAYS = 28;

export function hasDiagnosticsCurrentEstimate(input: {
  recoveryUsable: boolean;
  predictedWeightKg: number | null;
  latestModeledDate: string | null;
}): boolean {
  return input.recoveryUsable
    && input.predictedWeightKg !== null
    && input.latestModeledDate !== null;
}

function recoveryDiagnostics(value: unknown): { validParticleFraction: number | null; qualityReasons: string[]; supportWarnings: string[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { validParticleFraction: null, qualityReasons: [], supportWarnings: [] };
  const d = value as Record<string, unknown>;
  return { validParticleFraction: finite(d.validParticleFraction), qualityReasons: stringList(d.qualityReasons), supportWarnings: stringList(d.supportWarnings) };
}

function posteriorMedians(value: unknown): { bodyWeightKg: number | null; fatMassKg: number | null; leanTissueKg: number | null } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { bodyWeightKg: null, fatMassKg: null, leanTissueKg: null };
  const summary = value as Record<string, unknown>;
  const median = (key: string) => {
    const item = summary[key];
    return item && typeof item === "object" && !Array.isArray(item)
      ? finite((item as Record<string, unknown>).median) : null;
  };
  return { bodyWeightKg: median("bodyWeightKg"), fatMassKg: median("fatMassKg"), leanTissueKg: median("leanTissueKg") };
}

export function buildDiagnosticsDto(input: {
  episode: PersistedEpisode;
  status: ModelStatusDto;
  evidence: DiagnosticsEvidence;
  windowStartDate: string | null;
  recovery: RecoverySnapshot;
  unsavedWorkouts?: { count: number; activeEnergyKcal: number | null; fromDate: string } | null;
  /** The saved model predates the version the forecast starts from; the next recalculation moves it. */
  forecastVersionPending?: boolean;
}): DiagnosticsDto {
  const { episode, status, evidence } = input;
  const needsRecovery = status.recoveryRequired;
  const recoveryDetails = recoveryDiagnostics(input.recovery?.diagnostics);
  const recoveryStatus: DiagnosticsDto["recovery"]["status"] = !needsRecovery ? "not-required"
    : !input.recovery ? "awaiting-observations"
      : input.recovery.stale ? "stale"
        : input.recovery.status === "recovered" || input.recovery.status === "degraded" || input.recovery.status === "degenerate" || input.recovery.status === "awaiting-observations"
          ? input.recovery.status : "degenerate";
  const usable = recoveryStatus === "not-required" || recoveryStatus === "recovered" || recoveryStatus === "degraded";
  const source = recoveryStatus === "not-required" ? "deterministic"
    : recoveryStatus === "recovered" ? "recovered"
      : recoveryStatus === "degraded" ? "degraded" : null;
  const recoveredState = posteriorMedians(input.recovery?.posteriorSummary);
  const currentWeightKg = source === "deterministic" ? status.currentPredictedWeightKg
    : source === "recovered" || source === "degraded" ? recoveredState.bodyWeightKg : null;
  const currentFatMassKg = source === "deterministic" ? status.currentFatMassKg
    : source === "recovered" || source === "degraded" ? recoveredState.fatMassKg : null;
  const currentLeanTissueKg = source === "deterministic" ? status.currentLeanTissueKg
    : source === "recovered" || source === "degraded" ? recoveredState.leanTissueKg : null;
  const hasCurrentState = hasDiagnosticsCurrentEstimate({
    recoveryUsable: usable,
    predictedWeightKg: currentWeightKg,
    latestModeledDate: status.latestModeledDate,
  });
  const forecastAllowed = usable && hasCurrentState && input.forecastVersionPending !== true;
  const currentStatus = !hasCurrentState ? "unavailable" : usable ? "available" : "awaiting-recovery";
  const glycogenAndExtracellularFluidMassKg = hasCurrentState
    && currentWeightKg !== null
    && currentFatMassKg !== null
    && currentLeanTissueKg !== null
    ? currentWeightKg - currentFatMassKg - currentLeanTissueKg
    : null;
  const personalization = personalizationDiagnostics({
    status: episode.calibrationStatus,
    personalOffsetKcalPerDay: episode.personalOffsetKcalPerDay,
    activityCalibration: episode.activityCalibration,
    diagnostics: episode.calibrationDiagnostics,
  });
  const initializationConfidence = episode.initializationStatus ?? "insufficient";
  const fullHistoryStartDate = episode.startDate;
  const fullHistoryEndDate = status.latestModeledDate;
  const fullHistoryCalendarDayCount = fullHistoryEndDate && fullHistoryEndDate >= fullHistoryStartDate
    ? calendarDayIndex(fullHistoryEndDate) - calendarDayIndex(fullHistoryStartDate) + 1
    : 0;
  const fullHistoryModeledDayCount = fullHistoryEndDate ? status.daysModeled + status.incompleteDays : 0;
  return {
    episode: { id: episode.id, modelVersion: episode.modelVersion, timezone: episode.timezone, startDate: episode.startDate, latestModeledDate: status.latestModeledDate, updatedAt: episode.updatedAt },
    // Only a live worker is a refresh in progress. A queued recalculation waits for its daily slot
    // and the saved model stays readable meanwhile, so it is reported as scheduled instead.
    coverage: {
      startDate: episode.startDate,
      savedThroughDate: status.savedLatestModeledDate ?? status.latestModeledDate,
      currentThroughDate: status.latestModeledDate,
      staleFromDate: status.productionCurrent ? null : status.productionDirtyFromDate,
      savedAt: episode.updatedAt,
    },
    refreshPending: status.refreshRunning === true,
    refreshScheduledFor: status.refreshScheduledFor ?? null,
    unsavedWorkouts: input.unsavedWorkouts ?? null,
    ...(evidence.experimentalEnergySummary !== undefined ? { experimentalEnergySummary: evidence.experimentalEnergySummary } : {}),
    ...(evidence.energyWindows !== undefined ? { energyWindows: evidence.energyWindows } : {}),
    energyHistory: evidence.energyHistory ?? { latestModeledDay: null, previousCompletedDays: [] },
    currentState: {
      level: currentStatus === "available" ? (source === "degraded" ? "limited" : "good") : "blocked",
      status: currentStatus, source,
      predictedWeightKg: hasCurrentState ? currentWeightKg : null,
      filteredWeightKg: source === "deterministic" && hasCurrentState ? status.currentFilteredWeightKg : null,
      fatMassKg: hasCurrentState ? currentFatMassKg : null,
      leanTissueKg: hasCurrentState ? currentLeanTissueKg : null,
      glycogenAndExtracellularFluidMassKg,
      dynamicRmrKcalPerDay: source === "deterministic" && hasCurrentState ? status.currentDynamicRmrKcalPerDay : null,
      modeledTdeeKcalPerDay: source === "deterministic" && hasCurrentState ? status.currentModeledTdeeKcalPerDay : null,
    },
    dataContinuity: {
      level: fullHistoryEndDate === null
        || status.unknownIntervalCount > 0
        || (fullHistoryEndDate !== null && status.unbridgeableNutritionDays > 0)
        || (fullHistoryEndDate !== null && status.incompleteDays > 0)
        || fullHistoryCalendarDayCount > fullHistoryModeledDayCount
        ? "limited" : "good",
      recentWindowDays: MODEL_DIAGNOSTICS_RECENT_WINDOW_DAYS, windowStartDate: input.windowStartDate, windowEndDate: status.latestModeledDate,
      modeledDayCount: evidence.modeledDayCount, completeDayCount: evidence.completeDayCount, incompleteDayCount: evidence.incompleteDayCount,
      nutrition: { observedDayCount: evidence.observedNutritionDayCount, recordedDayCount: evidence.recordedNutritionDayCount, imputedDayCount: evidence.imputedNutritionDayCount, unresolvedDayCount: evidence.unresolvedNutritionDayCount },
      weightObservationCount: evidence.weightObservationCount,
      unknownIntervalCount: status.unknownIntervalCount, unresolvedDayCount: status.unresolvedDayCount,
      noWorkIntervalSemantics: "zero-occupational-work-not-missing",
      fullHistory: {
        startDate: fullHistoryStartDate,
        endDate: fullHistoryEndDate,
        calendarDayCount: fullHistoryCalendarDayCount,
        modeledDayCount: fullHistoryModeledDayCount,
        completeDayCount: fullHistoryEndDate ? status.daysModeled : 0,
        incompleteDayCount: fullHistoryEndDate ? status.incompleteDays : 0,
        unmodeledCalendarDayCount: Math.max(0, fullHistoryCalendarDayCount - fullHistoryModeledDayCount),
        observedNutritionDayCount: fullHistoryEndDate ? status.observedNutritionDays : 0,
        imputedNutritionDayCount: fullHistoryEndDate ? status.imputedNutritionDays : 0,
        unresolvedNutritionDayCount: fullHistoryEndDate ? status.unbridgeableNutritionDays : 0,
        weightObservationCount: fullHistoryEndDate ? evidence.fullHistoryWeightObservationCount : 0,
      },
    },
    personalization: { ...personalization, initialization: {
      estimatedCorrectionKcalPerDay: episode.initialPersonalOffsetKcalPerDay ?? 0,
      confidence: initializationConfidence,
      appliedCorrectionKcalPerDay: episode.personalOffsetKcalPerDay,
      applied: initializationConfidence === "strong"
        && episode.personalOffsetKcalPerDay === (episode.initialPersonalOffsetKcalPerDay ?? 0),
      explanation: initializationConfidence === "strong"
        ? "Initialization estimate is applied as a personalized energy-balance correction."
        : "Initialization estimate is retained for audit but is not applied until stronger independent evidence exists.",
    } },
    recovery: {
      level: recoveryStatus === "not-required" || recoveryStatus === "recovered" ? "good" : recoveryStatus === "degraded" ? "limited" : "blocked",
      status: recoveryStatus, usableForForecast: usable,
      observationCount: input.recovery?.observationCount ?? null,
      validParticleFraction: recoveryDetails.validParticleFraction,
      normalizedEffectiveSampleSize: input.recovery?.normalizedEffectiveSampleSize ?? null,
      maximumWeight: input.recovery?.maximumWeight ?? null,
      algorithmVersion: input.recovery?.algorithmVersion ?? null,
      qualityReasons: recoveryDetails.qualityReasons, supportWarnings: recoveryDetails.supportWarnings,
      gaps: status.unknownIntervals.map((interval) => ({
        startDate: interval.startDate,
        endDate: interval.endDate ?? interval.lastUnknownDate,
        durationDays: interval.durationDays,
        missingFields: interval.missingTransitionFields,
        open: interval.recoveryRequired,
      })),
    },
    forecastReadiness: {
      level: forecastAllowed ? (source === "degraded" ? "limited" : "good") : "blocked",
      allowed: forecastAllowed, initialStateSource: forecastAllowed ? source : null,
      // An unusable recovery is the cause; the missing current state is only its result.
      reasons: status.latestModeledDate !== null && !usable ? [`recovery-${recoveryStatus}`]
        : !hasCurrentState ? ["current-state-unavailable"]
          : !forecastAllowed ? ["forecast-version-pending"]
            : source === "degraded" ? ["degraded-recovery"] : [],
    },
    limitations: [
      { id: "latent-state-not-scale-reading", scope: "current-state" },
      { id: "future-behavior-conditional", scope: "forecast" },
      { id: "measurement-noise-not-modeled", scope: "forecast" },
      { id: "parameter-uncertainty-not-modeled", scope: "forecast" },
      { id: "hold-ecf", scope: "model" },
      { id: "long-horizon-numerical-quality", scope: "forecast" },
    ],
  };
}
