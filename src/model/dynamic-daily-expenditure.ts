import type { WalkingBandsRevision } from "./activity/constants";
import { calculateStrengthActivity } from "./activity/strength";
import { calculateWalkingActivity } from "./activity/walking";
import {
  hasExplicitStrengthWorkouts,
  resolveExplicitWorkoutActivityKcal,
  type ExplicitWorkoutActivityInput,
  type WorkoutEnergyResolutionSummaryV1,
} from "./activity/workout-energy";
import {
  reconstructBodyWeightKg,
  type BodyCompositionState,
} from "./body-composition/state";
import {
  calculateDynamicRmr,
  type DynamicRmrParameters,
} from "./dynamic-rmr";
import {
  calculateHybridOccupationalActivity,
  type OccupationalCategory,
} from "./occupational-activity";
import { calculateTef, type TefInput } from "./tef";

type OptionalMeasurement = number | null | undefined;

export type OccupationalActivityIntervalInput = {
  category: OccupationalCategory | null | undefined;
  durationHours: OptionalMeasurement;
  /** Explicit break; null/undefined preserves legacy unreported behavior. */
  breakDurationHours?: OptionalMeasurement;
  /** Reconstructed interval distance; null/undefined selects a labelled category fallback. */
  workWalkingDistanceKm?: OptionalMeasurement;
  /** Daily-average walking speed used only as a walking-duration proxy. */
  averageWalkingSpeedKmh?: OptionalMeasurement;
};

export type DynamicDailyExpenditureInput = {
  bodyComposition: BodyCompositionState;
  rmrParameters: DynamicRmrParameters;
  macros: TefInput;
  outsideWorkWalking: {
    distanceKm: OptionalMeasurement;
    averageSpeedKmh: OptionalMeasurement;
  };
  strength: {
    durationMinutes: OptionalMeasurement;
  };
  /**
   * v7 workout-aware activity. When present, stepper/device/MET workout energy
   * replaces legacy day-level strength minutes whenever explicit strength workouts exist.
   */
  workoutActivity?: ExplicitWorkoutActivityInput;
  occupational: {
    category: OccupationalCategory | null | undefined;
    durationHours: OptionalMeasurement;
    /** Optional non-overlapping intervals; when supplied, the legacy pair is ignored. */
    intervals?: readonly OccupationalActivityIntervalInput[];
  };
  adaptiveThermogenesisKcalPerDay: OptionalMeasurement;
  personalization?: ExpenditurePersonalization;
  walkingBands?: WalkingBandsRevision;
};

export type ExpenditurePersonalization = {
  /** Effective residual expenditure correction; not a direct metabolic measurement. */
  personalOffsetKcalPerDay: number;
  /** Applied once to total modeled net Activity. */
  activityCalibration: number;
};

export const DEFAULT_EXPENDITURE_PERSONALIZATION: Readonly<ExpenditurePersonalization> = {
  personalOffsetKcalPerDay: 0,
  activityCalibration: 1,
};

export type DynamicDailyExpenditureResult = {
  currentPredictedWeightKg: number;
  dynamicRmrKcalPerDay: number;
  tefKcalPerDay: number | null;
  outsideWorkWalkingActivityKcalPerDay: number | null;
  strengthActivityKcalPerDay: number | null;
  workoutActivityKcalPerDay: number | null;
  workoutEnergyResolution: WorkoutEnergyResolutionSummaryV1 | null;
  occupationalActivityKcalPerDay: number | null;
  /** Uncalibrated sum of walking, strength/workout, and occupational net Activity. */
  activityKcalPerDay: number | null;
  calibratedActivityKcalPerDay: number | null;
  adaptiveThermogenesisKcalPerDay: number | null;
  modelTdeeBeforePersonalizationKcalPerDay: number | null;
  personalOffsetKcalPerDay: number;
  activityCalibration: number;
  personalizedTdeeKcalPerDay: number | null;
};

