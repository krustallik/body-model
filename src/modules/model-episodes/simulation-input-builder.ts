import { isOccupationalCategory, type OccupationalCategory } from "@/model/occupational-activity";
import { estimateDailyWorkWalking, type CumulativeSnapshot } from "@/model/work-interval-reconstruction";
import { DISTANCE_BY_STEPS_V1, splitLongDistanceByStepsV1 } from "@/model/activity/distance-by-steps-v1";
import {
  canonicalizeWorkoutType,
  hasExplicitStrengthWorkouts,
  resolveExplicitWorkoutActivityKcal,
  type ExplicitWorkoutActivityEvent,
} from "@/model/activity/workout-energy";
import {
  reconstructStairWalkingOverlap,
  type StairOverlapDiagnostic,
} from "@/model/activity/stair-walking-overlap";
import { canonicalizeWorkoutHeartRateEvidenceV7 } from "@/model/activity/workout-heart-rate-v7";
import { canonicalizeWorkoutStepperEvidenceV7 } from "@/model/activity/workout-stepper-v7";
import { enumerateCalendarDates } from "./model-calendar";
import { bridgeActivityGapsV1 } from "./activity-gap-bridge";
import { bridgeNutritionGaps, type NutritionGapPolicy } from "./nutrition-gap-bridge";
import { usesBodyCastStepperEnergy, usesSelectionV1, usesWorkoutAwareActivity } from "./model-version";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { selectCanonicalBodyMassV1, occupationalEnergyDurationHours } from "@/model/activity/canonical-activity-policy-v1";
import { allocateDistanceLedgerV1, dayBoundsAroundV1 } from "@/model/activity/distance-ledger-v1";
import { adaptManualStepperEnergyV1 } from "@/modules/training/manual-stepper-fields-v1";
import { TRADITIONAL_STRENGTH_TRAINING_TYPE } from "@/modules/health/expand-training-workouts";
import type {
  BuiltSimulationDay,
  HistoricalModelSources,
  ModelDaySourceQuality,
  ModelHealthDaySource,
  ModelHeartRateSampleSource,
  ModelSnapshotSource,
  ModelWorkoutSource,
  NutritionVector,
} from "./model-episode.types";

function groupByDate<T extends { date: string }>(values: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const value of values) {
    const current = grouped.get(value.date) ?? [];
    current.push(value);
    grouped.set(value.date, current);
  }
  return grouped;
}

function missing(value: number | null): boolean {
  return value === null;
}

const WALKING_SPEED_LOOKBACK_DAYS = 14;
const DEFAULT_WALKING_SPEED_KMH = 5;

function recentWalkingSpeedKmh(
  date: string,
  days: readonly ModelHealthDaySource[],
): number | null {
  const candidates = days
    .filter((day) => day.date < date && day.averageWalkingSpeedKmh !== null
      && day.averageWalkingSpeedKmh > 0)
    .sort((left, right) => right.date.localeCompare(left.date))
    .slice(0, WALKING_SPEED_LOOKBACK_DAYS)
    .map((day) => day.averageWalkingSpeedKmh!);
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[middle]!;
}

function qualityStatus(input: {
  nutritionIssues: string[];
  activityIssues: string[];
  workIssues: string[];
}): ModelDaySourceQuality["status"] {
  if (input.workIssues.length > 0) return "work-reconstruction-unavailable";
  if (input.nutritionIssues.length > 0) return "missing-nutrition";
  if (input.activityIssues.length > 0) return "missing-activity";
  return "complete";
}

