"use client";

import { memo } from "react";
import type { DailyMetricDto } from "@/modules/days/day.types";
import { formatDurationClock, formatMetric } from "@/modules/days/metric-format";
import { historyWorkoutSummary } from "@/modules/days/history-card-presentation";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import styles from "./history.module.css";

type HistoryCardPreferences = Pick<HealthSyncPreferences, "restingHeartRate" | "sleepDuration">
  & Partial<Pick<HealthSyncPreferences, "healthSyncEnabled" | "weightTracking" | "bodyFatTracking" | "nutritionTracking" | "stepsTracking" | "walkingDistance" | "walkingSpeedSync" | "trainingTracking" | "heartRate">>;

type Props = {
  day: DailyMetricDto;
  intlLocale: string;
  uk: boolean;
  workActivityPresent: boolean | null;
  /** Switched-off HealthSync fields are not listed. Everything is shown when omitted. */
  preferences?: HistoryCardPreferences;
  onDetails: () => void;
  onWork: () => void;
  onEdit: () => void;
  onDelete: () => void;
};

function display(value: number | null | undefined, unit: string, locale: string): string {
  const formatted = formatMetric(value ?? null, locale);
  if (formatted === "—" || unit.length === 0) return formatted;
  return unit === "%" ? `${formatted}${unit}` : `${formatted} ${unit}`;
}

function localizedUnit(unit: string, uk: boolean): string {
  if (!uk) return unit;
  return ({
    kg: "кг",
    kcal: "ккал",
    g: "г",
    km: "км",
    "km/h": "км/год",
    bpm: "уд/хв",
    "%": "%",
  } satisfies Record<string, string>)[unit] ?? unit;
}

function shortWeekday(date: string, intlLocale: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return "";
  return new Intl.DateTimeFormat(intlLocale, { weekday: "short", timeZone: "UTC" }).format(new Date(ms));
}

