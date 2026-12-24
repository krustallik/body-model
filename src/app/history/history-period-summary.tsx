"use client";

import { memo, useMemo } from "react";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import type { DailyMetricDto } from "@/modules/days/day.types";
import type { HistoryChartDay, HistoryRange } from "@/modules/days/history-chart-data";
import { formatDurationMinutes, formatMetric, unitLabel } from "@/modules/days/metric-format";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { useI18n } from "@/i18n/i18n-provider";
import styles from "./history.module.css";

export type PeriodAverages = {
  weightKg: number | null;
  weightLatestKg: number | null;
  weightDeltaKg: number | null;
  bodyFatPercent: number | null;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  steps: number | null;
  walkingDistanceKm: number | null;
  sleepMinutes: number | null;
  restingHeartRateBpm: number | null;
  workoutDays: number;
  workoutTotalMinutes: number;
  observedDays: number;
};

function meanOf(values: Array<number | null | undefined>): number | null {
  const valid = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((acc, v) => acc + v, 0) / valid.length;
}

/** Food, steps and distance of `unfinishedDate` (today) still grow, so that day does not pull their means down. */
export function computePeriodAverages(days: Array<HistoryChartDay | DailyMetricDto>, unfinishedDate?: string): PeriodAverages {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const finished = sorted.filter((day) => day.date !== unfinishedDate);
  const growing = finished.length > 0 ? finished : sorted;
  const weights = sorted.map((d) => d.weightKg).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const weightLatestKg = weights.length > 0 ? weights[weights.length - 1]! : null;
  const weightDeltaKg = weights.length >= 2 ? Number((weights[weights.length - 1]! - weights[0]!).toFixed(1)) : null;

  let workoutDays = 0;
  let workoutTotalMinutes = 0;
  for (const day of sorted) {
    const count = "workoutEventCount" in day
      ? day.workoutEventCount
      : day.trainingDayFact?.eventCount ?? (day.workoutSource === "workouts" ? day.workouts.length : 0);
    if (count > 0 || (typeof day.totalWorkoutMinutes === "number" && day.totalWorkoutMinutes > 0)) {
      workoutDays += 1;
    }
    if (typeof day.totalWorkoutMinutes === "number" && Number.isFinite(day.totalWorkoutMinutes) && day.totalWorkoutMinutes > 0) {
      workoutTotalMinutes += day.totalWorkoutMinutes;
    }
  }

  return {
    weightKg: meanOf(sorted.map((d) => d.weightKg)),
    weightLatestKg,
    weightDeltaKg,
    bodyFatPercent: meanOf(sorted.map((d) => d.bodyFatPercent)),
    caloriesKcal: meanOf(growing.map((d) => d.caloriesKcal)),
    proteinG: meanOf(growing.map((d) => d.proteinG)),
    fatG: meanOf(growing.map((d) => d.fatG)),
    carbsG: meanOf(growing.map((d) => d.carbsG)),
    steps: meanOf(growing.map((d) => d.steps)),
    walkingDistanceKm: meanOf(growing.map((d) => d.walkingDistanceKm)),
    sleepMinutes: meanOf(sorted.map((d) => d.sleepMinutes ?? null)),
    restingHeartRateBpm: meanOf(sorted.map((d) => (
      "restingHeartRateLatest" in d ? d.restingHeartRateLatest : d.restingHeartRate?.latestBpm ?? null
    ))),
    workoutDays,
    workoutTotalMinutes: Math.round(workoutTotalMinutes),
    observedDays: sorted.length,
  };
}

