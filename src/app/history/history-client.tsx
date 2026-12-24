"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { DemoDataBadge } from "@/components/demo-data-badge";
import { useI18n } from "@/i18n/i18n-provider";
import type { DailyMetricField } from "@/modules/days/day.types";
import { isCalendarDate } from "@/modules/days/day.schema";
import { formatCalendarDay } from "@/modules/days/metric-format";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import {
  rangeStartDate,
  type HistoryRange,
  type HistoryChartDay,
} from "@/modules/days/history-chart-data";
import { HeartRateDayChart } from "./heart-rate-day-chart";
import { HistoryCharts } from "./history-charts";
import { HistoryPeriodSummary } from "./history-period-summary";
import { SleepNightChart } from "./sleep-night-chart";
import { WorkActivityDialog } from "./work-activity-dialog";
import { TrainingFinishPublicationNotice } from "@/app/training/training-finish-publication-notice";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { HistoryDayDialog, type HistoryMetricFieldDef } from "./history-day-dialog";
import styles from "./history.module.css";

const metricFields: HistoryMetricFieldDef[] = [
  { key: "weightKg", label: "Weight (kg)", shortLabel: "weightKg", placeholder: "89,4" },
  { key: "bodyFatPercent", label: "Body fat (%)", shortLabel: "bodyFatPercent", placeholder: "27,4" },
  { key: "caloriesKcal", label: "Calories (kcal)", shortLabel: "caloriesKcal" },
  { key: "proteinG", label: "Protein (g)", shortLabel: "proteinG" },
  { key: "fatG", label: "Fat (g)", shortLabel: "fatG" },
  { key: "carbsG", label: "Carbs (g)", shortLabel: "carbsG" },
  { key: "steps", label: "Steps", shortLabel: "steps" },
  { key: "activeEnergyKcal", label: "Active energy (kcal)", shortLabel: "activeEnergyKcal" },
  { key: "averageWalkingSpeedKmh", label: "Walking speed (km/h)", shortLabel: "averageWalkingSpeedKmh" },
  { key: "walkingDistanceKm", label: "Walking distance (km)", shortLabel: "walkingDistanceKm" },
  { key: "strengthTrainingMinutes", label: "Training (min)", shortLabel: "strengthTrainingMinutes" },
];

const formMetricFields = metricFields.filter(({ key }) => (
  key !== "activeEnergyKcal" && key !== "strengthTrainingMinutes"
));

function filterFieldsByPreferences<T extends { key: DailyMetricField }>(
  fields: T[],
  prefs: HealthSyncPreferences,
): T[] {
  const showWeight = prefs.weightTracking !== false;
  const showBodyFat = showWeight && prefs.bodyFatTracking !== false;
  const showNutrition = prefs.nutritionTracking !== false;
  const showSteps = prefs.stepsTracking !== false;
  const showWalkingDistance = showSteps && prefs.walkingDistance !== false;
  const showWalkingSpeed = showSteps && prefs.walkingSpeedSync !== false;
  const showTraining = prefs.trainingTracking !== false;
  return fields.filter(({ key }) => {
    if (key === "weightKg") return showWeight;
    if (key === "bodyFatPercent") return showBodyFat;
    if (key === "caloriesKcal" || key === "proteinG" || key === "fatG" || key === "carbsG") return showNutrition;
    if (key === "steps") return showSteps;
    if (key === "walkingDistanceKm") return showWalkingDistance;
    if (key === "averageWalkingSpeedKmh") return showWalkingSpeed;
    if (key === "strengthTrainingMinutes") return showTraining;
    return true;
  });
}

const rangeOptions: Array<{ value: HistoryRange; label: string }> = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: "all", label: "All" },
];

function localizedMetricLabel(key: DailyMetricField, uk: boolean): string {
  if (key === "weightKg") return uk ? "Вага (кг)" : "Weight (kg)";
  if (key === "bodyFatPercent") return uk ? "Частка жиру (%)" : "Body fat (%)";
  if (key === "caloriesKcal") return uk ? "Калорії (ккал)" : "Calories (kcal)";
  if (key === "proteinG") return uk ? "Білки (г)" : "Protein (g)";
  if (key === "fatG") return uk ? "Жири (г)" : "Fat (g)";
  if (key === "carbsG") return uk ? "Вуглеводи (г)" : "Carbs (g)";
  if (key === "steps") return uk ? "Кроки" : "Steps";
  if (key === "activeEnergyKcal") return uk ? "Активна енергія (ккал)" : "Active energy (kcal)";
  if (key === "averageWalkingSpeedKmh") return uk ? "Швидкість ходьби (км/год)" : "Walking speed (km/h)";
  if (key === "walkingDistanceKm") return uk ? "Дистанція ходьби (км)" : "Walking distance (km)";
  return uk ? "Тренування (хв)" : "Training (min)";
}

