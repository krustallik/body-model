import { carryUnifiedUncertaintyV1, transitionUnifiedExperimentalPhysiologyV1, type UnifiedChildTransitionsV1 } from "@/model/unified-experimental-physiology-v1/transition";
import { buildUnifiedEnergyLedgerV1 } from "@/model/unified-experimental-physiology-v1/energy-ledger";
import type { UnifiedDurableDayEvidenceV1 } from "@/model/unified-experimental-physiology-v1/source-loader";
import {
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
  serializeUnifiedExperimentalPhysiologyV1,
  type UnifiedExperimentalPhysiologyStateV1,
  type UnifiedNumericEnvelopeV1,
  type UnifiedQualityV1,
  type UnifiedUncertaintyV1,
} from "@/model/unified-experimental-physiology-v1/contracts";
import { physicalGlycogenWaterDeltaV4, resolvePhysicalGlycogenWaterV4 } from "@/model/body-composition/physical-glycogen-water-v4";
import { replayTransientExerciseWaterV2, type ActiveTransientExerciseWaterImpulseV2, type TransientExerciseWaterImpulseV2 } from "@/model/physiology-v7/experimental-transient-exercise-water-v2";
import { EXPERIMENTAL_CESSATION_DETRAINING_V1_REVISION } from "@/model/physiology-v7/experimental-cessation-detraining-v1";
import { EXPERIMENTAL_SKELETAL_MUSCLE_DELTA_V1_REVISION } from "@/model/physiology-v7/experimental-skeletal-muscle-delta-v1";
const envelope = (point: number | null, lower = point, upper = point): UnifiedNumericEnvelopeV1 => ({ point, lower, upper, representation: "engineering-range" });
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const numberValue = (value: unknown): number | null => finite(value) ? value : null;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};