function toWorkoutEvents(input: {
  workouts: readonly ModelWorkoutSource[];
  snapshots: readonly ModelSnapshotSource[];
  stepIntervals: readonly { id: number; startAt: Date; endAt: Date; value: number }[];
  heartRateSamples: readonly ModelHeartRateSampleSource[];
  includeStepperEnergyEvidence: boolean;
}): ExplicitWorkoutActivityEvent[] {
  return [...input.workouts]
    .sort((left, right) => left.startAt.getTime() - right.startAt.getTime())
    .map((workout) => {
      const canonical = canonicalizeWorkoutType(workout.type);
      const event: ExplicitWorkoutActivityEvent = {
        workoutId: workout.id,
        type: workout.type,
        canonicalType: canonical.canonicalType,
        classification: canonical.classification,
        startAt: workout.startAt.toISOString(),
        endAt: workout.endAt.toISOString(),
        durationMinutes: workout.durationMinutes,
        activeEnergyKcal: workout.activeEnergyKcal,
        manualActiveKcal: workout.manualActiveEnergyKcal ?? null,
        manualActiveKcalPresent: workout.manualActiveEnergyKcal !== undefined
          && workout.manualActiveEnergyKcal !== null,
        canonicalEnergyResolution: workout.canonicalEnergyResolution ?? null,
        bodyCastEstimateKcal: workout.bodyCastEstimateKcal ?? null,
        bodyCastEstimateFresh: workout.bodyCastEstimateFresh === true,
        strengthSessionCompleted: workout.strengthSessionCompleted === true,
        mechanicalStepperKcal: workout.mechanicalStepperKcal ?? null,
      };
      if (input.includeStepperEnergyEvidence
          && canonical.classification === "stair-climbing" && canonical.canonicalType !== null) {
        const interval = { startAt: event.startAt, endAt: event.endAt };
        const matchingHr = input.heartRateSamples
          .filter((sample) => sample.timestamp.getTime() >= workout.startAt.getTime()
            && sample.timestamp.getTime() <= workout.endAt.getTime())
          .map((sample) => ({
            timestamp: sample.timestamp.toISOString(),
            bpm: sample.bpm,
            provenance: { provider: sample.source, device: null },
          }));
        const heartRate = canonicalizeWorkoutHeartRateEvidenceV7({
          workoutInterval: interval,
          heartRate: matchingHr.length === 0
            ? { availability: "unavailable" }
            : { availability: "loaded", samples: matchingHr },
        });
        event.stepperEvidence = canonicalizeWorkoutStepperEvidenceV7({
          workoutEnergy: {
            workoutId: workout.id,
            canonicalWorkoutType: canonical.canonicalType,
            startAt: event.startAt,
            endAt: event.endAt,
            durationMinutes: workout.durationMinutes,
            deviceEnergy: workout.activeEnergyKcal === null
              ? { availability: "unavailable", availabilityReason: "no-device-active-energy" }
              : {
                availability: "available",
                sourceValueStatus: "observed",
                valueKcal: workout.activeEnergyKcal,
                semantics: "active",
                provenance: "device-estimate",
              },
            heartRate,
          },
          snapshots: input.snapshots.map((snapshot) => ({
            id: snapshot.id,
            receivedAt: snapshot.receivedAt.toISOString(),
            syncedAt: snapshot.syncedAt?.toISOString() ?? null,
            steps: snapshot.steps,
          })),
          stepIntervals: input.stepIntervals
            .filter((sample) => sample.startAt < workout.endAt && sample.endAt > workout.startAt)
            .map((sample) => ({
              id: sample.id,
              startAt: sample.startAt.toISOString(),
              endAt: sample.endAt.toISOString(),
              stepCount: sample.value,
            })),
        });
      }
      return event;
    });
}

/** Selection v1 drops donors whose distance, energy coverage, mass, or invalidation is incomplete. */
export function eligibleHistoricalDonors(
  modelVersion: string | undefined,
  days: readonly BuiltSimulationDay[],
): BuiltSimulationDay[] {
  if (!usesSelectionV1(modelVersion)) return [...days];
  return days.filter((day) => day.sourceQuality.selectionV1?.historicalDonorEligible === true);
}

/**
 * Builds consecutive local model days without substituting missing data with zero. Gaps of up to a
 * week are filled from the person's nearest recorded days; `maxBridgeDays: 0` turns that off.
 */
