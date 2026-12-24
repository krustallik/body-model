import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getModelHistory, getModelStatus } from "@/modules/model-episodes/model-episode.service";
import {
  isTrainingRefreshRunning,
  readTrainingRefreshVisibilityFence,
  trainingRefreshFenceChanged,
} from "@/modules/training/training-refresh-queue";
import { isOccupationalCategory } from "@/model/occupational-activity";
import {
  missingPhysiologicalTransitionFields,
  simulateDays,
  type PhysiologicalSimulatorState,
} from "@/model/physiological-simulator";
import {
  ModelEpisodeNotFoundError,
  NoActiveModelEpisodeError,
} from "@/modules/model-episodes/model-episode.errors";
import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { PhysiologyV7PersistenceRepository } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import type { BuiltSimulationDay, ModelDaySourceQuality, PersistedEpisode } from "@/modules/model-episodes/model-episode.types";
import { addCalendarDays, latestCompletedLocalDate } from "@/modules/model-episodes/model-calendar";
import { buildSimulationDays, eligibleHistoricalDonors } from "@/modules/model-episodes/simulation-input-builder";
import { analyzeStateContinuity } from "@/modules/model-episodes/unknown-intervals";
import { ModelRecoveryRepository } from "@/modules/model-recovery/model-recovery.repository";
import {
  recoverySourceFingerprint,
  resolvedRecoveryConfig,
} from "@/modules/model-recovery/recovery-fingerprint";
import type { RecoveryParticle, RecoveryQuality } from "@/modules/model-recovery/recovery.types";
import { inBodyStateAnchorsFromReferences } from "@/modules/model-episodes/inbody-state-anchors";
import { forecastStartWeight } from "./forecast-start-weight";
import { personalWorkoutRates, withPersonalWorkoutRates } from "./personal-workout-rate";
import { forecastScenarioFingerprint, forecastSourceFingerprint } from "./forecast-fingerprint";
import { forecastSteps, type ForecastInternalArtifacts } from "./forecast-engine";
import { runInSlices } from "@/lib/run-in-slices";
import type { ForecastModelRequest } from "./model-forecast.schema";
import { UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION } from "@/model/unified-experimental-physiology-v1/contracts";
import { calculateGlycogenAssociatedMassKg, calculateGlycogenAssociatedWaterKg } from "@/model/body-composition/state";
import { minimumGoalDate } from "@/modules/model-target-solver/goal-date";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { bodyCompositionReferencesAsOf } from "@/modules/body-composition/reference-measurement.adapter";
import { BodyCompositionReferenceMeasurementRepository } from "@/modules/body-composition/reference-measurement.repository";
import {
  applyInBodyForecastBaseline,
  createInBodyWaterProjectionAnchor,
  type InBodyWaterProjectionAnchor,
} from "./inbody-forecast-baseline";
import {
  dataQualityChip,
  nutritionSourceChip,
  physiologyV7CacheChip,
  physiologyV7CompartmentChips,
  workoutFeedProvenanceChip,
} from "@/modules/provenance/provenance-presentation";
import { ForecastContextTrainingRefreshPendingError } from "./model-forecast.errors";
import {
  DEFAULT_FORECAST_CONFIG,
  EXPERIMENTAL_FORECAST_V3_VERSION,
  type ForecastBehaviorDay,
  type ForecastBlockedResult,
  type ForecastConfig,
  type ForecastInitialParticle,
  type ForecastResult,
  type ForecastScenario,
  type ForecastVariabilityEvidence,
} from "./forecast.types";

type ForecastContextHistoryDay = {
  date: string;
  endWeightKg: number | null;
  filteredWeightKg: number | null;
  fatMassKg: number | null;
  leanTissueKg: number | null;
  glycogenKg: number | null;
  dataQuality: string;
  nutritionSource: string;
  sourceQuality: ModelDaySourceQuality | null;
  missingFields: string[];
};

