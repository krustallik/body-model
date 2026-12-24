import { OCCUPATIONAL_CATEGORIES, type OccupationalCategory } from "@/model/occupational-activity";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import type { NutritionTargets } from "@/modules/calorie-diary/nutrition-goals";
import type { DashboardBodyFatSource, DashboardMacroSplit } from "@/modules/days/dashboard-presentation";
import type { DailyMetricDto, DailyMetricField } from "@/modules/days/day.types";
import { formatMetric, formatWithUnit } from "@/modules/days/metric-format";
import type { TrainingDayEventFact } from "@/modules/days/training-day-fact";

export function workCategoryCopy(category: string, uk: boolean): string {
  if (!Object.hasOwn(OCCUPATIONAL_CATEGORIES, category)) return uk ? "Робоча активність" : "Work activity";
  if (!uk) return OCCUPATIONAL_CATEGORIES[category as OccupationalCategory].label;
  const labels: Record<OccupationalCategory, string> = {
    standingLight: "Дуже легка стояча",
    manualLight: "Легка ручна",
    standingLightModerate: "Активна легка",
    manualModerate: "Помірна ручна",
  };
  return labels[category as OccupationalCategory];
}

export function eventTime(instant: string | null, locale: string, uk = false): string {
  if (instant === null) return uk ? "Час не записано" : "Time unavailable";
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(new Date(instant));
}

export function workSourceCopy(source: TrainingDayEventFact["source"], uk: boolean, watchEnabled: boolean): string {
  if (source === "matched" && watchEnabled) return uk ? "Garmin і щоденник тренування" : "Garmin and training diary";
  if (source === "matched") return uk ? "Щоденник тренування" : "Training diary";
  if (source === "diary") return uk ? "Щоденник тренування" : "Training diary";
  return uk ? "Запис активності" : "Activity record";
}

export function buildDashboardMetricTooltip(input: {
  key: DailyMetricField | "totalWorkoutMinutes";
  value: number | null;
  uk: boolean;
  intlLocale: string;
  weightAverage: number | null;
  stepsAverage: number | null;
  nutritionTargets: NutritionTargets | null;
  macroSplit: DashboardMacroSplit | null;
  selectedDayRecord: Pick<DailyMetricDto, "nutritionSource" | "averageWalkingSpeedKmh"> | null;
  workoutEventCount: number;
  bodyFatSource?: DashboardBodyFatSource;
}): string {
  const { key, value, uk, intlLocale, weightAverage, stepsAverage, nutritionTargets, macroSplit, selectedDayRecord, workoutEventCount, bodyFatSource } = input;
  if (key === "weightKg") {
    const avg = weightAverage !== null ? ` · ${uk ? "7д середнє" : "7d avg"}: ${formatWithUnit(weightAverage, "kg", intlLocale, uk)}` : "";
    return uk ? `Вага тіла за вибраний день${avg}` : `Body weight recorded for the selected day${avg}`;
  }
  if (key === "bodyFatPercent") {
    if (bodyFatSource === "inbody-model") {
      return uk
        ? "Частка жиру в тілі за фізіологічною моделлю на основі вимірів InBody (модель рахується до вчора включно)"
        : "Body fat % from the physiology model calibrated to your InBody measurements (modeled through yesterday)";
    }
    return uk
      ? "Частка жиру в тілі з ваг за вибраний день"
      : "Scale body fat % recorded for the selected day";
  }
  if (key === "caloriesKcal") {
    const source = selectedDayRecord?.nutritionSource === "diary"
      ? (uk ? "Щоденник калорій" : "Calorie diary")
      : (uk ? "Синхронізація з телефоном" : "Phone sync");
    const goal = nutritionTargets?.calorieKcal
      ? ` · ${uk ? "Ціль" : "Goal"}: ${formatWithUnit(nutritionTargets.calorieKcal, "kcal", intlLocale, uk)}`
      : "";
    return uk ? `Спожиті калорії за день · Джерело: ${source}${goal}` : `Daily calories consumed · Source: ${source}${goal}`;
  }
  if (key === "proteinG") {
    const pct = macroSplit ? ` · ${macroSplit.proteinPct}% ${uk ? "від енергії БЖВ" : "of macro kcal"}` : "";
    const goal = nutritionTargets?.proteinG ? ` · ${uk ? "Ціль" : "Goal"}: ${formatWithUnit(nutritionTargets.proteinG, "g", intlLocale, uk)}` : "";
    return uk ? `Білки за день (4 ккал/г)${pct}${goal}` : `Daily protein (4 kcal/g)${pct}${goal}`;
  }
  if (key === "fatG") {
    const pct = macroSplit ? ` · ${macroSplit.fatPct}% ${uk ? "від енергії БЖВ" : "of macro kcal"}` : "";
    const goal = nutritionTargets?.fatG ? ` · ${uk ? "Ціль" : "Goal"}: ${formatWithUnit(nutritionTargets.fatG, "g", intlLocale, uk)}` : "";
    return uk ? `Жири за день (9 ккал/г)${pct}${goal}` : `Daily fat (9 kcal/g)${pct}${goal}`;
  }
  if (key === "carbsG") {
    const pct = macroSplit ? ` · ${macroSplit.carbsPct}% ${uk ? "від енергії БЖВ" : "of macro kcal"}` : "";
    const goal = nutritionTargets?.carbsG ? ` · ${uk ? "Ціль" : "Goal"}: ${formatWithUnit(nutritionTargets.carbsG, "g", intlLocale, uk)}` : "";
    return uk ? `Вуглеводи за день (4 ккал/г)${pct}${goal}` : `Daily carbohydrates (4 kcal/g)${pct}${goal}`;
  }
  if (key === "steps") {
    const avg = stepsAverage !== null ? ` · ${uk ? "7д середнє" : "7d avg"}: ${formatMetric(Math.round(stepsAverage), intlLocale)}` : "";
    return uk ? `Кількість пройдених кроків за день${avg}` : `Total steps walked on this day${avg}`;
  }
  if (key === "averageWalkingSpeedKmh") {
    const usingFallback = selectedDayRecord?.averageWalkingSpeedKmh == null && value !== null;
    return uk
      ? (usingFallback
        ? "Середня швидкість ходьби за останні 7–30 днів (за цей день окремого виміру ще немає)"
        : "Середня швидкість ходьби, зафіксована за цей день")
      : (usingFallback
        ? "Average walking speed over the recent 7–30 day window (no direct reading recorded on this day)"
        : "Average walking speed recorded on this day");
  }
  if (key === "totalWorkoutMinutes") {
    return uk
      ? `Сумарна тривалість тренувань за вибраний день (записано подій: ${workoutEventCount})`
      : `Total workout duration on the selected day (recorded events: ${workoutEventCount})`;
  }
  return "";
}