export function childTransitions(
  day: UnifiedDurableDayEvidenceV1,
  prior: UnifiedExperimentalPhysiologyStateV1 | null,
  revision: typeof UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION | typeof UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION = UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
): UnifiedChildTransitionsV1 {
  const slow = object(day.childOutputs.slowTissue?.result);
  const slowState = object(slow.state);
  const previousSlow = object(prior?.slowTissue);
  const fatMass = numberValue(slowState.fatMassKg);
  const slowNonFat = numberValue(slowState.slowNonFatKg);
  const fatDelta = fatMass !== null && finite(previousSlow.fatMassKg) ? fatMass - previousSlow.fatMassKg : null;
  const slowNonFatDelta = slowNonFat !== null && finite(previousSlow.slowNonFatKg) ? slowNonFat - previousSlow.slowNonFatKg : null;
  const slowAvailability = fatMass !== null && slowNonFat !== null ? "available" : "unavailable";

  const glycogen = object(day.childOutputs.glycogen?.result);
  const glycogenState = object(glycogen.state);
  const glycogenRelative = numberValue(glycogenState.relativeDeviationKg);
  const glycogenAvailable = glycogenRelative !== null;
  const glycogenDeltaPoint = numberValue(glycogen.netGlycogenDeltaKg);
  const glycogenDelta = glycogenDeltaPoint === null ? null : envelope(glycogenDeltaPoint, numberValue(glycogen.netGlycogenDeltaLowerKg) ?? glycogenDeltaPoint, numberValue(glycogen.netGlycogenDeltaUpperKg) ?? glycogenDeltaPoint);
  let glycogenChild: UnifiedChildTransitionsV1["glycogen"] = {
    availability: glycogenAvailable ? "available" : "unavailable",
    relativeDeviationKg: glycogenAvailable ? envelope(glycogenRelative, numberValue(glycogenState.relativeDeviationLowerKg), numberValue(glycogenState.relativeDeviationUpperKg)) : null,
    dailyDeltaKg: glycogenDelta,
    provenance: glycogenAvailable ? "experimental-glycogen-state-v2" : "unavailable",
  };

  const water = object(day.childOutputs.glycogenWater?.result);
  const waterPoint = numberValue(water.estimatedGlycogenWaterDeltaKg);
  let glycogenWater: UnifiedChildTransitionsV1["glycogenWater"] = {
    availability: waterPoint === null ? "unavailable" : "available",
    deltaKg: waterPoint === null ? null : envelope(waterPoint, numberValue(water.lowerBoundKg), numberValue(water.upperBoundKg)),
    provenance: waterPoint === null ? "unavailable" : "experimental-glycogen-associated-water-v1",
  };

  if (revision === UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION) {
    const physical = resolvePhysicalGlycogenWaterV4({
      productionRow: day.productionDailyState === null ? null : {
        status: day.productionDailyState.status ?? "complete",
        glycogenKg: day.productionDailyState.glycogenKg ?? null,
      },
      episodeInitialGlycogenKg: day.episodeInitialGlycogenKg,
      episodeBaselineCarbIntakeG: day.episodeBaselineCarbIntakeG,
    });
    const priorPhysical = numberValue(prior?.glycogen.physicalKg);
    const physicalDelta = physical.availability !== "available"
      ? null
      : priorPhysical !== null
        ? physical.glycogenKg - priorPhysical
        : physical.provenance === "episode-initial-state" ? 0
          : numberValue(day.productionDailyState?.deltaGlycogenKg);
    const physicalDeltaProvenance = physicalDelta === null ? "unavailable"
      : priorPhysical !== null ? "production-daily-model-state"
        : physical.provenance === "episode-initial-state" ? "episode-initial-state"
          : "production-daily-model-state";
    glycogenChild = {
      ...glycogenChild,
      availability: physical.availability === "available" ? "available" : "unavailable",
      dailyDeltaKg: physicalDelta === null ? null : envelope(physicalDelta),
      physicalKg: physical.availability === "available" ? physical.glycogenKg : null,
      physicalAvailability: physical.availability,
      physicalProvenance: physical.provenance,
      explicitPhysicalZero: physical.availability === "available" && physical.explicitZero,
      physicalDeltaProvenance,
    };
    const waterDelta = physicalGlycogenWaterDeltaV4(physicalDelta);
    glycogenWater = {
      availability: physical.availability === "available" ? "available" : "unavailable",
      deltaKg: waterDelta === null ? null : envelope(waterDelta),
      provenance: physical.availability === "available" ? "physical-glycogen-water-v4-2p7" : "unavailable",
      physicalKg: physical.availability === "available" ? physical.glycogenWaterKg : null,
      physicalProvenance: physical.provenance,
    };
  }

  const transientRows = day.childOutputs.transientWater;
  const transientBoundaries = day.transientWaterBoundaries;
  if (transientBoundaries.length > 1) {
    throw new Error(`Unified V2 requires one canonical episode model-day per row (${day.date})`);
  }
  let transientWater: UnifiedChildTransitionsV1["transientWater"];
  if (transientBoundaries.length === 0) {
    if (transientRows.length > 0) throw new Error(`V2 transient impulses have no episode boundary on ${day.date}`);
    const previousTransient = object(prior?.transientWater);
    const previousLevel = object(previousTransient.levelKg);
    const previousLedger = previousTransient.activeImpulses;
    const canCarry = previousTransient.availability === "available"
      && [previousLevel.point, previousLevel.lower, previousLevel.upper].every(finite)
      && Array.isArray(previousLedger);
    transientWater = canCarry
      ? {
          availability: "available",
          levelKg: envelope(previousLevel.point as number, previousLevel.lower as number, previousLevel.upper as number),
          activeImpulses: previousLedger,
          relativeKg: envelope(0),
          provenance: "experimental-transient-exercise-water-v2-impulse-ledger",
          episodeId: numberValue(previousTransient.episodeId),
          modelDate: typeof previousTransient.modelDate === "string" ? previousTransient.modelDate : day.date,
          boundaryInstant: typeof previousTransient.boundaryInstant === "string" ? previousTransient.boundaryInstant : null,
        }
      : {
          availability: "unavailable", relativeKg: null, levelKg: null, activeImpulses: [],
          provenance: "unavailable", episodeId: null, modelDate: day.date, boundaryInstant: null,
        };
  } else {
    const currentImpulsesByBoundary = transientBoundaries.map((boundary) => ({
      boundary,
      impulses: transientRows
        .filter((row) => {
          const impulse = object(object(row.result).impulse);
          return impulse.modelEpisodeId === boundary.episodeId && impulse.modelDate === boundary.modelDate;
        })
        .map((row) => {
          if (row.modelRevision !== "experimental-transient-exercise-water-v2-impulse-ledger") {
            throw new Error(`Unified refuses non-V2 transient row ${row.id}`);
          }
          const impulse = object(object(row.result).impulse) as unknown as TransientExerciseWaterImpulseV2;
          if (impulse.contractVersion !== "experimental-transient-exercise-water-v2-impulse-ledger"
              || impulse.modelEpisodeId !== boundary.episodeId
              || impulse.modelDate !== boundary.modelDate
              || impulse.sourceFingerprint !== row.sourceFingerprint) {
            throw new Error(`invalid transient impulse provenance on row ${row.id}`);
          }
          return impulse;
        }),
    }));
    const matchedSessionIds = new Set(currentImpulsesByBoundary.flatMap(({ impulses }) =>
      impulses.map((impulse) => impulse.strengthDiarySessionId)));
    if (matchedSessionIds.size !== transientRows.length) {
      throw new Error(`V2 transient impulse has no matching episode boundary on ${day.date}`);
    }
    const priorLedgerValue = object(prior?.transientWater).activeImpulses;
    const priorLedger = Array.isArray(priorLedgerValue)
      ? priorLedgerValue as ActiveTransientExerciseWaterImpulseV2[]
      : [];
    const replay = replayTransientExerciseWaterV2({
      initialActiveImpulses: priorLedger,
      days: currentImpulsesByBoundary.map(({ boundary, impulses }) => ({ ...boundary, impulses })),
    });
    const first = replay.days[0]!;
    const replayed = replay.days.at(-1)!;
    const levelValues = [replayed.endOfDayLevelKg.lower, replayed.endOfDayLevelKg.point, replayed.endOfDayLevelKg.upper];
    const branchDeltaKg = {
      point: replayed.endOfDayLevelKg.point - first.startOfDayLevelKg.point,
      lower: replayed.endOfDayLevelKg.lower - first.startOfDayLevelKg.lower,
      upper: replayed.endOfDayLevelKg.upper - first.startOfDayLevelKg.upper,
    };
    const rankedDelta = [
      { branch: "point" as const, value: branchDeltaKg.point },
      { branch: "lower" as const, value: branchDeltaKg.lower },
      { branch: "upper" as const, value: branchDeltaKg.upper },
    ].sort((left, right) => left.value - right.value);
    const transientAvailable = levelValues.every(Number.isFinite);
    transientWater = {
      availability: transientAvailable ? "available" : "unavailable",
      levelKg: transientAvailable ? envelope(
        replayed.endOfDayLevelKg.point,
        Math.min(...levelValues),
        Math.max(...levelValues),
      ) : null,
      activeImpulses: replay.activeImpulses,
      relativeKg: transientAvailable ? envelope(
        branchDeltaKg.point,
        rankedDelta[0]!.value,
        rankedDelta.at(-1)!.value,
      ) : null,
      provenance: transientAvailable ? "experimental-transient-exercise-water-v2-impulse-ledger" : "unavailable",
      episodeId: replayed.episodeId,
      modelDate: replayed.modelDate,
      boundaryInstant: replayed.boundaryInstant,
    };
  }

  const dailyMuscle = object(day.childOutputs.relativeMuscle.daily?.result);
  const cumulativeMuscle = object(day.childOutputs.relativeMuscle.cumulative?.result);
  const dailySignal = dailyMuscle.contractVersion === EXPERIMENTAL_SKELETAL_MUSCLE_DELTA_V1_REVISION
    && dailyMuscle.availability === "available"
    ? numberValue(dailyMuscle.estimatedSkeletalMuscleDeltaKg)
    : null;
  const dailySupport = object(dailyMuscle.support).status;
  const cumulativeDiagnostic = cumulativeMuscle.contractVersion === EXPERIMENTAL_CESSATION_DETRAINING_V1_REVISION
    && cumulativeMuscle.availability === "available"
    ? numberValue(object(cumulativeMuscle.state).relativeCumulativeDeltaKg)
    : null;
  const relativeAvailability = dailySignal !== null && cumulativeDiagnostic !== null
    ? "available"
    : dailySignal !== null || cumulativeDiagnostic !== null
      ? "partial"
      : "unavailable";
  const reasons = [
    ...[dailyMuscle.reasons, cumulativeMuscle.reasons]
      .filter(Array.isArray)
      .flatMap((items) => items.filter((item): item is string => typeof item === "string")),
    ...(dailySignal === null ? ["daily-relative-muscle-signal-unavailable"] : []),
    ...(cumulativeDiagnostic === null ? ["episode-cumulative-relative-muscle-diagnostic-unavailable"] : []),
  ];
  const relativeMuscle: UnifiedChildTransitionsV1["relativeMuscle"] = {
    availability: relativeAvailability,
    dailyTrainingSignalKg: dailySignal,
    cumulativeDiagnosticKg: cumulativeDiagnostic,
    supportStatus: dailySupport === "supported" || dailySupport === "degraded" || dailySupport === "outside-supported-domain"
      ? dailySupport
      : "outside-supported-domain",
    authoritativeUse: "forbidden",
    reason: ["relative diagnostic only; never added to body mass", ...reasons].join("; "),
    dailySignalProvenance: dailySignal === null ? "unavailable" : EXPERIMENTAL_SKELETAL_MUSCLE_DELTA_V1_REVISION,
    cumulativeProvenance: cumulativeDiagnostic === null ? "unavailable" : EXPERIMENTAL_CESSATION_DETRAINING_V1_REVISION,
  };

  return {
    slowTissue: { availability: slowAvailability, fatMassKg: fatMass, slowNonFatKg: slowNonFat, provenance: slowAvailability === "available" ? "fat-weight-shadow-v1" : "unavailable", dailyFatDeltaKg: fatDelta, dailySlowNonFatDeltaKg: slowNonFatDelta },
    glycogen: glycogenChild,
    glycogenWater,
    transientWater,
    relativeMuscle,
    ecfContext: { availability: "unavailable", deviationKg: null, provenance: "unavailable" },
  };
}