/** Composes the profile-scoped, current forecast context consumed by the UI. */
export async function getForecastContext(input: {
  profileId: number;
  locale: "en" | "uk";
  now?: Date;
}, client: PrismaClient = prisma) {
  const trainingFence = await readTrainingRefreshVisibilityFence(client, input.profileId);
  const status = await getModelStatus(input.profileId, undefined, client);
  const history = await getModelHistory({
    profileId: input.profileId,
    from: status.latestModeledDate ? addCalendarDays(status.latestModeledDate, -59) : undefined,
    to: status.latestModeledDate ?? undefined,
    limit: 60,
    offset: 0,
  }, client);
  const days = history.days as ForecastContextHistoryDay[];
  const latestCompletedDate = latestCompletedLocalDate(
    input.now ?? new Date(),
    status.timezone ?? DEFAULT_TIME_ZONE,
  );
  const forecastStartDate = minimumGoalDate(latestCompletedDate);
  const observedWeights = await client.dailyHealthData.findMany({
    where: status.latestModeledDate
      ? { profileId: input.profileId, date: { gte: addCalendarDays(status.latestModeledDate, -59), lte: forecastStartDate } }
      : { profileId: input.profileId, date: { lte: forecastStartDate } },
    orderBy: { date: "asc" },
    select: { date: true, weightKg: true, bodyFatPercent: true },
  }).catch(() => [] as Array<{ date: string; weightKg: number | null; bodyFatPercent: number | null }>);
  const latestDate = status.latestModeledDate;
  const latestDay = latestDate === null
    ? null
    : days.find((day) => day.date === latestDate) ?? null;
  const v7 = latestDate === null
    ? null
    : await new PhysiologyV7PersistenceRepository(client).readDay(input.profileId, latestDate).catch(() => null);
  // Only a live Training worker lease can be rewriting the saved rows. A
  // pending or stale generation is served from the last saved state.
  if (isTrainingRefreshRunning(trainingFence)
      || await trainingRefreshFenceChanged(client, input.profileId, trainingFence)) {
    throw new ForecastContextTrainingRefreshPendingError();
  }
  const v7Status = v7 === null ? "missing" as const : v7.status;
  const v7Result = v7?.result ?? null;
  return {
    status,
    latestCompletedLocalDate: latestCompletedDate,
    history: days.map((day) => ({
      date: day.date,
      modeledWeightKg: day.endWeightKg,
      filteredWeightKg: day.filteredWeightKg,
      fatMassKg: day.fatMassKg,
      leanTissueKg: day.leanTissueKg,
      glycogenAssociatedMassKg: day.glycogenKg === null
        ? null
        : calculateGlycogenAssociatedMassKg(day.glycogenKg),
      dataQuality: day.dataQuality,
      nutritionSource: day.nutritionSource,
      workoutFeedObserved: day.sourceQuality?.workoutFeedObserved ?? null,
      missingFields: day.missingFields,
    })),
    observedWeights: observedWeights
      .filter((day) => day.weightKg !== null && Number.isFinite(day.weightKg) && day.weightKg > 0)
      .map((day) => ({
        date: day.date,
        weightKg: day.weightKg,
        bodyFatPercent: finiteNumber(day.bodyFatPercent) && day.bodyFatPercent >= 0 && day.bodyFatPercent <= 100
          ? day.bodyFatPercent : null,
      })),
    unknownIntervals: history.unknownIntervals,
    provenance: {
      v7Cache: physiologyV7CacheChip(v7Status, input.locale),
      v7Compartments: physiologyV7CompartmentChips(v7Result, input.locale),
      latestDay: latestDay === null ? null : {
        date: latestDay.date,
        dataQuality: dataQualityChip(latestDay.dataQuality, input.locale),
        nutrition: nutritionSourceChip(latestDay.nutritionSource, input.locale),
        workoutFeed: workoutFeedProvenanceChip(
          latestDay.sourceQuality?.workoutFeedObserved ?? null,
          input.locale,
        ),
      },
    },
  };
}

const finiteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
function decimalNumber(value: number | { toNumber(): number }): number {
  return typeof value === "number" ? value : value.toNumber();
}
const recordValue = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown>
  : {};

function resolvedForecastConfig(config?: Partial<ForecastConfig>): ForecastConfig {
  return { ...DEFAULT_FORECAST_CONFIG, ...config };
}

function robustLogSpread(values: readonly number[], fallback: number): number {
  const logs = values.filter((value) => Number.isFinite(value) && value > 0).map(Math.log).sort((a, b) => a - b);
  if (logs.length < 7) return fallback;
  const median = logs[Math.floor(logs.length / 2)];
  const deviations = logs.map((value) => Math.abs(value - median)).sort((a, b) => a - b);
  return Math.min(1, Math.max(0.03, 1.4826 * deviations[Math.floor(deviations.length / 2)]));
}

/**
 * Projects a complete historical simulation day into a forecast donor behavior day.
 * A donor needs its own logged nutrition. A day after an estimated gap is still a donor:
 * its nutrition is observed, and the forecast donor uses behavior inputs only, not carried state.
 */
export function projectReliableForecastBehaviorDay(day: BuiltSimulationDay): ForecastBehaviorDay | null {
  if (day.sourceQuality.nutrition.source !== "observed"
      || day.sourceQuality.status !== "complete"
      || missingPhysiologicalTransitionFields(day.input, "hold-ecf").length > 0) return null;
  // Partial workout-energy coverage must not seed forecast as if energy were complete.
  if (day.sourceQuality.selectionV1?.energyCoverage?.fullCoverage === false) return null;
  if (day.sourceQuality.selectionV1?.historicalDonorEligible === false) return null;
  const occupation = (day.input.occupationalActivity.intervals ?? []).map((interval) => {
        if (!interval.category || !isOccupationalCategory(interval.category)
            || interval.durationHours === null || interval.durationHours === undefined) return null;
        return {
          category: interval.category,
          durationHours: interval.durationHours,
          breakDurationHours: interval.breakDurationHours ?? null,
          workWalkingDistanceKm: interval.workWalkingDistanceKm ?? null,
          averageWalkingSpeedKmh: interval.averageWalkingSpeedKmh ?? null,
        };
      });
  if (occupation.some((interval) => interval === null)) return null;
  const strengthTrainingMinutes = day.input.strengthTrainingMinutes;
  if (strengthTrainingMinutes === null || strengthTrainingMinutes === undefined) return null;
  const workoutActivity = day.input.workoutActivity === undefined
    ? undefined
    : {
      events: day.input.workoutActivity.events.map((event) => ({
        ...event,
        energyProvenance: event.activeEnergyKcal !== null && event.activeEnergyKcal > 0
          ? "device-estimate" as const
          : event.classification === "traditional-strength-training"
            ? "strength-met-fallback" as const
            : "unspecified" as const,
      })),
    };
  return {
    nutrition: {
      caloriesKcal: day.input.caloriesKcal!,
      proteinG: day.input.proteinG!,
      fatG: day.input.fatG!,
      carbsG: day.input.carbsG!,
    },
    outsideWorkWalkingDistanceKm: day.input.outsideWorkWalkingDistanceKm!,
    averageWalkingSpeedKmh: day.input.averageWalkingSpeedKmh ?? 5,
    strengthTrainingMinutes,
    occupation: occupation as ForecastBehaviorDay["occupation"],
    ...(workoutActivity === undefined ? {} : { workoutActivity }),
    workoutFeedObserved: day.sourceQuality.workoutFeedObserved ?? null,
  };
}