function scrollToChart(chartAnchorId: string) {
  if (typeof document === "undefined") return;
  const el = document.getElementById(chartAnchorId);
  if (el && typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

export const HistoryPeriodSummary = memo(function HistoryPeriodSummary({
  days,
  range,
  loading = false,
  preferences = HEALTH_SYNC_PREFERENCE_DEFAULTS,
}: {
  days: Array<HistoryChartDay | DailyMetricDto>;
  range: HistoryRange;
  loading?: boolean;
  preferences?: Partial<HealthSyncPreferences>;
}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";

  const stats = useMemo(() => computePeriodAverages(days, todayInCalendarTimeZone()), [days]);

  const showWeight = preferences.weightTracking !== false;
  const showNutrition = preferences.nutritionTracking !== false;
  const showSteps = preferences.stepsTracking !== false;
  const showWalkingDistance = showSteps && preferences.walkingDistance !== false;
  const showSleep = preferences.sleepDuration !== false;
  const showRestingHr = preferences.heartRate !== false && preferences.restingHeartRate !== false;
  const showTraining = preferences.trainingTracking !== false;

  const periodLabel = range === "all"
    ? (uk ? "за весь час" : "all time")
    : (uk ? `за ${range} дн` : `last ${range}d`);

  type KpiTile = {
    id: string;
    targetId: string;
    tone: "body" | "nutrition" | "steps" | "sleep" | "heart" | "movement";
    label: string;
    value: string;
    sub: string;
    tooltip: string;
  };

  const tiles: KpiTile[] = [];
  if (showWeight) {
    const delta = stats.weightDeltaKg;
    const deltaStr = delta === null
      ? (uk ? "Немає пари зважувань" : "Need 2 weigh-ins")
      : delta === 0
        ? (uk ? "Без змін за період" : "Flat over period")
        : `${delta > 0 ? "+" : ""}${formatMetric(delta, intlLocale)} ${uk ? "кг" : "kg"} ${periodLabel}`;
    tiles.push({
      id: "weight",
      targetId: "history-chart-weight-body-fat",
      tone: "body",
      label: uk ? "Остання вага" : "Latest weight",
      value: stats.weightLatestKg === null ? "—" : `${formatMetric(stats.weightLatestKg, intlLocale)} ${uk ? "кг" : "kg"}`,
      sub: deltaStr,
      tooltip: uk ? "Остання зафіксована вага та зміна відносно початку обраного періоду. Натисніть, щоб перейти до графіка." : "Latest weight and change from start of selected range. Click to jump to chart.",
    });
  }
  if (showNutrition) {
    tiles.push({
      id: "nutrition",
      targetId: "history-chart-nutrition",
      tone: "nutrition",
      label: uk ? "Середні калорії" : "Avg calories",
      value: stats.caloriesKcal === null ? "—" : `${formatMetric(Math.round(stats.caloriesKcal), intlLocale)} ${uk ? "ккал" : "kcal"}`,
      sub: stats.proteinG === null
        ? (uk ? "Середнє за дні із записами" : "Mean on logged days")
        : (uk ? `Білки ~${Math.round(stats.proteinG)} г/день` : `Protein ~${Math.round(stats.proteinG)} g/day`),
      tooltip: uk ? "Середня калорійність і білки за дні з даними у вибраному діапазоні. Натисніть, щоб перейти до графіка." : "Average daily calories and protein over logged days. Click to jump to chart.",
    });
  }
  if (showSteps) {
    tiles.push({
      id: "steps",
      targetId: "history-chart-steps",
      tone: "steps",
      label: uk ? "Середні кроки" : "Avg steps",
      value: stats.steps === null ? "—" : formatMetric(Math.round(stats.steps), intlLocale),
      sub: !showWalkingDistance || stats.walkingDistanceKm === null
        ? (uk ? "Кроків на день" : "Steps per day")
        : (uk ? `~${formatMetric(Number(stats.walkingDistanceKm.toFixed(1)), intlLocale)} км/день` : `~${formatMetric(Number(stats.walkingDistanceKm.toFixed(1)), intlLocale)} km/day`),
      tooltip: uk ? "Середня кількість кроків і дистанція ходьби за день. Натисніть, щоб перейти до графіка." : "Average daily steps and walking distance. Click to jump to chart.",
    });
  }
  if (showSleep) {
    tiles.push({
      id: "sleep",
      targetId: "history-chart-sleep-duration",
      tone: "sleep",
      label: uk ? "Середній сон" : "Avg sleep",
      value: stats.sleepMinutes === null ? "—" : formatDurationMinutes(Math.round(stats.sleepMinutes), uk ? "uk" : "en"),
      sub: uk ? `За ніч · ${periodLabel}` : `Per night · ${periodLabel}`,
      tooltip: uk ? "Середня тривалість фактичного сну за вибраний період. Натисніть, щоб перейти до графіка." : "Average nightly sleep duration over selected range. Click to jump to chart.",
    });
  }
  if (showRestingHr) {
    tiles.push({
      id: "heart",
      targetId: "history-chart-resting-heart-rate",
      tone: "heart",
      label: uk ? "Пульс у спокої" : "Resting HR",
      value: stats.restingHeartRateBpm === null ? "—" : `${Math.round(stats.restingHeartRateBpm)} ${unitLabel("bpm", uk)}`,
      sub: uk ? `Середнє · ${periodLabel}` : `Mean · ${periodLabel}`,
      tooltip: uk ? "Середній пульс у спокої за вибраний період. Натисніть, щоб перейти до графіка." : "Average resting heart rate over selected range. Click to jump to chart.",
    });
  }
  if (showTraining) {
    tiles.push({
      id: "training",
      targetId: "history-chart-movement-training",
      tone: "movement",
      label: uk ? "Тренування" : "Workouts",
      value: stats.workoutDays === 0 ? "0" : (uk ? `${stats.workoutDays} дн` : `${stats.workoutDays}d`),
      sub: stats.workoutTotalMinutes > 0
        ? (uk ? `Усього ${formatDurationMinutes(stats.workoutTotalMinutes, "uk")}` : `Total ${formatDurationMinutes(stats.workoutTotalMinutes, "en")}`)
        : (uk ? `Днів із тренуванням ${periodLabel}` : `Workout days ${periodLabel}`),
      tooltip: uk ? "Кількість днів із тренуваннями та сумарна тривалість за період. Натисніть, щоб перейти до графіка." : "Workout days and total duration over selected range. Click to jump to chart.",
    });
  }

  if (tiles.length === 0) return null;

  return (
    <section
      className={styles.kpiStrip}
      aria-label={uk ? "Зведення за період" : "Period overview"}
      data-updating={loading && days.length > 0 ? "true" : undefined}
    >
      {tiles.map((tile) => (
        <button
          key={tile.id}
          type="button"
          className={styles.kpiTile}
          data-tone={tile.tone}
          title={tile.tooltip}
          onClick={() => scrollToChart(tile.targetId)}
        >
          <span className={styles.kpiLabel}>
            <i aria-hidden="true" />
            {tile.label}
          </span>
          <strong className={styles.kpiValue}>{loading && days.length === 0 ? "…" : tile.value}</strong>
          <span className={styles.kpiSub}>{tile.sub}</span>
        </button>
      ))}
    </section>
  );
});