function quality(day: UnifiedDurableDayEvidenceV1, gapDays: number): UnifiedQualityV1 {
  const missingFields: string[] = [];
  if (day.dailyHealthData === null) missingFields.push("dailyHealthData");
  if (day.productionDailyState === null) missingFields.push("productionDailyState");
  if (day.childOutputs.glycogen === null) missingFields.push("glycogen");
  if (day.childOutputs.slowTissue === null) missingFields.push("slowTissue");
  const gapSeverity = gapDays >= 30 ? "extended-gap" : gapDays >= 10 ? "large-gap" : gapDays >= 3 ? "short-gap" : "none";
  const availability = missingFields.length === 0 ? "available" : missingFields.length < 3 ? "partial" : "unavailable";
  return { availability, gapSeverity, sourceQuality: gapDays > 0 ? "modeled-gap-bridge" : availability === "available" ? "observed" : "missing", missingFields, reasons: missingFields.map((field) => `missing-${field}`), modeledGapBridge: gapDays > 0 };
}

function selectionCoverageNote(day: UnifiedDurableDayEvidenceV1): string | null {
  const quality = day.productionDailyState?.sourceQuality;
  if (quality === null || typeof quality !== "object" || Array.isArray(quality)) return null;
  const selection = (quality as { selectionV1?: unknown }).selectionV1;
  if (selection === null || typeof selection !== "object" || Array.isArray(selection)) return null;
  const coverage = (selection as { energyCoverage?: unknown }).energyCoverage;
  if (coverage === null || typeof coverage !== "object" || Array.isArray(coverage)) return null;
  const unknown = (coverage as { unknownEventCount?: unknown }).unknownEventCount;
  const full = (coverage as { fullCoverage?: unknown }).fullCoverage;
  const known = (coverage as { knownSubtotalKcal?: unknown }).knownSubtotalKcal;
  return `selection-v1-energy-coverage:unknown=${String(unknown)};full=${String(full)};known=${String(known)}`;
}