function behaviorFromReliableDay(day: BuiltSimulationDay): ForecastBehaviorDay | null {
  return projectReliableForecastBehaviorDay(day);
}

function variabilityEvidence(input: {
  scenario: ForecastScenario;
  donors: readonly ForecastBehaviorDay[];
  config: ForecastConfig;
}): ForecastVariabilityEvidence {
  if (input.scenario.mode === "fixed") {
    return {
      donorDayCount: input.donors.length,
      source: "explicit-scenario",
      nutritionLogStandardDeviation: 0,
      macroCompositionLogStandardDeviation: 0,
      walkingLogStandardDeviation: 0,
    };
  }
  const enough = input.donors.length >= input.config.minimumReliableDonorDays;
  const nutritionSd = enough
    ? robustLogSpread(input.donors.map(({ nutrition }) => nutrition.caloriesKcal), input.config.fallbackNutritionLogStandardDeviation)
    : input.config.fallbackNutritionLogStandardDeviation;
  const macroRatios = input.donors.flatMap(({ nutrition }) => [
    nutrition.proteinG / nutrition.caloriesKcal,
    nutrition.fatG / nutrition.caloriesKcal,
    nutrition.carbsG / nutrition.caloriesKcal,
  ]);
  const macroSd = enough
    ? robustLogSpread(macroRatios, input.config.fallbackMacroCompositionLogStandardDeviation)
    : input.config.fallbackMacroCompositionLogStandardDeviation;
  const walkingSd = enough
    ? robustLogSpread(input.donors.map((day) => day.outsideWorkWalkingDistanceKm).filter((value) => value > 0), input.config.fallbackWalkingLogStandardDeviation)
    : input.config.fallbackWalkingLogStandardDeviation;
  const allExplicit = input.scenario.mode === "target-centered"
    && input.scenario.variability?.nutritionLogStandardDeviation !== undefined
    && input.scenario.variability.macroCompositionLogStandardDeviation !== undefined
    && input.scenario.variability.walkingLogStandardDeviation !== undefined;
  return {
    donorDayCount: input.donors.length,
    source: allExplicit ? "explicit-scenario" : enough ? "observed-history" : "engineering-fallback",
    nutritionLogStandardDeviation: nutritionSd,
    macroCompositionLogStandardDeviation: macroSd,
    walkingLogStandardDeviation: walkingSd,
  };
}

function recoveryParticles(value: Prisma.JsonValue): ForecastInitialParticle[] | null {
  if (!Array.isArray(value)) return null;
  const result: ForecastInitialParticle[] = [];
  let totalWeight = 0;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const particle = item as unknown as RecoveryParticle;
    const state = particle.state;
    if (!Number.isFinite(particle.normalizedWeight) || particle.normalizedWeight < 0 || !state
        || !Number.isFinite(state.fatMassKg) || state.fatMassKg <= 0
        || !Number.isFinite(state.leanTissueKg) || state.leanTissueKg <= 0
        || !Number.isFinite(state.glycogenKg) || state.glycogenKg < 0
        || !Number.isFinite(state.baselineExtracellularFluidLiters)
        || state.baselineExtracellularFluidLiters < 0
        || !Number.isFinite(state.extracellularFluidDeviationLiters)
        || state.baselineExtracellularFluidLiters + state.extracellularFluidDeviationLiters <= 0
        || !Number.isFinite(state.adaptiveThermogenesisKcalPerDay)
        || !state.weightFilterState
        || !Number.isFinite(state.weightFilterState.estimatedWeightKg)
        || state.weightFilterState.estimatedWeightKg <= 0
        || !Number.isFinite(state.weightFilterState.varianceKg2)
        || state.weightFilterState.varianceKg2 < 0) return null;
    totalWeight += particle.normalizedWeight;
    result.push({
      state: particle.state,
      weight: particle.normalizedWeight,
      sourceParticleIndex: particle.particleIndex,
    });
  }
  return totalWeight > 0 ? result : null;
}

function replayResolvedState(episode: PersistedEpisode, days: readonly BuiltSimulationDay[]): PhysiologicalSimulatorState {
  if (days.length === 0) return episode.initialState;
  const replay = simulateDays({
    initialState: episode.initialState,
    parameters: episode.simulatorParameters,
    days: days.map(({ input }) => input),
    options: { ecfPolicy: episode.ecfPolicy },
    personalization: {
      personalOffsetKcalPerDay: episode.personalOffsetKcalPerDay,
      activityCalibration: episode.activityCalibration,
    },
  });
  const latest = replay.at(-1);
  if (!latest || latest.status !== "complete") throw new Error("deterministic forecast anchor could not be replayed");
  return latest.endState;
}