function localToday(): string {
  return todayInCalendarTimeZone();
}

function resolveInitialSignalState(initialSignalDate: string | undefined, todayDate: string): { date: string; explicit: boolean } {
  let candidate = initialSignalDate;
  if (!candidate && typeof window !== "undefined") {
    const fromUrl = new URLSearchParams(window.location.search).get("signalDate");
    if (fromUrl && isCalendarDate(fromUrl)) candidate = fromUrl;
  }
  if (!candidate || !isCalendarDate(candidate)) return { date: todayDate, explicit: false };
  return { date: candidate > todayDate ? todayDate : candidate, explicit: true };
}

async function responseError(response: Response, uk = false): Promise<string> {
  const fallback = uk ? `Помилка запиту (${response.status})` : `Request failed (${response.status})`;
  try {
    const body = await response.json() as { error?: string; details?: Array<{ message?: string }> };
    const code = body.error;
    if (uk && code === "date_conflict") return "Запис за цю дату вже існує.";
    if (code === "workout_conflict") return uk
      ? "Тренування з таким самим часом уже синхронізоване. Змініть час, щоб зберегти ручний запис."
      : "A synced workout already uses this exact time. Change the time to save a manual workout.";
    if (uk && code === "internal_error") return "Внутрішня помилка. Спробуйте ще раз.";
    return body.details?.[0]?.message ?? code ?? fallback;
  } catch {
    return fallback;
  }
}