function uncertainty(prior: UnifiedUncertaintyV1 | null, day: UnifiedDurableDayEvidenceV1, unknownEnergyCount: number): UnifiedUncertaintyV1 {
  const selectionNote = selectionCoverageNote(day);
  const reasons = [
    day.dailyHealthData === null ? "no-daily-health-observation" : "child-output-uncertainty-preserved",
    ...(unknownEnergyCount > 0 ? [`energy-coverage-unknown=${unknownEnergyCount}`] : []),
    ...(selectionNote !== null ? [selectionNote] : []),
  ];
  return carryUnifiedUncertaintyV1(prior, reasons.join("; "));
}

/** Pure shared candidate builder used by both publication and read-only postflight verification. */
export async function buildUnifiedRangeCandidatesV1(input: {
  profileId: number;
  days: readonly UnifiedDurableDayEvidenceV1[];
  targetRevision: typeof UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION | typeof UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION;
  priorState?: UnifiedExperimentalPhysiologyStateV1 | null;
  priorFingerprint?: string | null;
  priorUncertainty?: UnifiedUncertaintyV1 | null;
  previousDate?: string | null;
  previousObservedWeightKg?: number | null;
  initialGapRun?: number;
  onProgress?: () => Promise<void>;
}): Promise<ReturnType<typeof serializeUnifiedExperimentalPhysiologyV1>[]> {
  let priorState = input.priorState ?? null;
  let priorFingerprint = input.priorFingerprint ?? null;
  let priorUncertainty = input.priorUncertainty ?? null;
  let previousDate = input.previousDate ?? null;
  let previousObservedWeight = input.previousObservedWeightKg ?? null;
  let gapRun = input.initialGapRun ?? 0;
  const results: ReturnType<typeof serializeUnifiedExperimentalPhysiologyV1>[] = [];
  for (const day of input.days) {
    const gapDays = day.dailyHealthData === null ? ++gapRun : gapRun;
    const children = childTransitions(day, priorState, input.targetRevision);
    const production = day.productionDailyState;
    const activities = day.workouts.map((workout) => ({
      doseKey: "workout:" + workout.id,
      ...(workout.canonicalEnergyResolution === null || workout.canonicalEnergyResolution === undefined
        ? {}
        : { canonicalEventKey: "canonical-active-energy:" + workout.canonicalEnergyResolution.eventId }),
      kind: "workout" as const,
      garminActiveKcal: workout.activeEnergyKcal,
      bodyCastEstimateKcal: null,
      canonicalResolution: workout.canonicalEnergyResolution ? {
        kcal: workout.canonicalEnergyResolution.currentKcal,
        source: workout.canonicalEnergyResolution.currentSource,
        revision: workout.canonicalEnergyResolution.resolutionRevision,
        stale: workout.canonicalEnergyResolution.isStale,
      } : null,
    }));
    const unknownEnergyCount = activities.filter((activity) => activity.canonicalResolution
      ? activity.canonicalResolution.stale || activity.canonicalResolution.kcal === null
      : activity.garminActiveKcal === null).length;
    const ledger = buildUnifiedEnergyLedgerV1({
      production: {
        dynamicRmrKcalPerDay: production?.dynamicRmrKcalPerDay ?? null,
        tefKcalPerDay: production?.tefKcalPerDay ?? null,
        walkingKcalPerDay: null,
        occupationalKcalPerDay: null,
        workoutKcalPerDay: null,
        stepperKcalPerDay: null,
        activityKcalPerDay: production?.activityKcalPerDay ?? null,
        adaptiveThermogenesisKcalPerDay: production?.adaptiveThermogenesisKcalPerDay ?? null,
        personalOffsetKcalPerDay: null,
        productionTdeeKcalPerDay: production?.energyExpenditureKcal ?? null,
      },
      activities,
    });
    const observedWeight = day.dailyHealthData?.weightKg ?? null;
    const selectionNote = selectionCoverageNote(day);
    const result = transitionUnifiedExperimentalPhysiologyV1({
      contractVersion: input.targetRevision,
      profileId: input.profileId,
      modelEpisodeId: day.modelEpisodeId,
      date: day.date,
      boundaryAt: day.boundaryAt,
      priorState,
      priorStateFingerprint: priorFingerprint,
      children,
      energyLedger: ledger,
      quality: quality(day, gapDays),
      uncertainty: uncertainty(priorUncertainty, day, unknownEnergyCount),
      reconciliation: {
        anchorDate: previousDate,
        anchorWeightKg: previousObservedWeight,
        observedWeightKg: observedWeight,
        reason: previousObservedWeight === null ? "no-prior-observed-weight" : null,
      },
      sourceLineage: sourceLineage(day),
      diagnostics: {
        notes: [
          input.targetRevision === UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION
            ? "Unified V4 physical glycogen water uses production glycogen only; relative shadow is diagnostic"
            : "Unified V3 is shadow-only; production state is read-only input",
          "transient-output-count:" + day.childOutputs.transientWater.length,
          "energy-coverage:unknown=" + unknownEnergyCount,
          ...(selectionNote !== null ? [selectionNote] : []),
        ],
      },
    });
    const serialized = serializeUnifiedExperimentalPhysiologyV1(result);
    results.push(serialized);
    priorState = serialized.state;
    priorFingerprint = serialized.resultFingerprint;
    priorUncertainty = serialized.uncertainty;
    previousDate = day.date;
    if (observedWeight !== null) {
      previousObservedWeight = observedWeight;
      gapRun = 0;
    }
    if (input.onProgress && results.length % 64 === 0) await input.onProgress();
  }
  return results;
}