function normalizeOptionalFinite(
  name: string,
  value: OptionalMeasurement,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be finite`);
  return value;
}

function calculateOccupationalComponent(input: {
  category: OccupationalCategory | null | undefined;
  durationHours: OptionalMeasurement;
  intervals?: readonly OccupationalActivityIntervalInput[];
  weightKg: number;
  rmrKcalPerDay: number;
  walkingBands?: WalkingBandsRevision;
}): number | null {
  if (input.intervals !== undefined) {
    let totalDurationHours = 0;
    let totalActivityKcal = 0;
    for (const [index, interval] of input.intervals.entries()) {
      const durationHours = normalizeOptionalFinite(
        `occupational.intervals.${index}.durationHours`,
        interval.durationHours,
      );
      if (durationHours === null) return null;
      totalDurationHours += durationHours;
      if (totalDurationHours > 24) {
        throw new RangeError("total occupational durationHours must not exceed 24");
      }
      if (durationHours === 0) continue;
      if (interval.category === null || interval.category === undefined) return null;
      totalActivityKcal += calculateHybridOccupationalActivity({
        category: interval.category,
        durationHours,
        breakDurationHours: interval.breakDurationHours,
        workWalkingDistanceKm: interval.workWalkingDistanceKm,
        walkingSpeedKmh: interval.averageWalkingSpeedKmh,
        weightKg: input.weightKg,
        rmrKcalPerDay: input.rmrKcalPerDay,
        walkingBands: input.walkingBands,
      }).activityKcal;
    }
    return totalActivityKcal;
  }
  const durationHours = normalizeOptionalFinite("occupational.durationHours", input.durationHours);
  if (durationHours === null) return null;
  if (durationHours === 0) return 0;
  if (input.category === null || input.category === undefined) return null;
  return calculateHybridOccupationalActivity({
    category: input.category,
    durationHours,
    workWalkingDistanceKm: null,
    walkingSpeedKmh: null,
    weightKg: input.weightKg,
    rmrKcalPerDay: input.rmrKcalPerDay,
  }).activityKcal;
}

/**
 * Composes one simulated day's expenditure from the current latent state.
 * Walking distance is explicitly outside work, preserving overlap protection.
 */
export function calculateDynamicDailyExpenditure(
  input: DynamicDailyExpenditureInput,
): DynamicDailyExpenditureResult {
  const personalization = input.personalization ?? DEFAULT_EXPENDITURE_PERSONALIZATION;
  if (!Number.isFinite(personalization.personalOffsetKcalPerDay)) {
    throw new TypeError("personalOffsetKcalPerDay must be finite");
  }
  if (!Number.isFinite(personalization.activityCalibration)) {
    throw new TypeError("activityCalibration must be finite");
  }
  if (personalization.activityCalibration < 0) {
    throw new RangeError("activityCalibration must be nonnegative");
  }
  const currentPredictedWeightKg = reconstructBodyWeightKg(input.bodyComposition);
  const dynamicRmrKcalPerDay = calculateDynamicRmr({
    fatMassKg: input.bodyComposition.fatMassKg,
    leanTissueKg: input.bodyComposition.leanTissueKg,
    parameters: input.rmrParameters,
  });
  const tefKcalPerDay = calculateTef(input.macros);
  const outsideWorkWalkingActivityKcalPerDay = calculateWalkingActivity({
    weightKg: currentPredictedWeightKg,
    rmrKcalPerDay: dynamicRmrKcalPerDay,
    distanceKm: input.outsideWorkWalking.distanceKm,
    averageSpeedKmh: input.outsideWorkWalking.averageSpeedKmh,
    walkingBands: input.walkingBands,
  });

  const workoutResolution = input.workoutActivity
    ? resolveExplicitWorkoutActivityKcal({
      events: input.workoutActivity.events,
      weightKg: currentPredictedWeightKg,
      rmrKcalPerDay: dynamicRmrKcalPerDay,
      selectionPolicy: input.workoutActivity.selectionPolicy,
    })
    : null;
  const workoutActivityKcalPerDay = workoutResolution?.workoutActivityKcal ?? 0;
  const suppressLegacyStrength = workoutResolution !== null
    && hasExplicitStrengthWorkouts(input.workoutActivity!.events);
  let strengthActivityKcalPerDay: number | null;
  if (workoutResolution === null) {
    strengthActivityKcalPerDay = calculateStrengthActivity({
      weightKg: currentPredictedWeightKg,
      rmrKcalPerDay: dynamicRmrKcalPerDay,
      durationMinutes: input.strength.durationMinutes,
    });
  } else if (suppressLegacyStrength || input.workoutActivity?.selectionPolicy === "bodycast-active-energy-selection-v1") {
    // Explicit strength workouts replace legacy day-level strength minutes.
    // Selection v1 never adds the historical strength MET fallback.
    strengthActivityKcalPerDay = workoutActivityKcalPerDay;
  } else {
    const legacyStrengthActivityKcalPerDay = calculateStrengthActivity({
      weightKg: currentPredictedWeightKg,
      rmrKcalPerDay: dynamicRmrKcalPerDay,
      durationMinutes: input.strength.durationMinutes,
    });
    strengthActivityKcalPerDay = legacyStrengthActivityKcalPerDay === null
      ? null
      : legacyStrengthActivityKcalPerDay + workoutActivityKcalPerDay;
  }

  const occupationalActivityKcalPerDay = calculateOccupationalComponent({
    walkingBands: input.walkingBands,
    ...input.occupational,
    weightKg: currentPredictedWeightKg,
    rmrKcalPerDay: dynamicRmrKcalPerDay,
  });
  const adaptiveThermogenesisKcalPerDay = normalizeOptionalFinite(
    "adaptiveThermogenesisKcalPerDay",
    input.adaptiveThermogenesisKcalPerDay,
  );

  const activityComponents = [
    outsideWorkWalkingActivityKcalPerDay,
    strengthActivityKcalPerDay,
    occupationalActivityKcalPerDay,
  ];
  const activityKcalPerDay = activityComponents.some((value) => value === null)
    ? null
    : activityComponents.reduce<number>((total, value) => total + (value as number), 0);
  const calibratedActivityKcalPerDay = activityKcalPerDay === null
    ? null
    : activityKcalPerDay * personalization.activityCalibration;
  if (calibratedActivityKcalPerDay !== null
      && !Number.isFinite(calibratedActivityKcalPerDay)) {
    throw new RangeError("calibrated Activity exceeds finite numeric precision");
  }

  const requiredComponents = [
    tefKcalPerDay,
    activityKcalPerDay,
    adaptiveThermogenesisKcalPerDay,
  ];
  const modelTdeeBeforePersonalizationKcalPerDay = requiredComponents.some(
    (value) => value === null,
  )
    ? null
    : dynamicRmrKcalPerDay
      + (tefKcalPerDay as number)
      + (activityKcalPerDay as number)
      + (adaptiveThermogenesisKcalPerDay as number);
  if (modelTdeeBeforePersonalizationKcalPerDay !== null
      && (!Number.isFinite(modelTdeeBeforePersonalizationKcalPerDay)
        || modelTdeeBeforePersonalizationKcalPerDay <= 0)) {
    throw new RangeError("model expenditure must be positive and finite");
  }
  const personalizedRequiredComponents = [
    tefKcalPerDay,
    calibratedActivityKcalPerDay,
    adaptiveThermogenesisKcalPerDay,
  ];
  const personalizedTdeeKcalPerDay = personalizedRequiredComponents.some(
    (value) => value === null,
  )
    ? null
    : dynamicRmrKcalPerDay
      + (tefKcalPerDay as number)
      + (calibratedActivityKcalPerDay as number)
      + (adaptiveThermogenesisKcalPerDay as number)
      + personalization.personalOffsetKcalPerDay;
  if (personalizedTdeeKcalPerDay !== null
      && (!Number.isFinite(personalizedTdeeKcalPerDay)
        || personalizedTdeeKcalPerDay <= 0)) {
    throw new RangeError("personalized model expenditure must be positive and finite");
  }

  return {
    currentPredictedWeightKg,
    dynamicRmrKcalPerDay,
    tefKcalPerDay,
    outsideWorkWalkingActivityKcalPerDay,
    strengthActivityKcalPerDay,
    workoutActivityKcalPerDay: workoutResolution === null ? null : workoutActivityKcalPerDay,
    workoutEnergyResolution: workoutResolution,
    occupationalActivityKcalPerDay,
    activityKcalPerDay,
    calibratedActivityKcalPerDay,
    adaptiveThermogenesisKcalPerDay,
    modelTdeeBeforePersonalizationKcalPerDay,
    personalOffsetKcalPerDay: personalization.personalOffsetKcalPerDay,
    activityCalibration: personalization.activityCalibration,
    personalizedTdeeKcalPerDay,
  };
}