function blocked(input: {
  episode: PersistedEpisode;
  recoveryVersion: string | null;
  quality: "awaiting" | "degenerate";
  reason: string;
}): ForecastBlockedResult {
  return {
    status: input.quality === "degenerate" ? "initial-state-unreliable" : "initial-state-unavailable",
    forecastVersion: EXPERIMENTAL_FORECAST_V3_VERSION,
    modelVersion: input.episode.modelVersion,
    recoveryVersion: input.recoveryVersion,
    initialStateQuality: input.quality,
    reason: input.reason,
  };
}

function blockedV2(input: {
  episode: PersistedEpisode;
  reasonCode: NonNullable<ForecastBlockedResult["reasonCode"]>;
  reason: string;
}): ForecastBlockedResult {
  return {
    status: "initial-state-unavailable",
    forecastVersion: EXPERIMENTAL_FORECAST_V3_VERSION,
    modelVersion: input.episode.modelVersion,
    recoveryVersion: null,
    initialStateQuality: "awaiting",
    reasonCode: input.reasonCode,
    reason: input.reason,
  };
}

export type ForecastModelEpisodeInternalResult = ForecastInternalArtifacts | ForecastBlockedResult;

type ForecastRequest = ForecastModelRequest & { profileId: number; now?: Date };

/** One profile's saved model and history, read once and ready for any number of plans. */
export type PreparedModelForecast = {
  run: (
    plan: Pick<ForecastModelRequest, "scenario" | "config">,
    signal?: AbortSignal,
  ) => Promise<ForecastModelEpisodeInternalResult>;
};

export async function forecastModelEpisodeWithInternalArtifacts(
  request: ForecastRequest,
  client: PrismaClient = prisma,
  signal?: AbortSignal,
): Promise<ForecastModelEpisodeInternalResult> {
  const prepared = await prepareModelForecast(request, client);
  return "run" in prepared ? prepared.run(request, signal) : prepared;
}

/**
 * Reads and replays what every plan shares. The scenario mode, the donor window and the horizon come
 * from `request`; a later `run` may change only the planned days and the path count.
 */