async function fetchChartPayload(
  range: HistoryRange,
  getUk: () => boolean,
  signal?: AbortSignal,
): Promise<{ days: HistoryChartDay[]; healthSyncPreferences?: HealthSyncPreferences }> {
  const today = localToday();
  const query = new URLSearchParams({ to: today });
  if (range !== "all") query.set("from", rangeStartDate(range, today));
  const response = await fetch(`/api/v1/history/chart?${query}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error(await responseError(response, getUk()));
  const body = await response.json() as { days: HistoryChartDay[]; healthSyncPreferences?: HealthSyncPreferences };
  return { days: body.days ?? [], healthSyncPreferences: body.healthSyncPreferences };
}

function updateHistoryUrl(range: HistoryRange, replace = false, signalDate?: string, todayDate?: string) {
  const url = new URL(window.location.href);
  if (range !== 30) url.searchParams.set("range", String(range));
  else url.searchParams.delete("range");
  url.searchParams.delete("page");
  if (signalDate !== undefined && todayDate !== undefined) {
    if (signalDate === todayDate) url.searchParams.delete("signalDate");
    else url.searchParams.set("signalDate", signalDate);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  window.history[replace ? "replaceState" : "pushState"](window.history.state, "", next);
}

export function HistoryClient({
  demoMode = false,
  initialRange = 30,
  initialSignalDate,
}: {
  demoMode?: boolean;
  initialRange?: HistoryRange;
  initialPage?: number;
  initialSignalDate?: string;
} = {}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const todayDate = localToday();
  const [chartDays, setChartDays] = useState<HistoryChartDay[]>([]);
  const [chartLoading, setChartLoading] = useState(true);
  const [chartError, setChartError] = useState<string | null>(null);
  const [range, setRange] = useState<HistoryRange>(initialRange);
  const [signalState, setSignalState] = useState<{ date: string; explicit: boolean }>(() => resolveInitialSignalState(initialSignalDate, todayDate));
  const signalDate = signalState.date;
  const signalDateExplicit = signalState.explicit;
  const [healthSyncPreferences, setHealthSyncPreferences] = useState<HealthSyncPreferences>(HEALTH_SYNC_PREFERENCE_DEFAULTS);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [workDate, setWorkDate] = useState<string | null>(null);
  const [editDayDate, setEditDayDate] = useState<string | null>(null);
  const [publicationNotice, setPublicationNotice] = useState<string | null>(null);
  const chartSequenceRef = useRef(0);
  const rangeRef = useRef(range);
  const ukRef = useRef(uk);

  useEffect(() => {
    ukRef.current = uk;
  }, [uk]);

  useEffect(() => {
    rangeRef.current = range;
  }, [range]);

  const refreshCharts = useCallback(() => {
    setChartLoading(true);
    setChartError(null);
    setRefreshVersion((current) => current + 1);
  }, []);

  const selectSignalDate = useCallback((nextDate: string) => {
    const clamped = nextDate > todayDate ? todayDate : nextDate;
    setSignalState({ date: clamped, explicit: true });
    updateHistoryUrl(rangeRef.current, true, clamped, todayDate);
  }, [todayDate]);

  useEffect(() => {
    const readUrlState = () => {
      const params = new URLSearchParams(window.location.search);
      const rangeParam = params.get("range");
      const nextRange: HistoryRange = rangeParam === "all" ? "all"
        : rangeParam === "7" ? 7
          : rangeParam === "90" ? 90
            : 30;
      const rawSignal = params.get("signalDate");
      if (rawSignal && isCalendarDate(rawSignal)) {
        setSignalState({ date: rawSignal > todayDate ? todayDate : rawSignal, explicit: true });
      } else {
        setSignalState({ date: todayDate, explicit: false });
      }
      if (nextRange !== rangeRef.current) {
        setChartLoading(true);
        setChartError(null);
        setRange(nextRange);
      }
    };
    window.addEventListener("popstate", readUrlState);
    return () => window.removeEventListener("popstate", readUrlState);
  }, [todayDate]);

  useEffect(() => {
    const sequence = ++chartSequenceRef.current;
    const controller = new AbortController();
    void fetchChartPayload(range, () => ukRef.current, controller.signal).then((loaded) => {
      if (sequence !== chartSequenceRef.current) return;
      setChartDays(loaded.days);
      if (loaded.healthSyncPreferences) setHealthSyncPreferences(loaded.healthSyncPreferences);
      setChartError(null);
      setChartLoading(false);
    }).catch((loadError: unknown) => {
      if (sequence !== chartSequenceRef.current || controller.signal.aborted) return;
      setChartError(loadError instanceof Error ? loadError.message : (ukRef.current ? "Не вдалося завантажити графіки історії" : "Failed to load history charts"));
      setChartLoading(false);
    });
    return () => controller.abort();
  }, [range, refreshVersion]);

  function selectRange(nextRange: HistoryRange) {
    if (nextRange === range) return;
    setChartLoading(true);
    setChartError(null);
    setRange(nextRange);
    updateHistoryUrl(nextRange, false);
  }

  const visibleFormFields = useMemo(
    () => filterFieldsByPreferences(formMetricFields, healthSyncPreferences),
    [healthSyncPreferences],
  );
  const canEditDay = visibleFormFields.length > 0 || healthSyncPreferences.trainingTracking;

  const showHeartRateSignal = healthSyncPreferences.heartRate;
  const showSleepSignal = healthSyncPreferences.sleepDuration && healthSyncPreferences.sleepPhases;
  const dailySignalCount = (showHeartRateSignal ? 1 : 0) + (showSleepSignal ? 1 : 0);

  const openWorkForDate = useCallback((targetDate?: string) => {
    if (targetDate && isCalendarDate(targetDate)) {
      setWorkDate(targetDate > todayDate ? todayDate : targetDate);
      return;
    }
    setWorkDate(todayDate);
  }, [todayDate]);

  return (
    <main className={styles.page}>
      <a className={styles.skipLink} href="#history-range">{uk ? "Перейти до історії" : "Skip to history data"}</a>
      <div className={styles.navRow}>
        <Link className={styles.brand} href="/dashboard" title={uk ? "Перейти на головний огляд BodyCast" : "Open BodyCast Dashboard"}>
          BodyCast<span>{uk ? "Панель здоров’я" : "Health console"}</span>
        </Link>
        <AppNav active="history" />
      </div>
      <TrainingFinishPublicationNotice />

      <header className={styles.unifiedHeader}>
        <div className={styles.headerTitleBlock}>
          <p className={styles.eyebrow}>
            {uk ? "Фактичні денні показники" : "Actual daily metrics"}
            <DemoDataBadge active={demoMode} />
          </p>
          <h1>{uk ? "Історія здоров’я" : "Health history"}</h1>
        </div>
        <div className={styles.headerControls}>
          <div
            className={styles.rangeSwitch}
            id="history-range"
            tabIndex={-1}
            role="group"
            aria-label={uk ? "Діапазон дат історії" : "History date range"}
          >
            {rangeOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={range === option.value}
                title={option.value === "all"
                  ? (uk ? "Показати всю доступну історію" : "Show all available history")
                  : (uk ? `Показати графіки за останні ${option.value} днів` : `Show charts for the last ${option.value} days`)}
                onClick={() => selectRange(option.value)}
              >
                {uk ? (option.value === "all" ? "Усі" : `${option.value} дн`) : option.label}
              </button>
            ))}
          </div>
          {canEditDay && (
            <button
              className={styles.headerSubtleButton}
              type="button"
              title={uk ? "Вручну відредагувати або видалити показники за будь-який день" : "Manually edit or delete metrics for any day"}
              onClick={() => setEditDayDate(signalDateExplicit ? signalDate : todayDate)}
            >
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.6 12.6 2.5 13.5l.9-3.1 7.9-7.7Z" />
              </svg>
              <span>{uk ? "Редагувати день" : "Edit day"}</span>
            </button>
          )}
          <button
            className={styles.headerIconButton}
            type="button"
            onClick={refreshCharts}
            disabled={chartLoading}
            data-spinning={chartLoading ? "true" : undefined}
            aria-label={uk ? "Оновити" : "Refresh"}
            title={uk ? "Оновити графіки історії" : "Reload history charts"}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.68" />
              <path d="M13.5 2.75v2.75h-2.75" />
            </svg>
          </button>
        </div>
      </header>

      {chartError && <div className={styles.errorBanner} role="alert">{chartError}</div>}
      {publicationNotice && <div className={styles.provenanceHint} role="status">{publicationNotice}</div>}

      <HistoryPeriodSummary days={chartDays} range={range} loading={chartLoading} preferences={healthSyncPreferences} />

      {dailySignalCount > 0 && (
        <section className={styles.bandContainer} data-band="signals" aria-label={uk ? "Пульс і сон за день" : "Daily heart rate and sleep"}>
          <div className={styles.bandHeader}>
            <div>
              <p className={styles.bandEyebrow}>{uk ? "Добовий інспектор" : "Daily signal inspector"}</p>
              <h2 className={styles.bandTitle}>
                {showHeartRateSignal && showSleepSignal
                  ? (uk ? "Пульс і фази сну" : "Heart rate & sleep stages")
                  : showHeartRateSignal
                    ? (uk ? "Пульс за день" : "Heart rate by day")
                    : (uk ? "Фази сну" : "Sleep stages")}
              </h2>
            </div>
            <span className={styles.bandHint}>
              {signalDateExplicit
                ? (uk ? `Обрана дата: ${formatCalendarDay(signalDate, intlLocale)}` : `Selected date: ${formatCalendarDay(signalDate, intlLocale)}`)
                : (uk ? "Автоматично показано останні доступні дані" : "Automatically showing latest available data")}
            </span>
          </div>
          <div className={styles.dailySignals} data-single={dailySignalCount === 1 ? "true" : undefined}>
            {showHeartRateSignal && (
              <section className={styles.heartRateDaySection} aria-label={uk ? "Пульс за обраний день" : "Heart rate for selected day"}>
                <HeartRateDayChart
                  selectedDate={signalDate}
                  fallbackLatest={!signalDateExplicit}
                  onSelectDate={selectSignalDate}
                />
              </section>
            )}

            {showSleepSignal && (
              <section className={styles.heartRateDaySection} aria-label={uk ? "Сон за обрану ніч" : "Sleep for selected night"}>
                <SleepNightChart
                  selectedDate={signalDate}
                  fallbackLatest={!signalDateExplicit}
                  onSelectDate={selectSignalDate}
                />
              </section>
            )}
          </div>
        </section>
      )}

      <HistoryCharts
        days={chartDays}
        range={range}
        loading={chartLoading}
        preferences={healthSyncPreferences}
        onOpenWork={healthSyncPreferences.workTracking ? openWorkForDate : undefined}
      />

      {editDayDate && (
        <HistoryDayDialog
          initialDate={editDayDate}
          fields={visibleFormFields}
          allFields={formMetricFields}
          showTrainingEntry={healthSyncPreferences.trainingTracking}
          localizedMetricLabel={localizedMetricLabel}
          readResponseError={responseError}
          onClose={() => setEditDayDate(null)}
          onSaved={(savedDay) => {
            setEditDayDate(null);
            setPublicationNotice(savedDay.modelPublicationStatus === "stale"
              ? (uk ? "Запис збережено. Публікація похідних модельних даних очікує оновлення." : "Saved. Derived model publication is waiting to refresh.")
              : null);
            refreshCharts();
          }}
          onDeleted={() => {
            setEditDayDate(null);
            refreshCharts();
          }}
        />
      )}
      {workDate && (
        <WorkActivityDialog
          date={workDate}
          onDateChange={(nextDate) => setWorkDate(nextDate)}
          onChanged={() => refreshCharts()}
          onClose={() => setWorkDate(null)}
        />
      )}
    </main>
  );
}