export function buildSimulationDays(input: {
  from: string;
  to: string;
  sources: HistoricalModelSources;
  nutritionGapPolicy?: NutritionGapPolicy;
  baselineNutritionFallback?: NutritionVector | null;
  /** Episode physiology version; defaults to legacy v5 walking/strength path. */
  modelVersion?: string;
  /** Event instants are assigned to model days using this episode timezone. */
  timeZone?: string;
  /** Staged selection v1 only. Same-day scale weight still wins when present. */
  unifiedStartOfDayMassKgByDate?: Readonly<Record<string, number | null>>;
}): BuiltSimulationDay[] {
  const workoutAware = usesWorkoutAwareActivity(input.modelVersion ?? "bodycast-physiology-v5");
  const selectionV1 = usesSelectionV1(input.modelVersion);
  const days = new Map(input.sources.days.map((day) => [day.date, day]));
  const intakeMarks = new Map(input.sources.intakeMarks?.map((mark) => [mark.date, mark.level]));
  const snapshots = groupByDate(input.sources.snapshots);
  const activityIntervals = groupByDate(input.sources.activityIntervals ?? []);
  const workIntervals = groupByDate(input.sources.workIntervals);
  const allWorkouts = input.sources.workouts ?? [];
  const workouts = new Map<string, typeof allWorkouts>();
  for (const workout of allWorkouts) {
    const modelDate = input.timeZone === undefined
      ? workout.date
      : instantToLocalDateTime(workout.startAt, input.timeZone).date;
    const rows = workouts.get(modelDate) ?? [];
    rows.push(workout);
    workouts.set(modelDate, rows);
  }
  const allStepIntervals = (input.sources.activityIntervals ?? [])
    .filter((sample) => sample.metric === "steps")
    .map((sample) => ({
      id: sample.id,
      startAt: sample.startAt,
      endAt: sample.endAt,
      value: sample.value,
    }));
  const allHeartRateSamples = input.sources.heartRateSamples ?? [];
  const allWorkoutEvents = workoutAware
    ? allWorkouts.flatMap((workout) => toWorkoutEvents({
      workouts: [workout],
      // Keep legacy cumulative snapshots scoped to the workout's source day;
      // those counters can reset at local midnight. Timed intervals are global
      // to the loaded range and safely bracket a session spanning two dates.
      snapshots: snapshots.get(workout.date) ?? [],
      stepIntervals: allStepIntervals,
      heartRateSamples: allHeartRateSamples,
      includeStepperEnergyEvidence: usesBodyCastStepperEnergy(input.modelVersion ?? "bodycast-physiology-v5"),
    }))
    : [];
  const workoutEventById = new Map(
    allWorkoutEvents.flatMap((event) => event.workoutId === undefined ? [] : [[event.workoutId, event] as const]),
  );
  const dates = enumerateCalendarDates(input.from, input.to);
  const dayFor = (date: string): ModelHealthDaySource => days.get(date) ?? {
    date,
    weightKg: null,
    bodyFatPercent: null,
    caloriesKcal: null,
    proteinG: null,
    fatG: null,
    carbsG: null,
    averageWalkingSpeedKmh: null,
    walkingDistanceKm: null,
    strengthTrainingMinutes: null,
    workoutFeedObserved: null,
  };
  const nutrition = bridgeNutritionGaps({
    days: dates.map((date) => {
      const day = dayFor(date);
      return {
        date,
        caloriesKcal: day.caloriesKcal,
        proteinG: day.proteinG,
        fatG: day.fatG,
        carbsG: day.carbsG,
      };
    }),
    fallbackNutrition: input.baselineNutritionFallback,
    policy: input.nutritionGapPolicy,
  });

  const builtDays = dates.map((date, index): BuiltSimulationDay => {
    const day = dayFor(date);
    const sourceDay = days.get(date);
    // Use a recent personal median (or the model's conservative default when
    // no prior observation exists) only for model calculations. The raw day
    // remains null, so history/provenance continues to show the missing speed.
    const effectiveWalkingSpeedKmh = day.averageWalkingSpeedKmh
      ?? (workoutAware
        ? recentWalkingSpeedKmh(date, input.sources.days) ?? DEFAULT_WALKING_SPEED_KMH
        : null);
    const bridgedNutrition = nutrition[index];
    const dailyIntervals = [...(workIntervals.get(date) ?? [])]
      .sort((left, right) => left.startAt.getTime() - right.startAt.getTime());
    const dailyWorkouts = workouts.get(date) ?? [];
    const cumulativeSnapshots: CumulativeSnapshot[] = (snapshots.get(date) ?? []).map((item) => ({
      timestamp: item.syncedAt ?? item.receivedAt,
      steps: item.steps,
      walkingDistanceKm: item.walkingDistanceKm,
    }));
    const dailyActivityIntervals = activityIntervals.get(date) ?? [];
    const timedDistance = splitLongDistanceByStepsV1({
      distance: dailyActivityIntervals.filter((sample) => sample.metric === "walking-distance-km"),
      steps: allStepIntervals,
    });
    const dailyHeartRateSamples = allHeartRateSamples
      .filter((sample) => sample.date === date);
    const walking = estimateDailyWorkWalking({
      snapshots: cumulativeSnapshots,
      activityIntervals: {
        steps: dailyActivityIntervals.filter((sample) => sample.metric === "steps").map((sample) => ({
          startTime: sample.startAt,
          endTime: sample.endAt,
          value: sample.value,
        })),
        walkingDistanceKm: timedDistance.samples.map((sample) => ({
          startTime: sample.startAt,
          endTime: sample.endAt,
          value: sample.value,
        })),
      },
      intervals: dailyIntervals.map((interval) => ({
        id: interval.id,
        startTime: interval.startAt,
        endTime: interval.endAt,
      })),
      dailyWalkingDistanceKm: day.walkingDistanceKm,
    });

    let outsideWorkWalkingDistanceKm = walking.outsideWorkWalkingDistanceKm;
    // Reconstruction stays honest (null work walk). When the daily total is known,
    // allocate it all outside work so occupation can use category-only fallback
    // without breaking physiological continuity.
    const softIssues: string[] = [];
    if (
      dailyIntervals.length > 0
      && walking.workWalkingDistanceKm === null
      && day.walkingDistanceKm !== null
      && outsideWorkWalkingDistanceKm === null
    ) {
      outsideWorkWalkingDistanceKm = day.walkingDistanceKm;
      softIssues.push("work-walking-unallocated", "outside-work-assumed-from-daily-total");
    }
    let stairDiagnostics: StairOverlapDiagnostic[] = [];
    let workoutEvents: ExplicitWorkoutActivityEvent[] | undefined;

    if (workoutAware) {
      workoutEvents = dailyWorkouts.flatMap((workout) => {
        const event = workoutEventById.get(workout.id);
        return event === undefined ? [] : [event];
      });
      const dailyWalkingDistanceIntervals = timedDistance.samples;
      const stairEventsForOverlap = allWorkoutEvents.filter((event) => {
        if (event.classification !== "stair-climbing") return false;
        if (dailyWorkouts.some((workout) => workout.id === event.workoutId)) return true;
        const workoutStart = new Date(event.startAt).getTime();
        const workoutEnd = new Date(event.endAt).getTime();
        // A session is booked to its start date, but interval walking distance
        // can be recorded on the following date. Include it there for overlap
        // subtraction while retaining its kcal exactly once on its source date.
        return dailyWalkingDistanceIntervals.some((sample) => (
          sample.startAt.getTime() < workoutEnd && sample.endAt.getTime() > workoutStart
        ));
      });
      const stairOverlap = reconstructStairWalkingOverlap({
        snapshots: cumulativeSnapshots.map((snapshot) => ({
          timestamp: snapshot.timestamp,
          steps: snapshot.steps ?? null,
          walkingDistanceKm: snapshot.walkingDistanceKm ?? null,
        })),
        walkingDistanceIntervals: dailyWalkingDistanceIntervals
          .map((sample) => ({
            startAt: sample.startAt,
            endAt: sample.endAt,
            walkingDistanceKm: sample.value,
          })),
        stairWorkouts: stairEventsForOverlap.map((event) => ({
          startAt: new Date(event.startAt),
          endAt: new Date(event.endAt),
          activeEnergyKcal: event.activeEnergyKcal,
          bodyCastEstimateAvailable: event.stepperEvidence?.bracketedSteps.availability === "available",
          bodyCastEstimatePositive: event.stepperEvidence?.bracketedSteps.availability === "available"
            && event.stepperEvidence.bracketedSteps.derivedStepDelta.value > 0,
        })),
        workIntervals: input.sources.workIntervals.map((interval) => ({
          startAt: interval.startAt,
          endAt: interval.endAt,
        })),
      });
      stairDiagnostics = stairOverlap.diagnostics;
      if (!selectionV1 && outsideWorkWalkingDistanceKm !== null) {
        outsideWorkWalkingDistanceKm = Math.max(
          0,
          outsideWorkWalkingDistanceKm - stairOverlap.overlapDistanceKm,
        );
      }
    }

    // Reconciliation chooses one logical activity event for every model
    // version. Applying this before the energy ledger prevents a shared
    // canonical resolution from being counted once per workout alias.
    const suppressedWorkoutIds = new Set<number>();
    for (const link of input.sources.reconciliationLinks ?? []) {
      if (link.suppressGarminEnergy) suppressedWorkoutIds.add(link.garminWorkoutId);
      if (link.suppressManualEnergy) suppressedWorkoutIds.add(link.manualWorkoutId);
    }
    if (workoutEvents !== undefined && suppressedWorkoutIds.size > 0) {
      workoutEvents = workoutEvents.filter((event) => event.workoutId === undefined || !suppressedWorkoutIds.has(event.workoutId));
    }

    let selectionLedger: ReturnType<typeof allocateDistanceLedgerV1> | null = null;
    let selectionUsable = false;
    const canonicalMass = selectionV1
      ? selectCanonicalBodyMassV1({
        sameDayObservedKg: day.weightKg,
        unifiedStartOfDayKg: input.unifiedStartOfDayMassKgByDate?.[date] ?? null,
      })
      : { massKg: day.weightKg, source: "same-day-observed" as const };
    if (workoutEvents !== undefined) {
      if (selectionV1) workoutEvents = workoutEvents.map((event) => {
        const source = allWorkouts.find((workout) => workout.id === event.workoutId);
        if (source?.manualStepCount === undefined && source?.manualActiveEnergyKcal === undefined) return event;
        const adapted = adaptManualStepperEnergyV1({
          manualStepCount: source?.manualStepCount ?? null,
          manualActiveEnergyKcal: source?.manualActiveEnergyKcal ?? null,
          bodyMassKg: canonicalMass.massKg,
        });
        return {
          ...event,
          manualActiveKcalPresent: adapted.manualKcalPresent,
          manualActiveKcal: adapted.manualKcal,
          mechanicalStepperKcal: adapted.mechanicalKcal ?? event.mechanicalStepperKcal ?? null,
        };
      });
      const webEvents: ExplicitWorkoutActivityEvent[] = (input.sources.webOnlyStrengthSessions ?? [])
        .filter((session) => session.date === date)
        .map((session) => {
          const canonical = canonicalizeWorkoutType(TRADITIONAL_STRENGTH_TRAINING_TYPE);
          const durationMinutes = Math.max(0, (session.endAt.getTime() - session.startAt.getTime()) / 60_000);
          return {
            type: TRADITIONAL_STRENGTH_TRAINING_TYPE,
            canonicalType: canonical.canonicalType,
            classification: canonical.classification,
            startAt: session.startAt.toISOString(),
            endAt: session.endAt.toISOString(),
            durationMinutes,
            activeEnergyKcal: null,
            bodyCastEstimateKcal: session.bodyCastEstimateKcal,
            bodyCastEstimateFresh: session.bodyCastEstimateFresh === true,
            strengthSessionCompleted: session.status === "COMPLETED",
            canonicalEnergyResolution: session.canonicalEnergyResolution ?? null,
          };
        });
      workoutEvents = [...workoutEvents, ...webEvents];
    }
    if (selectionV1) {
      const bounds = dayBoundsAroundV1(date, DEFAULT_TIME_ZONE);
      const dayBound = bounds.find((bound) => bound.date === date)!;
      const distanceIntervals = (input.sources.activityIntervals ?? [])
        .filter((sample) => sample.metric === "walking-distance-km"
          && sample.startAt.getTime() < dayBound.endMs
          && sample.endAt.getTime() > dayBound.startMs)
        .map((sample) => ({
          id: String(sample.id),
          startMs: sample.startAt.getTime(),
          endMs: sample.endAt.getTime(),
          distanceKm: sample.value,
        }));
      if (distanceIntervals.length > 0) {
        const stepSamples = (input.sources.activityIntervals ?? [])
          .filter((sample) => sample.metric === "steps")
          .map((sample) => ({
            id: String(sample.id),
            startMs: sample.startAt.getTime(),
            endMs: sample.endAt.getTime(),
            steps: sample.value,
            source: "apple" as const,
          }));
        const workWindows = input.sources.workIntervals
          .filter((interval) => interval.startAt.getTime() < dayBound.endMs
            && interval.endAt.getTime() > dayBound.startMs)
          .map((interval) => ({
            id: String(interval.id),
            startMs: interval.startAt.getTime(),
            endMs: interval.endAt.getTime(),
          }));
        const stepperWindows = (workoutEvents ?? []).filter((event) => event.classification === "stair-climbing")
          .map((event) => ({
            id: String(event.workoutId ?? event.startAt),
            startMs: Date.parse(event.startAt),
            endMs: Date.parse(event.endAt),
          }));
        selectionLedger = allocateDistanceLedgerV1({
          intervals: distanceIntervals,
          stepSamples,
          workWindows,
          stepperWindows,
          dayBounds: bounds,
        });
        const selectionDay = selectionLedger.days.find((item) => item.date === date);
        const dailyTotal = day.walkingDistanceKm;
        const mismatch = dailyTotal !== null
          && selectionDay !== undefined
          && Math.abs(dailyTotal - selectionDay.knownAcceptedSubtotalKm) > 0.001;
        selectionUsable = selectionLedger.complete
          && selectionDay?.complete === true
          && selectionDay?.invalidated !== true
          && !mismatch;
        if (selectionUsable && selectionDay) {
          outsideWorkWalkingDistanceKm = selectionDay.cells.outsideWithoutStepperKm;
        } else {
          outsideWorkWalkingDistanceKm = null;
        }
      }
    }

    const nutritionIssues = ["caloriesKcal", "proteinG", "fatG", "carbsG"]
      .filter((field) => missing(bridgedNutrition[field as keyof Pick<
        NutritionVector,
        "caloriesKcal" | "proteinG" | "fatG" | "carbsG"
      >]));
    const workIssues: string[] = [];
    if (dailyIntervals.some((interval) => !isOccupationalCategory(interval.category))) {
      workIssues.push("occupationalActivity.category");
    }
    // Hard-fail only when outside walking is still unknown after the daily-total fallback.
    if (dailyIntervals.length > 0 && outsideWorkWalkingDistanceKm === null) {
      workIssues.push("outsideWorkWalkingDistanceKm");
    }
    const activityIssues: string[] = [];
    if (outsideWorkWalkingDistanceKm === null) {
      activityIssues.push("outsideWorkWalkingDistanceKm");
    } else if (outsideWorkWalkingDistanceKm > 0
        && effectiveWalkingSpeedKmh === null) {
      activityIssues.push("averageWalkingSpeedKmh");
    }
    const strengthSuppressed = workoutAware
      && workoutEvents !== undefined
      && hasExplicitStrengthWorkouts(workoutEvents);
    // For workout-aware models, an absent strength record means that no
    // strength session was recorded for this day. It is therefore a
    // deterministic zero, even when the optional workout feed itself is
    // absent. Explicit strength workouts remain authoritative below.
    const workoutFeedObserved = day.workoutFeedObserved === true;
    const assumedZeroStrength = workoutAware && !strengthSuppressed && day.strengthTrainingMinutes === null;
    if (!workoutAware && day.strengthTrainingMinutes === null) {
      activityIssues.push("strengthTrainingMinutes");
    }
    if (!sourceDay && dailyIntervals.length === 0) {
      activityIssues.push("occupationalActivity.durationHours");
    }
    const issues = [...new Set([
      ...nutritionIssues, ...activityIssues, ...workIssues, ...softIssues,
    ])];
    const sourceObservationFields = sourceDay
      ? [
          "weightKg", "bodyFatPercent", "caloriesKcal", "proteinG", "fatG", "carbsG",
          "averageWalkingSpeedKmh", "walkingDistanceKm", "strengthTrainingMinutes",
        ].filter((field) => sourceDay[field as keyof ModelHealthDaySource] !== null)
      : [];
    if (cumulativeSnapshots.length > 0) sourceObservationFields.push("healthSyncSnapshots");
    if (dailyIntervals.length > 0) sourceObservationFields.push("workIntervals");
    if (workoutAware && dailyWorkouts.length > 0) sourceObservationFields.push("workouts");
    if (workoutAware && dailyHeartRateSamples.length > 0) sourceObservationFields.push("heartRateSamples");
    if (workoutAware && workoutFeedObserved) sourceObservationFields.push("workoutFeedObserved");
    const sourceQuality: ModelDaySourceQuality = {
      status: qualityStatus({ nutritionIssues, activityIssues, workIssues }),
      issues,
      workIntervalCount: dailyIntervals.length,
      workWalkingDistanceKm: selectionUsable && selectionLedger
        ? (selectionLedger.days.find((item) => item.date === date)?.cells.workWithoutStepperKm ?? 0)
          + (selectionLedger.days.find((item) => item.date === date)?.cells.workWithStepperKm ?? 0)
        : walking.workWalkingDistanceKm,
      outsideWorkWalkingDistanceKm,
      sourceObservationFields,
      workWalkingReconstruction: walking.intervals.map((interval) => ({
        intervalId: interval.intervalId,
        distanceKm: interval.estimatedWalkingDistanceKm.value,
        reason: interval.estimatedWalkingDistanceKm.reason ?? null,
        startMethod: "method" in interval.estimatedWalkingDistanceKm.start
          ? interval.estimatedWalkingDistanceKm.start.method
          : null,
        endMethod: "method" in interval.estimatedWalkingDistanceKm.end
          ? interval.estimatedWalkingDistanceKm.end.method
          : null,
      })),
      workBreaks: dailyIntervals.map((interval) => ({
        intervalId: interval.id,
        breakMinutes: interval.breakMinutes,
        source: interval.breakMinutes === null ? "legacy-unreported" : "user-entered",
      })),
      nutrition: { ...bridgedNutrition.provenance,
        referenceDates: [...bridgedNutrition.provenance.referenceDates],
        observedFields: [...bridgedNutrition.provenance.observedFields],
        imputedFields: [...bridgedNutrition.provenance.imputedFields],
        referenceMacroMadG: bridgedNutrition.provenance.referenceMacroMadG
          ? { ...bridgedNutrition.provenance.referenceMacroMadG }
          : null,
      },
      ...(workoutAware ? {
        stairWalkingOverlap: stairDiagnostics,
        workoutCount: dailyWorkouts.length,
        workoutFeedObserved,
      } : {}),
      ...(timedDistance.applied ? { walkingDistanceTiming: DISTANCE_BY_STEPS_V1 } : {}),
      ...(selectionV1 ? {
        selectionV1: {
          calculationPolicyVersion: "bodycast-active-energy-selection-v1",
          massSource: canonicalMass.source,
          distanceComplete: selectionUsable,
          distanceConflicted: (selectionLedger?.conflictedIntervalIds.length ?? 0) > 0,
          partialCoverage: selectionLedger?.complete === false,
          knownAcceptedSubtotalKm: selectionLedger?.knownAcceptedSubtotalKm ?? null,
          historicalDonorEligible: false,
          invalidatedDates: selectionLedger?.invalidatedDates ?? [],
          energyCoverage: null,
        },
      } : {}),
    };
    if (selectionV1 && sourceQuality.selectionV1) {
      const energyPreview = resolveExplicitWorkoutActivityKcal({
        weightKg: canonicalMass.massKg ?? 0,
        rmrKcalPerDay: 1,
        selectionPolicy: "bodycast-active-energy-selection-v1",
        events: workoutEvents ?? [],
      }).energyCoverage ?? { knownSubtotalKcal: 0, unknownEventCount: 0, fullCoverage: (workoutEvents ?? []).length === 0 };
      const dayInvalidated = selectionLedger?.days.find((item) => item.date === date)?.invalidated === true
        || (selectionLedger?.invalidatedDates.includes(date) ?? false);
      sourceQuality.selectionV1 = {
        ...sourceQuality.selectionV1,
        energyCoverage: energyPreview,
        historicalDonorEligible: selectionUsable
          && canonicalMass.source !== "unavailable"
          && !dayInvalidated
          && energyPreview.fullCoverage,
      };
    }
    const occupationalIntervals = dailyIntervals.map((interval) => {
      const rawHours = (interval.endAt.getTime() - interval.startAt.getTime()) / 3_600_000;
      const stepperOverlapHours = selectionLedger?.workWindowStepperOverlapHours[String(interval.id)] ?? 0;
      return {
        category: isOccupationalCategory(interval.category)
          ? interval.category as OccupationalCategory
          : null,
        durationHours: selectionUsable
          ? occupationalEnergyDurationHours({ workDurationHours: rawHours, stepperOverlapHours })
          : rawHours,
        breakDurationHours: interval.breakMinutes === null ? null : interval.breakMinutes / 60,
        workWalkingDistanceKm: selectionUsable
          ? selectionLedger?.workWindowWithoutStepperKm[String(interval.id)] ?? 0
          : walking.intervals.find(({ intervalId }) => (
            intervalId === interval.id
          ))?.estimatedWalkingDistanceKm.value ?? null,
        averageWalkingSpeedKmh: effectiveWalkingSpeedKmh,
      };
    });

    const strengthTrainingMinutes = strengthSuppressed
      ? 0
      : assumedZeroStrength
        ? 0
        : day.strengthTrainingMinutes;

    return {
      input: {
        date,
        caloriesKcal: bridgedNutrition.caloriesKcal,
        proteinG: bridgedNutrition.proteinG,
        fatG: bridgedNutrition.fatG,
        carbsG: bridgedNutrition.carbsG,
        outsideWorkWalkingDistanceKm,
        averageWalkingSpeedKmh: effectiveWalkingSpeedKmh,
        strengthTrainingMinutes,
        ...(workoutAware ? {
          workoutActivity: {
            events: workoutEvents ?? [],
            ...(selectionV1
              ? { selectionPolicy: "bodycast-active-energy-selection-v1" as const }
              : {}),
          },
        } : {}),
        occupationalActivity: {
          category: null,
          durationHours: sourceDay || dailyIntervals.length > 0 ? 0 : null,
          intervals: sourceDay || dailyIntervals.length > 0 ? occupationalIntervals : undefined,
        },
        sodiumChangeMgPerDay: null,
        measuredWeightKg: selectionV1 ? canonicalMass.massKg : day.weightKg,
      },
      sourceQuality: intakeMarks.has(date) ? { ...sourceQuality, intakeMark: intakeMarks.get(date) } : sourceQuality,
    };
  });
  // Staged selection v1 keeps its own rule: an incomplete distance ledger stays unknown.
  return workoutAware && !selectionV1 && input.nutritionGapPolicy?.maxBridgeDays !== 0
    ? bridgeActivityGapsV1(builtDays)
    : builtDays;
}
