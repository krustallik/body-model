import { resolveFeatureAvailability } from "@/modules/profile/feature-availability";
import { resolveHealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { aggregateDiaryNutritionV1 } from "@/modules/nutrition-source/source-selection-v1";
import {
  averageLoggedIntake,
  completedAgeYears,
  INTAKE_WINDOW_DAYS,
  projectSimpleWeight,
  simpleWeightForecastStatus,
  WEIGH_IN_WINDOW_DAYS,
  type SimpleForecastBlock,
  type SimpleProjection,
} from "@/model/simple-weight-forecast/simple-weight-forecast-v1";
import { simpleForecastRepository } from "./simple-forecast.repository";

export type SimpleForecastResult =
  | { mode: "full" }
  | { mode: "unavailable"; reason: "weight_off" }
  | {
      mode: "simple";
      status: "ok" | "blocked";
      reason: SimpleForecastBlock | null;
      asOfDate: string;
      lastWeighIn: { date: string; weightKg: number } | null;
      weighInWindowDays: number;
      averageIntakeKcal: number | null;
      projection: SimpleProjection | null;
      targetWeightKg: number | null;
    };

/**
 * The simple forecast for a profile with phone sync off. Full sync keeps the
 * existing forecast (`mode: "full"`). Weight off hides the forecast entirely.
 */
export async function getSimpleWeightForecast(profileId: number, now = new Date()): Promise<SimpleForecastResult | null> {
  const inputs = await simpleForecastRepository.getProfileInputs(profileId);
  if (!inputs) return null;
  const preferences = resolveHealthSyncPreferences(inputs.healthSyncPreferences);
  const availability = resolveFeatureAvailability(preferences);
  if (preferences.healthSyncEnabled) return { mode: "full" };
  if (!availability.weight) return { mode: "unavailable", reason: "weight_off" };

  const asOfDate = todayInCalendarTimeZone(now);
  const fromDate = addCalendarDays(asOfDate, -(INTAKE_WINDOW_DAYS - 1));
  const [lastWeighIn, diaryRows] = await Promise.all([
    simpleForecastRepository.getLatestWeighIn(profileId, asOfDate),
    simpleForecastRepository.getDiaryRows(profileId, fromDate, asOfDate),
  ]);

  const dailyTotals = [...aggregateDiaryNutritionV1(diaryRows)].map(([date, values]) => ({ date, kcal: values.caloriesKcal }));
  const averageIntakeKcal = averageLoggedIntake(dailyTotals, asOfDate);
  const sex = inputs.sex === "male" || inputs.sex === "female" ? inputs.sex : null;
  const ageYears = completedAgeYears(inputs.dateOfBirth ? inputs.dateOfBirth.toISOString().slice(0, 10) : null, asOfDate);
  const heightCm = inputs.heightCm === null ? null : Number(inputs.heightCm);
  const profileComplete = sex !== null && ageYears !== null && heightCm !== null;
  const status = simpleWeightForecastStatus({
    profileComplete,
    nutritionOn: availability.nutrition,
    latestWeighInDate: lastWeighIn?.date ?? null,
    averageIntakeKcal,
    asOfDate,
  });
  const targetWeightKg = inputs.targetWeightKg === null ? null : Number(inputs.targetWeightKg);

  if (status.status === "blocked" || sex === null || ageYears === null || heightCm === null || averageIntakeKcal === null || !lastWeighIn) {
    return {
      mode: "simple", status: "blocked", reason: status.status === "blocked" ? status.reason : "profile_required",
      asOfDate, lastWeighIn, weighInWindowDays: WEIGH_IN_WINDOW_DAYS, averageIntakeKcal, projection: null, targetWeightKg,
    };
  }
  const projection = projectSimpleWeight({
    sex, ageYears, heightCm, startWeightKg: lastWeighIn.weightKg, averageIntakeKcal, targetWeightKg,
  });
  return {
    mode: "simple", status: "ok", reason: null, asOfDate, lastWeighIn,
    weighInWindowDays: WEIGH_IN_WINDOW_DAYS, averageIntakeKcal, projection, targetWeightKg,
  };
}