export async function prepareModelForecast(
  request: ForecastRequest,
  client: PrismaClient = prisma,
): Promise<PreparedModelForecast | ForecastBlockedResult> {
  const episodes = createModelEpisodeRepository(request.profileId, client);
  const recoveryRepository = new ModelRecoveryRepository(client);
  const episode = request.episodeId === undefined
    ? await episodes.getActive() : await episodes.getById(request.episodeId);
  if (!episode) {
    if (request.episodeId === undefined) throw new NoActiveModelEpisodeError();
    throw new ModelEpisodeNotFoundError();
  }
  const trainingFence = await readTrainingRefreshVisibilityFence(client, episode.profileId);
  if (isTrainingRefreshRunning(trainingFence)) return blockedV2({
    episode,
    reasonCode: "unified-v4-not-current",
    reason: "Training refresh is rewriting the saved model; the forecast resumes when it finishes.",
  });
  const now = request.now ?? new Date();
  const latestCompletedDate = latestCompletedLocalDate(now, episode.timezone);
  const lifecycle = await client.physiologyV7Lifecycle.findUnique({
    where: { profileId: episode.profileId },
    select: {
      invalidationGeneration: true,
      staleFromDate: true,
      productionStaleFromDate: true,
      productionPublishedGeneration: true,
      unifiedPublishedGeneration: true,
      unifiedTargetRevision: true,
      unifiedRolloutEpoch: true,
      unifiedPublishedRolloutEpoch: true,
      unifiedPublicationBlockedFromDate: true,
    },
  });
  // Staleness and failed-refresh blockers are warnings on the model status, not
  // reasons to withhold the forecast. Only the structural rollout contract gates.
  // A saved recalculation that is waiting for its slot does not stop the forecast: the anchor row below
  // carries the exact V4 revision, which is the structural check. Publication lag is shown as stale, not blocked.
  const v4IsCurrent = lifecycle !== null
    && lifecycle.unifiedTargetRevision === UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION
    && lifecycle.unifiedRolloutEpoch > 0;
  if (!v4IsCurrent) return blockedV2({
    episode,
    reasonCode: "unified-v4-not-current",
    reason: "Unified V4 is not current for the production generation and rollout epoch.",
  });
  // The saved state anchors the forecast. Its boundary is the latest saved V4 row at
  // or before the latest completed date, so a missing row for that exact day (for example
  // before the daily refresh slot) does not block the forecast.
  const latestUnifiedRow = await client.unifiedExperimentalPhysiologyStateV2.findFirst({
    where: { profileId: episode.profileId, modelEpisodeId: episode.id, date: { lte: latestCompletedDate } },
    orderBy: { date: "desc" },
    select: { date: true, modelRevision: true, resultFingerprint: true, state: true },
  });
  const modelBoundaryDate = latestUnifiedRow?.date ?? latestCompletedDate;
  if (latestUnifiedRow?.modelRevision !== UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION) return blockedV2({
    episode,
    reasonCode: "unified-v4-not-current",
    reason: "The active episode has no exact V4 row at the latest completed model boundary.",
  });
  const physicalGlycogen = recordValue(recordValue(latestUnifiedRow.state).glycogen);
  const physicalWater = recordValue(recordValue(latestUnifiedRow.state).glycogenWater);
  const physicalGlycogenKg = physicalGlycogen.physicalKg;
  const physicalGlycogenWaterKg = physicalWater.physicalKg;
  if (physicalGlycogen.physicalAvailability === "blocked") return blockedV2({
    episode,
    reasonCode: "production-glycogen-null",
    reason: "The current production row explicitly has null physical glycogen; episode initial state cannot replace it.",
  });
  if (physicalGlycogen.physicalAvailability !== "available"
      || !finiteNumber(physicalGlycogenKg) || physicalGlycogenKg < 0
      || !finiteNumber(physicalGlycogenWaterKg)
      || Math.abs(physicalGlycogenWaterKg - calculateGlycogenAssociatedWaterKg(physicalGlycogenKg)) > 1e-9) {
    return blockedV2({
      episode,
      reasonCode: "physical-glycogen-unavailable",
      reason: "Unified V4 does not contain valid physical glycogen and matching canonical 2.7x associated water.",
    });
  }
  const historyTo = episode.startDate > modelBoundaryDate ? episode.startDate : modelBoundaryDate;
  const sources = await episodes.loadSources(episode.startDate, historyTo);
  const builtDays = episode.startDate > modelBoundaryDate ? [] : buildSimulationDays({
    from: episode.startDate,
    to: modelBoundaryDate,
    sources,
    baselineNutritionFallback: episode.baselineNutritionFallback,
    nutritionGapPolicy: { maxBridgeDays: episode.nutritionMaxBridgeDays },
    modelVersion: episode.modelVersion,
  });
  const continuity = analyzeStateContinuity(builtDays, episode.ecfPolicy);
  // Forecast callers may inject a narrow Prisma-compatible client (for example, a unit-test
  // double) that predates this optional reference-measurement delegate. The generated runtime
  // client always exposes the delegate; a missing delegate can only represent no reference rows.
  const bodyCompositionReferenceDelegate = (client as PrismaClient & {
    bodyCompositionReferenceMeasurement?: PrismaClient["bodyCompositionReferenceMeasurement"];
  }).bodyCompositionReferenceMeasurement;
  const bodyCompositionRows = bodyCompositionReferenceDelegate
    ? await new BodyCompositionReferenceMeasurementRepository(client).list(
      episode.profileId,
      { measuredOnThrough: modelBoundaryDate, enteredBefore: now.toISOString() },
    )
    : [];
  const bodyCompositionReferences = bodyCompositionReferencesAsOf(bodyCompositionRows, {
    measuredOnThrough: modelBoundaryDate,
    enteredBefore: now.toISOString(),
  });
  const inBodyReference = bodyCompositionReferences.at(-1) ?? null;
  let inBodyForecastState: PhysiologicalSimulatorState | null = null;
  let inBodyWaterAnchor: InBodyWaterProjectionAnchor | null = null;
  if (inBodyReference) {
    if (inBodyReference.measuredOn < episode.startDate) return blockedV2({
      episode,
      reasonCode: "inbody-baseline-unavailable",
      reason: "The latest InBody measurement predates this model episode; no continuous model path exists to propagate it to the episode boundary.",
    });
    const profile = await client.profile.findUnique({
      where: { id: episode.profileId },
      select: { sex: true, dateOfBirth: true, heightCm: true },
    });
    if (!profile || !profile.sex || !profile.dateOfBirth || profile.heightCm === null) {
      return blockedV2({
        episode,
        reasonCode: "inbody-baseline-unavailable",
        reason: "The profile inputs needed to apply the dated InBody baseline are unavailable.",
      });
    }
    const effectiveDate = inBodyReference.measuredOn;
    let baselineState: PhysiologicalSimulatorState | null = null;
    const rebaseAtEpisodeStart = effectiveDate === episode.startDate;
    if (rebaseAtEpisodeStart) {
      baselineState = episode.initialState;
    } else {
      const dailyState = await client.dailyModelState.findUnique({
        where: { episodeId_date: { episodeId: episode.id, date: effectiveDate } },
        select: {
          status: true,
          modelVersion: true,
          glycogenKg: true,
          extracellularFluidDeviationLiters: true,
          adaptiveThermogenesisKcalPerDay: true,
          filteredWeightKg: true,
          weightFilterVarianceKg2: true,
        },
      });
      if (dailyState?.status === "complete" && dailyState.modelVersion === episode.modelVersion
          && finiteNumber(dailyState.glycogenKg) && dailyState.glycogenKg >= 0
          && finiteNumber(dailyState.extracellularFluidDeviationLiters)
          && finiteNumber(dailyState.adaptiveThermogenesisKcalPerDay)) {
        baselineState = {
          ...episode.initialState,
          glycogenKg: dailyState.glycogenKg,
          extracellularFluidDeviationLiters: dailyState.extracellularFluidDeviationLiters,
          adaptiveThermogenesisKcalPerDay: dailyState.adaptiveThermogenesisKcalPerDay,
          weightFilterState: finiteNumber(dailyState.filteredWeightKg)
            && finiteNumber(dailyState.weightFilterVarianceKg2)
            ? { estimatedWeightKg: dailyState.filteredWeightKg, varianceKg2: dailyState.weightFilterVarianceKg2 }
            : episode.initialState.weightFilterState,
        };
      }
    }
    if (baselineState) {
      let calibrated: ReturnType<typeof applyInBodyForecastBaseline>;
      try {
        calibrated = applyInBodyForecastBaseline({
          state: baselineState,
          parameters: episode.simulatorParameters,
          reference: inBodyReference,
          baselineDate: effectiveDate,
          profile: {
            sex: profile.sex as "male" | "female",
            dateOfBirth: profile.dateOfBirth.toISOString().slice(0, 10),
            heightCm: decimalNumber(profile.heightCm),
          },
        });
        inBodyWaterAnchor = createInBodyWaterProjectionAnchor({
          reference: inBodyReference,
          baselineGlycogenKg: baselineState.glycogenKg,
        });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return blockedV2({
          episode,
          reasonCode: "inbody-baseline-unavailable",
          reason: "The InBody reference cannot be reconciled with the model's as-of water and glycogen compartments.",
        });
      }
      const tailDays = builtDays.filter(({ input: day }) => (
        rebaseAtEpisodeStart ? day.date >= effectiveDate : day.date > effectiveDate
      ));
      const tailIsComplete = tailDays.every(({ input: day }) => (
        missingPhysiologicalTransitionFields(day, episode.ecfPolicy).length === 0
      ));
      if (tailIsComplete) {
        const replay = tailDays.length === 0 ? [] : simulateDays({
          initialState: calibrated.state,
          // The saved history keeps its resting-burn parameters through a report, so the
          // forecast does too. Re-centering them here made the forecast burn less than the history.
          parameters: episode.simulatorParameters,
          days: tailDays.map(({ input: day }) => day),
          options: { ecfPolicy: episode.ecfPolicy },
          personalization: {
            personalOffsetKcalPerDay: episode.personalOffsetKcalPerDay,
            activityCalibration: episode.activityCalibration,
          },
        });
        const last = replay.at(-1);
        if (tailDays.length === 0 || last?.status === "complete") {
          inBodyForecastState = last?.status === "complete" ? last.endState : calibrated.state;
        }
      }
    }
    if (!inBodyForecastState) return blockedV2({
      episode,
      reasonCode: "inbody-baseline-unavailable",
      reason: "A complete model state on or after the InBody date is required to propagate the measured baseline safely.",
    });
  }
  // The first forecast day's own weigh-in (usually today's) may anchor the level, but its
  // incomplete food/activity row remains excluded from historical replay.
  const firstForecastDate = addCalendarDays(modelBoundaryDate, 1);
  const currentSources = await episodes.loadSources(firstForecastDate, firstForecastDate);
  const morningWeight = forecastStartWeight({
    episode,
    days: builtDays,
    anchors: inBodyStateAnchorsFromReferences(bodyCompositionReferences),
    laterWeighIns: currentSources.days,
    onDate: firstForecastDate,
  });
  const observedAnchorWeightKg = morningWeight?.levelKg ?? null;
  const sharedConfig = resolvedForecastConfig(request.config);
  const sharedScenario = request.scenario as ForecastScenario;
  const donorLookback = sharedScenario.mode === "recent-behavior"
    ? sharedScenario.donorLookbackDays ?? sharedConfig.recentDonorLookbackDays
    : sharedConfig.recentDonorLookbackDays;
  const donorFrom = addCalendarDays(latestCompletedDate, -(donorLookback - 1));
  const behaviorDonorDays = buildSimulationDays({
    from: donorFrom,
    to: latestCompletedDate,
    sources: await episodes.loadSources(donorFrom, latestCompletedDate),
    baselineNutritionFallback: episode.baselineNutritionFallback,
    nutritionGapPolicy: { maxBridgeDays: episode.nutritionMaxBridgeDays },
    modelVersion: episode.modelVersion,
  });
  const reliableDonors = eligibleHistoricalDonors(episode.modelVersion, behaviorDonorDays)
    .map(behaviorFromReliableDay).filter((day): day is ForecastBehaviorDay => day !== null);
  const workoutRates = personalWorkoutRates(reliableDonors);
  const fallbackNutrition = episode.baselineNutritionFallback;
  const engineeringFallbackDay: ForecastBehaviorDay | null = fallbackNutrition === null ? null : {
    nutrition: {
      caloriesKcal: fallbackNutrition.caloriesKcal,
      proteinG: fallbackNutrition.proteinG,
      fatG: fallbackNutrition.fatG,
      carbsG: fallbackNutrition.carbsG,
    },
    outsideWorkWalkingDistanceKm: 0,
    averageWalkingSpeedKmh: 5,
    strengthTrainingMinutes: 0,
    occupation: [],
    workoutFeedObserved: null,
  };
  if (sharedScenario.mode === "recent-behavior" && reliableDonors.length === 0 && engineeringFallbackDay === null) {
    return blockedV2({
      episode,
      reasonCode: "nutrition-evidence-unavailable",
      reason: "No complete recent nutrition donor or existing episode engineering fallback is available.",
    });
  }

  let initialParticles: ForecastInitialParticle[];
  let initialStateQuality: "deterministic" | "recovered" | "degraded";
  let recoveryVersion: string | null = null;
  let recoveryFingerprint: string | null = null;
  let startDate: string;
  let currentStateSource: unknown;
  if (inBodyForecastState || continuity.unknownIntervals.length === 0) {
    const state = {
      ...(inBodyForecastState ?? replayResolvedState(episode, continuity.resolvedDays)),
      glycogenKg: physicalGlycogenKg,
    };
    initialParticles = [{ state, weight: 1 }];
    initialStateQuality = "deterministic";
    startDate = firstForecastDate;
    currentStateSource = {
      modelBoundaryDate, observedAnchorWeightKg, builtDays, state,
      inBodyReference: inBodyReference ?? null,
      unifiedResultFingerprint: latestUnifiedRow.resultFingerprint, fallbackNutrition,
    };
  } else {
    const recovery = await recoveryRepository.loadCurrentEnsemble(episode.id);
    if (!recovery) return blocked({
      episode, recoveryVersion: null, quality: "awaiting",
      reason: "Historical continuity is unresolved and no current conditioned recovery ensemble exists.",
    });
    recoveryVersion = recovery.algorithmVersion;
    if (recovery.status === "degenerate") return blocked({
      episode, recoveryVersion, quality: "degenerate",
      reason: "The current recovery posterior is degenerate and cannot initialize a trustworthy conditioned forecast.",
    });
    if (recovery.status === "awaiting-observations") return blocked({
      episode, recoveryVersion, quality: "awaiting",
      reason: "Recovery is prior-predictive only; a conditioned current state is not available.",
    });
    const firstUnknownDate = continuity.unknownIntervals[0].startDate;
    const recoveryConfig = resolvedRecoveryConfig(recovery.config as Partial<ReturnType<typeof resolvedRecoveryConfig>>);
    const recoveryDonorFrom = addCalendarDays(firstUnknownDate, -recoveryConfig.donorLookbackDays);
    const recoveryDonorTo = addCalendarDays(firstUnknownDate, -1);
    const recoveryDonorSources = await episodes.loadSources(recoveryDonorFrom, recoveryDonorTo);
    const recoveryDonorDays = eligibleHistoricalDonors(episode.modelVersion, buildSimulationDays({
      from: recoveryDonorFrom,
      to: recoveryDonorTo,
      sources: recoveryDonorSources,
      baselineNutritionFallback: episode.baselineNutritionFallback,
      nutritionGapPolicy: { maxBridgeDays: episode.nutritionMaxBridgeDays },
      modelVersion: episode.modelVersion,
    }));
    const expectedRecoveryFingerprint = recoverySourceFingerprint({ episode, days: builtDays, donorDays: recoveryDonorDays });
    if (recovery.latestRecoveredDate !== modelBoundaryDate
        || recovery.sourceFingerprint !== expectedRecoveryFingerprint) return blocked({
      episode, recoveryVersion, quality: "awaiting",
      reason: "The recovery ensemble no longer matches current history and must be rerun before forecasting.",
    });
    const particles = recoveryParticles(recovery.ensemble);
    if (!particles || particles.length === 0) return blocked({
      episode, recoveryVersion, quality: "awaiting",
      reason: "The persisted recovery ensemble is unavailable or invalid.",
    });
    initialParticles = particles.map((particle) => ({
      ...particle,
      state: { ...particle.state, glycogenKg: physicalGlycogenKg },
    }));
    initialStateQuality = recovery.status as Extract<RecoveryQuality, "recovered" | "degraded">;
    recoveryFingerprint = recovery.sourceFingerprint;
    startDate = addCalendarDays(recovery.latestRecoveredDate, 1);
    currentStateSource = { recoveryId: recovery.id, recoveryFingerprint, observedAnchorWeightKg, particleCount: particles.length, unifiedResultFingerprint: latestUnifiedRow.resultFingerprint, physicalGlycogenKg, fallbackNutrition };
  }
  const personalization = {
    personalOffsetKcalPerDay: episode.personalOffsetKcalPerDay,
    activityCalibration: episode.activityCalibration,
  };
  const sourceFingerprint = forecastSourceFingerprint({
    modelVersion: episode.modelVersion,
    recoveryVersion,
    recoverySourceFingerprint: recoveryFingerprint,
    currentStateSource,
    personalization,
    parameters: episode.simulatorParameters,
  });
  const run: PreparedModelForecast["run"] = async (plan, signal) => {
    const config = resolvedForecastConfig(plan.config);
    const scenario = withPersonalWorkoutRates(plan.scenario as ForecastScenario, workoutRates);
    const evidence = variabilityEvidence({ scenario, donors: reliableDonors, config });
    const scenarioFingerprint = forecastScenarioFingerprint({
      scenario, seed: request.seed, horizonDays: request.horizonDays, config,
    });
    const artifacts = await runInSlices(forecastSteps({
      seed: request.seed,
      startDate,
      horizonDays: request.horizonDays,
      modelVersion: episode.modelVersion,
      recoveryVersion,
      sourceFingerprint,
      scenarioFingerprint,
      initialStateQuality,
      initialParticles,
      morningWeight,
      parameters: episode.simulatorParameters,
      personalization,
      ecfPolicy: episode.ecfPolicy,
      inBodyWaterAnchor,
      scenario,
      reliableDonorDays: reliableDonors,
      engineeringFallbackDay,
      variabilityEvidence: evidence,
      config,
    }), signal);
    const finalLifecycle = await client.physiologyV7Lifecycle.findUnique({
      where: { profileId: episode.profileId },
      select: {
        invalidationGeneration: true,
        staleFromDate: true,
        productionStaleFromDate: true,
        productionPublishedGeneration: true,
        unifiedPublishedGeneration: true,
        unifiedTargetRevision: true,
        unifiedRolloutEpoch: true,
        unifiedPublishedRolloutEpoch: true,
        unifiedPublicationBlockedFromDate: true,
      },
    });
    if (!finalLifecycle || finalLifecycle.invalidationGeneration !== lifecycle.invalidationGeneration
        || finalLifecycle.unifiedPublishedGeneration !== lifecycle.unifiedPublishedGeneration
        || finalLifecycle.unifiedPublishedRolloutEpoch !== lifecycle.unifiedPublishedRolloutEpoch
        || finalLifecycle.unifiedRolloutEpoch !== lifecycle.unifiedRolloutEpoch
        || finalLifecycle.unifiedTargetRevision !== UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION
        ) {
      return blockedV2({ episode, reasonCode: "unified-v4-not-current", reason: "Unified V4 became stale while the forecast was being computed." });
    }
    if (isTrainingRefreshRunning(await readTrainingRefreshVisibilityFence(client, episode.profileId))
        || await trainingRefreshFenceChanged(client, episode.profileId, trainingFence)) {
      return blockedV2({ episode, reasonCode: "unified-v4-not-current", reason: "Training source changes arrived while the forecast was being computed." });
    }
    artifacts.result.forecastVersion = EXPERIMENTAL_FORECAST_V3_VERSION;
    if (morningWeight) artifacts.result.personal = {
      readingCount: morningWeight.readingCount,
      gutKgPer1000Kcal: morningWeight.gutKgPer1000Kcal,
      burnErrorSdKcalPerDay: morningWeight.burnErrorSdKcalPerDay,
    };
    artifacts.result.experimentalQuality = reliableDonors.length >= config.minimumReliableDonorDays ? "standard" : "limited-history";
    const nutritionSource = scenario.mode !== "recent-behavior"
      ? "explicit-scenario" as const
      : reliableDonors.length > 0 ? "complete-recent-donor" as const : "episode-engineering-fallback" as const;
    const transientWaterEnvelope = recordValue(recordValue(latestUnifiedRow.state).transientWater).levelKg;
    const transientWaterPoint = transientWaterEnvelope === null || transientWaterEnvelope === undefined
      ? null
      : recordValue(transientWaterEnvelope).point;
    artifacts.result.experimentalProvenance = {
      source: reliableDonors.length > 0 ? "observed-history" : "engineering-fallback",
      nutritionSource,
      nutritionFallback: nutritionSource === "episode-engineering-fallback" ? fallbackNutrition : null,
      nutritionUncertainty: {
        nutritionLogStandardDeviation: evidence.nutritionLogStandardDeviation,
        macroCompositionLogStandardDeviation: evidence.macroCompositionLogStandardDeviation,
      },
      anchor: observedAnchorWeightKg === null ? "none" : "observed-weight",
      reasons: [
        ...(reliableDonors.length === 0 ? ["no-complete-valid-recent-nutrition-donor; explicit engineering fallback retained"] : []),
        `physical-glycogen:${String(physicalGlycogen.physicalProvenance)}`,
        ...(inBodyReference ? [`inbody-baseline:${inBodyReference.measuredOn}:${inBodyReference.deviceModel}`] : []),
      ],
      improvements: ["Add complete recent nutrition days to replace the explicit engineering nutrition fallback."],
    };
    artifacts.result.experimentalCurrent = {
      modeledWeightKg: observedAnchorWeightKg ?? artifacts.initialPhysiologicalBodyWeightKg,
      glycogenKg: physicalGlycogenKg,
      fatMassKg: initialParticles[0]?.state.fatMassKg ?? null,
      slowNonFatKg: initialParticles[0]?.state.leanTissueKg ?? null,
      glycogenWaterKg: physicalGlycogenWaterKg,
      transientWaterKg: finiteNumber(transientWaterPoint) ? transientWaterPoint : null,
      restingRmrKcalPerDay: null,
      typicalMaintenanceKcalPerDay: episode.baselineEnergyIntakeKcalPerDay,
      latestExpenditureKcalPerDay: null,
      eligibleDays: reliableDonors.length,
      requestedWindowDays: donorLookback,
      physicalGlycogenProvenance: physicalGlycogen.physicalProvenance as "production-daily-model-state" | "episode-initial-state",
    };
    return artifacts;
  };
  return { run };
}

export async function forecastModelEpisode(
  request: ForecastRequest,
  client: PrismaClient = prisma,
  signal?: AbortSignal,
): Promise<ForecastResult | ForecastBlockedResult> {
  const result = await forecastModelEpisodeWithInternalArtifacts(request, client, signal);
  return "result" in result ? result.result : result;
}