function Metric({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div title={title}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export const HistoryDayCard = memo(function HistoryDayCard({
  day,
  intlLocale,
  uk,
  workActivityPresent,
  preferences = HEALTH_SYNC_PREFERENCE_DEFAULTS,
  onDetails,
  onWork,
  onEdit,
  onDelete,
}: Props) {
  const showWeight = preferences.weightTracking !== false;
  const showBodyFat = showWeight && preferences.bodyFatTracking !== false;
  const showNutrition = preferences.nutritionTracking !== false;
  const showSteps = preferences.stepsTracking !== false;
  const showWalkingDistance = showSteps && preferences.walkingDistance !== false;
  const showWalkingSpeed = showSteps && preferences.walkingSpeedSync !== false;
  const showTraining = preferences.trainingTracking !== false;
  const showActiveEnergy = preferences.healthSyncEnabled !== false;
  const showRestingHeartRate = preferences.heartRate !== false && preferences.restingHeartRate;
  const showEditable = showWeight || showNutrition || showSteps || showTraining;

  const workStatus = workActivityPresent === null
    ? (uk ? "Статус роботи недоступний" : "Work status unavailable")
    : workActivityPresent
      ? (uk ? "Робочу активність записано" : "Work activity recorded")
      : (uk ? "Робочу активність не записано" : "No work activity recorded");

  const hasSummary = showWeight || showNutrition || showSteps || showTraining;
  const hasSecondary = showBodyFat
    || showNutrition
    || showActiveEnergy
    || showWalkingDistance
    || showWalkingSpeed
    || preferences.sleepDuration
    || showRestingHeartRate;

  const weekday = shortWeekday(day.date, intlLocale);

  return (
    <article
      className={styles.dayCard}
      data-testid="mobile-day-card"
      aria-labelledby={`history-day-${day.date}`}
    >
      <header className={styles.dayCardHeader}>
        <div className={styles.dayCardDateGroup}>
          <h3 id={`history-day-${day.date}`}>
            <time dateTime={day.date}>{day.date}</time>
          </h3>
          {weekday && <span className={styles.weekdayTag} aria-hidden="true">{weekday}</span>}
          {workActivityPresent === true && (
            <span
              className={styles.workPresenceDot}
              title={uk ? "Робочу активність записано" : "Work activity recorded"}
              aria-hidden="true"
            />
          )}
        </div>
        <span
          className={styles.dayWorkStatus}
          title={uk ? "Наявність записаних робочих інтервалів за цей день" : "Whether occupational work intervals are recorded for this day"}
        >
          {workStatus}
        </span>
      </header>

      {hasSummary && (
        <dl className={styles.daySummary}>
          {showWeight && (
            <Metric
              label={uk ? "Вага" : "Weight"}
              value={display(day.weightKg, localizedUnit("kg", uk), intlLocale)}
              title={uk ? "Зафіксована вага тіла за день" : "Recorded body weight for this day"}
            />
          )}
          {showNutrition && (
            <Metric
              label={uk ? "Калорії" : "Calories"}
              value={display(day.caloriesKcal, localizedUnit("kcal", uk), intlLocale) + (day.nutritionSource === "diary" ? (uk ? " · щоденник" : " · diary") : "")}
              title={day.nutritionSource === "diary"
                ? (uk ? "Калорії зі щоденника харчування" : "Calories from calorie diary")
                : (uk ? "Калорії із синхронізації телефона" : "Calories from phone sync")}
            />
          )}
          {showSteps && (
            <Metric
              label={uk ? "Кроки" : "Steps"}
              value={display(day.steps, "", intlLocale)}
              title={uk ? "Загальна кількість кроків за день" : "Total steps walked on this day"}
            />
          )}
          {showTraining && (
            <Metric
              label={uk ? "Тренування" : "Training"}
              value={historyWorkoutSummary(day, uk)}
              title={uk ? "Підсумок тренувань за цей день" : "Summary of workouts recorded on this day"}
            />
          )}
        </dl>
      )}

      {hasSecondary && (
        <details className={styles.daySecondary}>
          <summary title={uk ? "Розгорнути додаткові показники за цей день" : "Expand additional metrics for this day"}>
            {uk ? "Інші показники" : "Other measurements"}
          </summary>
          <dl>
            {showBodyFat && (
              <Metric
                label={uk ? "Жирова маса" : "Body fat"}
                value={display(day.bodyFatPercent, localizedUnit("%", uk), intlLocale)}
                title={uk ? "Відсоток жирової маси з ваги" : "Scale body fat percentage"}
              />
            )}
            {showNutrition && (
              <>
                <Metric label={uk ? "Білки" : "Protein"} value={display(day.proteinG, localizedUnit("g", uk), intlLocale)} title={uk ? "Білки за день (4 ккал/г)" : "Daily protein (4 kcal/g)"} />
                <Metric label={uk ? "Жири" : "Fat"} value={display(day.fatG, localizedUnit("g", uk), intlLocale)} title={uk ? "Жири за день (9 ккал/г)" : "Daily fat (9 kcal/g)"} />
                <Metric label={uk ? "Вуглеводи" : "Carbs"} value={display(day.carbsG, localizedUnit("g", uk), intlLocale)} title={uk ? "Вуглеводи за день (4 ккал/г)" : "Daily carbohydrates (4 kcal/g)"} />
              </>
            )}
            {showActiveEnergy && (
              <Metric
                label={uk ? "Активна енергія" : "Active energy"}
                value={display(day.activeEnergyKcal, localizedUnit("kcal", uk), intlLocale)}
                title={uk ? "Зафіксована активна енергія за день" : "Recorded daily active energy"}
              />
            )}
            {showWalkingDistance && (
              <Metric
                label={uk ? "Дистанція ходьби" : "Walking distance"}
                value={(day.walkingDistanceEstimated ? "≈ " : "") + display(day.walkingDistanceKm, localizedUnit("km", uk), intlLocale)}
                title={day.walkingDistanceEstimated
                  ? (uk ? "Оцінка дистанції за кількістю кроків і довжиною кроку" : "Estimated from steps and step length")
                  : (uk ? "Виміряна дистанція ходьби" : "Measured walking distance")}
              />
            )}
            {showWalkingSpeed && (
              <Metric
                label={uk ? "Швидкість ходьби" : "Walking speed"}
                value={display(day.averageWalkingSpeedKmh, localizedUnit("km/h", uk), intlLocale)}
                title={uk ? "Середня швидкість ходьби за день" : "Average walking speed for the day"}
              />
            )}
            {preferences.sleepDuration && (
              <Metric
                label={uk ? "Тривалість сну" : "Sleep duration"}
                value={formatDurationClock(day.sleepMinutes)}
                title={uk ? "Фактичний час сну за ніч (год:хв)" : "Actual sleep duration for the night (h:mm)"}
              />
            )}
            {showRestingHeartRate && (
              <Metric
                label={uk ? "Пульс у спокої" : "Resting heart rate"}
                value={display(day.restingHeartRateBpm, localizedUnit("bpm", uk), intlLocale)}
                title={uk ? "Останній зафіксований пульс у спокої за день" : "Latest resting heart rate for the day"}
              />
            )}
          </dl>
        </details>
      )}

      <div className={`${styles.actions} ${styles.dayActions}`}>
        {showTraining && (
          <button
            type="button"
            title={uk ? `Переглянути деталі тренувань за ${day.date}` : `View workout details for ${day.date}`}
            aria-label={uk ? `Деталі тренування за ${day.date}` : `Workout details for ${day.date}`}
            onClick={onDetails}
          >
            {uk ? "Деталі" : "Details"}
          </button>
        )}
        <button
          type="button"
          title={uk ? `Додати або змінити робочі інтервали за ${day.date}` : `Add or edit work intervals for ${day.date}`}
          aria-label={uk ? `Робоча активність за ${day.date}` : `Work activity for ${day.date}`}
          onClick={onWork}
        >
          {uk ? "Робота" : "Work"}
        </button>
        {day.hasHealthRecord !== false && showEditable && (
          <button
            type="button"
            title={uk ? `Внести ручні виправлення за ${day.date}` : `Manually edit metrics for ${day.date}`}
            aria-label={uk ? `Редагувати ${day.date}` : `Edit ${day.date}`}
            onClick={onEdit}
          >
            {uk ? "Редагувати" : "Edit"}
          </button>
        )}
        {day.hasHealthRecord !== false && (
          <button
            type="button"
            className={styles.deleteButton}
            title={uk ? `Видалити денні показники за ${day.date}` : `Delete daily metrics for ${day.date}`}
            aria-label={uk ? `Видалити ${day.date}` : `Delete ${day.date}`}
            onClick={onDelete}
          >
            {uk ? "Видалити" : "Delete"}
          </button>
        )}
      </div>
    </article>
  );
});