export function sourceLineage(day: UnifiedDurableDayEvidenceV1) {
  const childOutputs: Array<{ kind: string; id: number; updatedAt: string; sourceFingerprint: string }> = [];
  for (const [kind, row] of [["slowTissue", day.childOutputs.slowTissue], ["glycogen", day.childOutputs.glycogen], ["glycogenWater", day.childOutputs.glycogenWater]] as const) {
    if (row) childOutputs.push({ kind, id: row.id, updatedAt: row.updatedAt, sourceFingerprint: row.sourceFingerprint });
  }
  for (const [kind, row] of [["relativeMuscleDaily", day.childOutputs.relativeMuscle.daily], ["relativeMuscleCumulative", day.childOutputs.relativeMuscle.cumulative]] as const) {
    if (row) childOutputs.push({ kind, id: row.id, updatedAt: row.updatedAt, sourceFingerprint: row.sourceFingerprint });
  }
  for (const row of day.childOutputs.transientWater) childOutputs.push({ kind: "transientWater", id: row.id, updatedAt: row.updatedAt, sourceFingerprint: row.sourceFingerprint });
  return {
    modelEpisodeId: day.modelEpisodeId,
    modelDate: day.date,
    boundaryAt: day.boundaryAt,
    episodePartitionRevision: day.childModelRevisions.episodePartition ?? "missing-episode-partition-revision",
    dailyHealthData: day.dailyHealthData ? { id: day.dailyHealthData.id, updatedAt: day.dailyHealthData.updatedAt } : null,
    productionDailyState: day.productionDailyState ? { id: day.productionDailyState.id, updatedAt: day.productionDailyState.updatedAt, modelVersion: day.productionDailyState.modelVersion } : null,
    workouts: day.workouts.map((row) => ({
      id: row.id,
      updatedAt: row.updatedAt,
      sourceFingerprint: [
        row.sourceIdentity,
        row.canonicalEnergyResolution?.resolutionRevision ?? "no-canonical-resolution",
        row.canonicalEnergyResolution?.currentSource ?? "no-source",
        row.canonicalEnergyResolution?.currentKcal ?? "no-kcal",
        row.canonicalEnergyResolution?.isStale ?? false,
      ].join("|"),
    })),
    diarySessions: day.diarySessions.map((row) => ({ id: row.id, revision: row.revision, updatedAt: row.updatedAt })),
    childModelRevisions: day.childModelRevisions,
    childOutputs,
    transientWaterBoundaries: day.transientWaterBoundaries,
    sourceDate: day.date,
  };
}
