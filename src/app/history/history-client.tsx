"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { DemoDataBadge } from "@/components/demo-data-badge";
import { useI18n } from "@/i18n/i18n-provider";
import type { DailyMetricDto, DailyMetricField } from "@/modules/days/day.types";
import { DAILY_METRIC_FIELDS } from "@/modules/days/day.types";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { summarizeDayWorkouts } from "@/modules/days/day-workout-presentation";
import type { TrainingDayFact } from "@/modules/days/training-day-fact";
import { HISTORY_MAX_PAGE } from "@/modules/days/history-pagination";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime, localDateTimeToInstant } from "@/model/time-zone";
import {
  rangeStartDate,
  sortDaysNewestFirst,
  type HistoryRange,
  type HistoryChartDay,
} from "@/modules/days/history-chart-data";
import { historyRecordCount } from "@/modules/days/history-card-presentation";
import { formatDurationClock, formatMetric } from "@/modules/days/metric-format";
import { HeartRateDayChart } from "./heart-rate-day-chart";
import { HistoryCharts } from "./history-charts";
import { SleepNightChart } from "./sleep-night-chart";
import { WorkActivityDialog } from "./work-activity-dialog";
import { WorkoutDetailsDialog } from "./workout-details-dialog";
import { TrainingFinishPublicationNotice } from "@/app/training/training-finish-publication-notice";
import { HistoryDayCard } from "./history-day-card";
import styles from "./history.module.css";

type FormValues = Record<DailyMetricField, string> & { date: string };
type WorkoutForm = { id?: number; type: string; startAt: string; durationMinutes: string; activeEnergyKcal: string };
type EditorState = {
  mode: "create" | "edit";
  values: FormValues;
  workouts: WorkoutForm[];
  legacyWorkoutFields: boolean;
} | null;

const metricFields: Array<{
  key: DailyMetricField;
  label: string;
  shortLabel: string;
  placeholder?: string;
}> = [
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

const tableFields = metricFields.filter(({ key }) => key !== "activeEnergyKcal");
const formMetricFields = metricFields.filter(({ key }) => (
  key !== "activeEnergyKcal" && key !== "strengthTrainingMinutes"
));
const compactTableKeys = new Set<DailyMetricField>([
  "averageWalkingSpeedKmh",
  "walkingDistanceKm",
  "strengthTrainingMinutes",
]);
const rangeOptions: Array<{ value: HistoryRange; label: string }> = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: "all", label: "All" },
];

function localizedMetricLabel(key: DailyMetricField, uk: boolean): string {
  const parts = headerParts(key, uk);
  return parts.unit ? `${parts.main} (${parts.unit})` : parts.main;
}

function headerParts(key: DailyMetricField, uk: boolean): { main: string; unit: string } {
  if (key === "weightKg") return { main: uk ? "Вага" : "Weight", unit: uk ? "кг" : "kg" };
  if (key === "bodyFatPercent") return { main: uk ? "Жирова маса" : "Body fat", unit: "%" };
  if (key === "caloriesKcal") return { main: uk ? "Калорії" : "Calories", unit: uk ? "ккал" : "kcal" };
  if (key === "proteinG") return { main: uk ? "Білки" : "Protein", unit: uk ? "г" : "g" };
  if (key === "fatG") return { main: uk ? "Жири" : "Fat", unit: uk ? "г" : "g" };
  if (key === "carbsG") return { main: uk ? "Вуглеводи" : "Carbs", unit: uk ? "г" : "g" };
  if (key === "steps") return { main: uk ? "Кроки" : "Steps", unit: "" };
  if (key === "activeEnergyKcal") return { main: uk ? "Активна енергія" : "Active energy", unit: uk ? "ккал" : "kcal" };
  if (key === "averageWalkingSpeedKmh") return { main: uk ? "Швидкість ходьби" : "Walking speed", unit: uk ? "км/год" : "km/h" };
  if (key === "walkingDistanceKm") return { main: uk ? "Дистанція ходьби" : "Walking distance", unit: uk ? "км" : "km" };
  return { main: uk ? "Тренування" : "Training", unit: uk ? "хв" : "min" };
}

function dayHasWorkoutDetail(day: DailyMetricDto): boolean {
  return (day.trainingDayFact?.eventCount ?? day.workouts.length) > 0;
}

function tableMetricValue(day: DailyMetricDto, key: DailyMetricField): number | null {
  if (key !== "strengthTrainingMinutes") return day[key];
  if (day.trainingDayFact) return day.trainingDayFact.durationMinutes;
  return day.workoutSource === "none" || day.workoutSource === "legacy-strength"
    ? 0
    : day.totalWorkoutMinutes;
}

function localToday(): string {
  return todayInCalendarTimeZone();
}

function eventOnlyHistoryDay(fact: TrainingDayFact): DailyMetricDto {
  const summary = summarizeDayWorkouts({
    workouts: fact.events.map((event) => ({
      id: event.workoutId ?? undefined,
      syncProtected: event.syncProtected,
      type: event.type,
      startAt: event.occurrenceAt,
      endAt: event.endAt,
      durationMinutes: event.durationMinutes,
      activeEnergyKcal: event.activeEnergyKcal,
      energySource: event.energySource,
      diaryOnly: event.diaryOnly,
      matchedDiarySession: event.diarySessionId === null ? null : {
        id: event.diarySessionId,
        program: event.diaryProgramName === null ? null : { name: event.diaryProgramName },
      },
      exerciseDetailAvailability: event.exerciseDetailAvailability,
      loggedSetCount: event.loggedSetCount,
    })),
    legacyStrengthTrainingMinutes: null,
    trainingDayFact: fact,
  });
  const emptyMetrics = Object.fromEntries(DAILY_METRIC_FIELDS.map((field) => [field, null])) as Record<DailyMetricField, number | null>;
  return {
    ...emptyMetrics,
    date: fact.date,
    updatedAt: null,
    hasHealthRecord: false,
    workouts: summary.workouts,
    totalWorkoutMinutes: fact.durationMinutes,
    workoutSource: fact.eventCount > 0 ? "workouts" : "none",
    workoutFeedObserved: null,
    trainingDayFact: fact,
    heartRate: { sampleCount: 0, minBpm: null, maxBpm: null, avgBpm: null, latestBpm: null, latestTimestamp: null, samples: [] },
    restingHeartRate: { sampleCount: 0, minBpm: null, maxBpm: null, avgBpm: null, latestBpm: null, latestTimestamp: null, samples: [] },
    restingHeartRateBpm: null,
    sleepMinutes: null,
    sleep: null,
  } as DailyMetricDto;
}

function emptyForm(): FormValues {
  return Object.fromEntries([
    ["date", localToday()],
    ...metricFields.map(({ key }) => [key, ""]),
  ]) as FormValues;
}

function editForm(day: DailyMetricDto): FormValues {
  return Object.fromEntries([
    ["date", day.date],
    ...metricFields.map(({ key }) => [key, day[key] === null ? "" : String(day[key])]),
  ]) as FormValues;
}

function toLocalDateTime(iso: string): string {
  const local = instantToLocalDateTime(new Date(iso), DEFAULT_TIME_ZONE);
  return `${local.date}T${local.time}`;
}

function localDateTimeInputToIso(value: string): string {
  const separator = value.indexOf("T");
  if (separator < 1) throw new RangeError("local date and time are required");
  return localDateTimeToInstant(value.slice(0, separator), value.slice(separator + 1), DEFAULT_TIME_ZONE).toISOString();
}

function workoutForm(day: DailyMetricDto): WorkoutForm[] {
  return day.workouts.filter((workout) => workout.manualEditable === true).map((workout) => ({
    ...(workout.id === undefined ? {} : { id: workout.id }),
    type: workout.type,
    startAt: toLocalDateTime(workout.startAt),
    durationMinutes: workout.durationMinutes === null
      ? workout.endAt === null ? "" : String(Math.max(1, Math.round((new Date(workout.endAt).getTime() - new Date(workout.startAt).getTime()) / 60_000)))
      : String(workout.durationMinutes),
    activeEnergyKcal: workout.activeEnergyKcal === null ? "" : String(workout.activeEnergyKcal),
  }));
}

function newWorkout(date: string): WorkoutForm {
  return { type: "", startAt: `${date}T12:00`, durationMinutes: "", activeEnergyKcal: "" };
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

async function fetchChartDays(range: HistoryRange, uk = false, signal?: AbortSignal): Promise<HistoryChartDay[]> {
  const today = localToday();
  const query = new URLSearchParams({ to: today });
  if (range !== "all") query.set("from", rangeStartDate(range, today));
  const response = await fetch(`/api/v1/history/chart?${query}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error(await responseError(response, uk));
  const body = await response.json() as { days: HistoryChartDay[] };
  return body.days;
}

type HistoryPageResponse = {
  days: DailyMetricDto[];
  trainingDays: TrainingDayFact[];
  page: number;
  pageCount: number;
  totalDateKeys: number;
  hasPrevious: boolean;
  hasNext: boolean;
};

function updateHistoryUrl(range: HistoryRange, page: number, replace: boolean) {
  const url = new URL(window.location.href);
  url.searchParams.set("range", String(range));
  if (page > 1) url.searchParams.set("page", String(page));
  else url.searchParams.delete("page");
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  window.history[replace ? "replaceState" : "pushState"](window.history.state, "", next);
}

async function fetchHistoryPage(range: HistoryRange, page: number, uk: boolean, signal?: AbortSignal): Promise<{
  days: DailyMetricDto[];
  workActivityDates: Set<string> | null;
  response: HistoryPageResponse;
}> {
  const today = localToday();
  const query = new URLSearchParams({ to: today, page: String(page) });
  if (range !== "all") query.set("from", rangeStartDate(range, today));
  const response = await fetch(`/api/v1/history?${query}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error(await responseError(response, uk));
  const body = await response.json() as HistoryPageResponse;
  const daysByDate = new Map(body.days.map((day) => [day.date, day]));
  for (const fact of body.trainingDays) {
    if (fact.eventCount > 0 && !daysByDate.has(fact.date)) daysByDate.set(fact.date, eventOnlyHistoryDay(fact));
  }
  const days = sortDaysNewestFirst([...daysByDate.values()]);
  const workActivityDates = await fetchWorkActivityDates(days.map(({ date }) => date), signal);
  if (workActivityDates === null) return { days, workActivityDates: null, response: body };
  const visibleDates = new Set(days.map(({ date }) => date));
  return {
    days,
    workActivityDates: new Set([...workActivityDates].filter((date) => visibleDates.has(date))),
    response: body,
  };
}

async function fetchWorkActivityDates(dates: readonly string[], signal?: AbortSignal): Promise<Set<string> | null> {
  try {
    const responses = await Promise.all(dates.map((date) => fetch(`/api/v1/work-intervals?date=${encodeURIComponent(date)}`, { cache: "no-store", signal })));
    if (responses.some((response) => !response.ok)) return null;
    const bodies = await Promise.all(responses.map(async (response) => response.json() as Promise<{ intervals?: Array<{ date?: unknown }> }>));
    return new Set(bodies.flatMap(({ intervals }) => (intervals ?? []).flatMap(({ date }) => typeof date === "string" ? [date] : [])));
  } catch {
    return null;
  }
}

export function HistoryClient({ demoMode = false, initialRange = 30, initialPage = 1 }: {
  demoMode?: boolean;
  initialRange?: HistoryRange;
  initialPage?: number;
} = {}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const [days, setDays] = useState<DailyMetricDto[]>([]);
  const [chartDays, setChartDays] = useState<HistoryChartDay[]>([]);
  const [workActivityDates, setWorkActivityDates] = useState<Set<string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [chartLoading, setChartLoading] = useState(true);
  const [tableError, setTableError] = useState<string | null>(null);
  const [pageLoadFailed, setPageLoadFailed] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState>(null);
  const [range, setRange] = useState<HistoryRange>(initialRange);
  const [page, setPage] = useState(initialPage);
  const [pageInfo, setPageInfo] = useState({ pageCount: 0, totalDateKeys: 0, hasPrevious: false, hasNext: false });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [workDate, setWorkDate] = useState<string | null>(null);
  const [workoutDay, setWorkoutDay] = useState<DailyMetricDto | null>(null);
  const [publicationNotice, setPublicationNotice] = useState<string | null>(null);
  const pageSequenceRef = useRef(0);
  const chartSequenceRef = useRef(0);
  const workPresenceSequenceRef = useRef(0);
  const rangeRef = useRef(range);
  const pageRef = useRef(page);

  useEffect(() => {
    rangeRef.current = range;
    pageRef.current = page;
  }, [range, page]);

  const refreshDays = useCallback(() => {
    workPresenceSequenceRef.current += 1;
    setLoading(true);
    setChartLoading(true);
    setTableError(null);
    setPageLoadFailed(false);
    setChartError(null);
    setChartDays([]);
    setRefreshVersion((current) => current + 1);
  }, []);

  useEffect(() => {
    const readUrlState = () => {
      const params = new URLSearchParams(window.location.search);
      const rangeParam = params.get("range");
      const nextRange: HistoryRange = rangeParam === "all" ? "all"
        : rangeParam === "7" ? 7
          : rangeParam === "90" ? 90
            : 30;
      const rawPage = Number(params.get("page") ?? "1");
      const nextPage = Number.isSafeInteger(rawPage) && rawPage > 0 ? Math.min(rawPage, HISTORY_MAX_PAGE) : 1;
      const rangeChanged = nextRange !== rangeRef.current;
      const pageChanged = nextPage !== pageRef.current;
      if (!rangeChanged && !pageChanged) return;
      workPresenceSequenceRef.current += 1;
      setLoading(true);
      setWorkActivityDates(null);
      setTableError(null);
      setPageLoadFailed(false);
      if (rangeChanged) {
        setChartLoading(true);
        setChartError(null);
        setChartDays([]);
      }
      setRange(nextRange);
      setPage(nextPage);
    };
    window.addEventListener("popstate", readUrlState);
    return () => window.removeEventListener("popstate", readUrlState);
  }, []);

  useEffect(() => {
    const sequence = ++pageSequenceRef.current;
    const controller = new AbortController();
    let correctingOutOfRangePage = false;
    void fetchHistoryPage(range, page, uk, controller.signal).then((loaded) => {
      if (sequence !== pageSequenceRef.current) return;
      if (loaded.response.page !== page) {
        correctingOutOfRangePage = true;
        setLoading(true);
        setPage(loaded.response.page);
        pageRef.current = loaded.response.page;
        updateHistoryUrl(range, loaded.response.page, true);
        return;
      }
      setDays(loaded.days);
      setWorkActivityDates(loaded.workActivityDates);
      setPageInfo({
        pageCount: loaded.response.pageCount,
        totalDateKeys: loaded.response.totalDateKeys,
        hasPrevious: loaded.response.hasPrevious,
        hasNext: loaded.response.hasNext,
      });
      setTableError(null);
      setPageLoadFailed(false);
    }).catch((loadError: unknown) => {
      if (sequence === pageSequenceRef.current) {
        setDays([]);
        setWorkActivityDates(null);
        setPageInfo({ pageCount: 0, totalDateKeys: 0, hasPrevious: false, hasNext: false });
        setPageLoadFailed(true);
        setTableError(loadError instanceof Error ? loadError.message : uk ? "Не вдалося завантажити історію" : "Could not load history");
      }
    }).finally(() => {
      if (sequence === pageSequenceRef.current && !correctingOutOfRangePage) setLoading(false);
    });
    return () => {
      controller.abort();
      pageSequenceRef.current += 1;
    };
  }, [range, page, uk, refreshVersion]);

  useEffect(() => {
    const sequence = ++chartSequenceRef.current;
    const controller = new AbortController();
    void fetchChartDays(range, uk, controller.signal).then((loaded) => {
      if (sequence === chartSequenceRef.current) { setChartDays(loaded); setChartError(null); }
    }).catch((loadError: unknown) => {
      if (sequence === chartSequenceRef.current) {
        setChartDays([]);
        setChartError(loadError instanceof Error ? loadError.message : uk ? "Не вдалося завантажити графіки" : "Could not load charts");
      }
    }).finally(() => {
      if (sequence === chartSequenceRef.current) setChartLoading(false);
    });
    return () => {
      controller.abort();
      chartSequenceRef.current += 1;
    };
  }, [range, uk, refreshVersion]);

  function selectRange(nextRange: HistoryRange) {
    if (nextRange === range) return;
    workPresenceSequenceRef.current += 1;
    updateHistoryUrl(nextRange, 1, false);
    setLoading(true);
    setChartLoading(true);
    setTableError(null);
    setPageLoadFailed(false);
    setChartError(null);
    setWorkActivityDates(null);
    setRange(nextRange);
    setPage(1);
    rangeRef.current = nextRange;
    pageRef.current = 1;
  }

  function selectPage(nextPage: number) {
    if (nextPage < 1 || nextPage > pageInfo.pageCount || nextPage === page) return;
    workPresenceSequenceRef.current += 1;
    updateHistoryUrl(range, nextPage, false);
    setLoading(true);
    setTableError(null);
    setPageLoadFailed(false);
    setWorkActivityDates(null);
    setPage(nextPage);
    pageRef.current = nextPage;
  }

  async function deleteDay(date: string) {
    if (!window.confirm(uk ? `Видалити денні показники за ${date}?` : `Delete daily metrics for ${date}?`)) return;
    const sequence = pageSequenceRef.current;
    setLoading(true);
    setTableError(null);
    try {
      const response = await fetch(`/api/v1/days/${encodeURIComponent(date)}`, { method: "DELETE" });
      if (!response.ok) {
        setTableError(await responseError(response, uk));
        if (sequence === pageSequenceRef.current) setLoading(false);
        return;
      }
      refreshDays();
    } catch {
      setTableError(uk ? "Не вдалося видалити запис. Перевірте з’єднання та спробуйте ще раз." : "Could not delete the record. Check your connection and try again.");
      if (sequence === pageSequenceRef.current) setLoading(false);
    }
  }

  function editDay(day: DailyMetricDto) {
    setEditor({
      mode: "edit",
      values: editForm(day),
      workouts: workoutForm(day),
      legacyWorkoutFields: (day.trainingDayFact?.eventCount ?? (day.workoutSource === "workouts" ? 1 : 0)) === 0
        && day.strengthTrainingMinutes !== null,
    });
  }

  function renderDayActions(day: DailyMetricDto) {
    return (
      <div className={styles.actions}>
        <button type="button" onClick={() => setWorkoutDay(day)}>{uk ? "Деталі" : "Details"}</button>
        <button type="button" onClick={() => setWorkDate(day.date)}>{uk ? "Робота" : "Work"}</button>
        {day.hasHealthRecord !== false && <button type="button" onClick={() => editDay(day)}>{uk ? "Редагувати" : "Edit"}</button>}
        {day.hasHealthRecord !== false && <button className={styles.deleteButton} type="button" onClick={() => void deleteDay(day.date)}>{uk ? "Видалити" : "Delete"}</button>}
      </div>
    );
  }

  function renderPagination() {
    if (pageInfo.pageCount < 2) return null;
    const firstNumber = Math.max(1, Math.min(page - 2, pageInfo.pageCount - 4));
    const pageNumbers = Array.from({ length: Math.min(5, pageInfo.pageCount) }, (_, index) => firstNumber + index);
    return (
      <nav className={styles.pagination} aria-label={uk ? "Сторінки історії" : "History pages"}>
        <button type="button" onClick={() => selectPage(1)} disabled={!pageInfo.hasPrevious} aria-label={uk ? "Перша сторінка" : "First page"}>«</button>
        <button type="button" onClick={() => selectPage(page - 1)} disabled={!pageInfo.hasPrevious} aria-label={uk ? "Попередня сторінка" : "Previous page"}>‹</button>
        {pageNumbers.map((number) => (
          <button key={number} type="button" onClick={() => selectPage(number)} aria-current={page === number ? "page" : undefined}>
            {number}
          </button>
        ))}
        <button type="button" onClick={() => selectPage(page + 1)} disabled={!pageInfo.hasNext} aria-label={uk ? "Наступна сторінка" : "Next page"}>›</button>
        <button type="button" onClick={() => selectPage(pageInfo.pageCount)} disabled={!pageInfo.hasNext} aria-label={uk ? "Остання сторінка" : "Last page"}>»</button>
      </nav>
    );
  }

  return (
    <main className={styles.page}>
      <a className={styles.skipLink} href="#history-range">{uk ? "Перейти до історії" : "Skip to history data"}</a>
      <div className={styles.navRow}>
        <strong>BodyCast</strong>
        <AppNav active="history" />
      </div>
      <TrainingFinishPublicationNotice />
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{uk ? "BodyCast · Денні показники" : "BodyCast · Daily metrics"}<DemoDataBadge active={demoMode} /></p>
          <h1>{uk ? "Історія здоров’я" : "Health history"}</h1>
          <p className={styles.intro}>{uk ? "Переглядайте записи Apple Health і обережно вносьте ручні виправлення." : "Review Apple Health records and make careful manual corrections."}</p>
        </div>
        <button className={styles.primaryButton} type="button" onClick={() => {
          const values = emptyForm();
          setEditor({ mode: "create", values, workouts: [], legacyWorkoutFields: false });
        }}>
          {uk ? "Додати день" : "Add day"}
        </button>
      </header>

      {chartError && <div className={styles.errorBanner} role="alert">{chartError}</div>}
      {tableError && <div className={styles.errorBanner} role="alert">{tableError}</div>}
      {publicationNotice && <div className={styles.provenanceHint} role="status">{publicationNotice}</div>}

      <section className={styles.rangeBar} id="history-range" tabIndex={-1} aria-label={uk ? "Діапазон дат історії" : "History date range"}>
        <div>
          <strong>{uk ? "Діапазон дат" : "Date range"}</strong>
        </div>
        <div className={styles.rangeSwitch}>
          {rangeOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={range === option.value}
              onClick={() => selectRange(option.value)}
            >
              {uk ? (option.value === "all" ? "Усі" : `${option.value} днів`) : option.label}
            </button>
          ))}
        </div>
      </section>

      <HistoryCharts days={chartLoading ? [] : chartDays} range={range} loading={chartLoading} />

      <section className={styles.dailySignals} aria-label={uk ? "Пульс і сон за день" : "Daily heart rate and sleep"}>
        <section className={styles.heartRateDaySection} aria-label={uk ? "Пульс за обраний день" : "Heart rate for selected day"}>
          <HeartRateDayChart />
        </section>

        <section className={styles.heartRateDaySection} aria-label={uk ? "Сон за обрану ніч" : "Sleep for selected night"}>
          <SleepNightChart />
        </section>
      </section>

      <section className={styles.panel} aria-busy={loading}>
        <div className={styles.panelHeader}>
          <div>
            <h2>{range === "all" ? (uk ? "Усі записи" : "All records") : (uk ? `Останні ${range} днів` : `Last ${range} days`)}</h2>
            <p>{loading ? (uk ? "Оновлення…" : "Refreshing…") : historyRecordCount(pageInfo.totalDateKeys, uk)}</p>
          </div>
          <button className={styles.secondaryButton} type="button" onClick={refreshDays} disabled={loading}>
            {uk ? "Оновити" : "Refresh"}
          </button>
        </div>

        {pageLoadFailed ? (
          <div className={styles.emptyState}>{uk ? "Не вдалося завантажити цю сторінку історії." : "Could not load this history page."}</div>
        ) : !loading && pageInfo.totalDateKeys === 0 ? (
          <div className={styles.emptyState}>
            <strong>{uk ? "Денних показників ще немає" : "No daily metrics yet"}</strong>
            <span>{uk ? "Додайте день вручну або дочекайтеся наступної синхронізації iPhone." : "Add a day manually or wait for the next iPhone sync."}</span>
          </div>
        ) : (
          <>
          {renderPagination()}
          <div className={styles.desktopTable} data-testid="desktop-history-table">
          <div className={styles.tableWrap}>
            <table>
              <thead>
                <tr>
                  <th>{uk ? "дата" : "date"}</th>
                  {tableFields.map(({ key }) => {
                    const parts = headerParts(key, uk);
                    return (
                      <th key={key} className={compactTableKeys.has(key) ? styles.compactCol : undefined}>
                        <span className={styles.thStack}>
                          <span className={styles.thMain}>{parts.main}</span>
                          {parts.unit ? <span className={styles.thUnit}>{parts.unit}</span> : null}
                        </span>
                      </th>
                    );
                  })}
                  <th className={styles.compactCol}>
                    <span className={styles.thStack}>
                      <span className={styles.thMain}>{uk ? "Тривалість сну" : "Sleep duration"}</span>
                      <span className={styles.thUnit}>{uk ? "год:хв" : "h:mm"}</span>
                    </span>
                  </th>
                  <th className={styles.compactCol}>
                    <span className={styles.thStack}>
                      <span className={styles.thMain}>{uk ? "Пульс у спокої" : "Resting HR"}</span>
                      <span className={styles.thUnit}>bpm</span>
                    </span>
                  </th>
                  <th>{uk ? "дії" : "actions"}</th>
                </tr>
              </thead>
              <tbody>
                {days.map((day) => (
                  <tr key={day.date}>
                    <td data-label="date"><strong>{day.date}</strong></td>
                    {tableFields.map(({ key }) => {
                      const value = tableMetricValue(day, key);
                      const label = localizedMetricLabel(key, uk);
                      const display = formatMetric(value, intlLocale);
                      const isWorkout = key === "strengthTrainingMinutes";
                      const clickable = isWorkout && dayHasWorkoutDetail(day);
                      return (
                        <td
                          key={key}
                          data-label={label}
                          className={compactTableKeys.has(key) ? styles.compactCol : undefined}
                        >
                          {clickable ? (
                            <button
                              type="button"
                              className={styles.workoutLink}
                              onClick={() => setWorkoutDay(day)}
                            >
                              {display}
                            </button>
                          ) : display}
                          {isWorkout && day.workoutSource === "workouts"
                            && day.workouts.some((workout) => workout.activeEnergyKcal === null) && (
                            <small className={styles.provenanceHint} data-tone="unavailable">
                              {uk ? "енергія недоступна ≠ 0" : "energy unavailable ≠ 0"}
                            </small>
                          )}
                        </td>
                      );
                    })}
                    <td data-label={uk ? "Тривалість сну" : "Sleep duration"} className={styles.compactCol}>
                      {formatDurationClock(day.sleepMinutes ?? null)}
                    </td>
                    <td data-label={uk ? "Пульс у спокої" : "Resting HR"} className={styles.compactCol}>
                      {day.restingHeartRateBpm == null
                        ? "—"
                        : formatMetric(day.restingHeartRateBpm, intlLocale)}
                    </td>
                    <td data-label="actions">
                      {renderDayActions(day)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
          <section className={styles.mobileDayCards} data-testid="mobile-history-cards" aria-label={uk ? "Денні записи" : "Daily entries"}>
            {days.map((day) => (
              <HistoryDayCard
                key={day.date}
                day={day}
                intlLocale={intlLocale}
                uk={uk}
                workActivityPresent={workActivityDates === null ? null : workActivityDates.has(day.date)}
                onDetails={() => setWorkoutDay(day)}
                onWork={() => setWorkDate(day.date)}
                onEdit={() => editDay(day)}
                onDelete={() => void deleteDay(day.date)}
              />
            ))}
          </section>
          {renderPagination()}
          </>
        )}
      </section>

      {editor && (
        <DayDialog
          editor={editor}
          onClose={() => setEditor(null)}
          onSaved={async (savedDay) => {
            setEditor(null);
            setTableError(null);
            setPageLoadFailed(false);
            setDays((current) => current.map((day) => day.date === savedDay.date ? savedDay : day));
            setPublicationNotice(savedDay.modelPublicationStatus === "stale"
              ? (uk ? "Запис збережено. Публікація похідних модельних даних очікує оновлення." : "Saved. Derived model publication is waiting to refresh.")
              : null);
            refreshDays();
          }}
        />
      )}
      {workDate && <WorkActivityDialog date={workDate} onChanged={refreshDays} onClose={() => {
        setWorkDate(null);
        setWorkActivityDates(null);
        const sequence = ++workPresenceSequenceRef.current;
        const dates = days.map(({ date }) => date);
        void fetchWorkActivityDates(dates).then((loaded) => {
          if (sequence === workPresenceSequenceRef.current) setWorkActivityDates(loaded);
        });
      }} />}
      {workoutDay && <WorkoutDetailsDialog day={workoutDay} onClose={() => setWorkoutDay(null)} />}
    </main>
  );
}

function DayDialog({ editor, onClose, onSaved }: {
  editor: NonNullable<EditorState>;
  onClose: () => void;
  onSaved: (savedDay: DailyMetricDto) => Promise<void>;
}) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState(editor.values);
  const [workouts, setWorkouts] = useState(editor.workouts);
  const [workoutsDirty, setWorkoutsDirty] = useState(false);
  const [legacyWorkoutFields, setLegacyWorkoutFields] = useState(editor.legacyWorkoutFields);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function setValue(key: keyof FormValues, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function setWorkout(index: number, key: keyof WorkoutForm, value: string) {
    setWorkoutsDirty(true);
    setWorkouts((current) => current.map((workout, workoutIndex) => (
      workoutIndex === index ? { ...workout, [key]: value } : workout
    )));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setFormError(null);

    const metrics = Object.fromEntries([
      ...formMetricFields.map(({ key }) => [key, values[key].trim() || null]),
      ...(legacyWorkoutFields ? [
        ["strengthTrainingMinutes", values.strengthTrainingMinutes.trim() || null],
        ["activeEnergyKcal", values.activeEnergyKcal.trim() || null],
      ] : []),
    ]);
    let workoutPayload: Record<string, unknown>;
    try {
      workoutPayload = legacyWorkoutFields || !workoutsDirty ? {} : {
        workouts: workouts.map((workout) => ({
          ...(workout.id === undefined ? {} : { id: workout.id }),
          type: workout.type.trim(),
          startAt: localDateTimeInputToIso(workout.startAt),
          durationMinutes: workout.durationMinutes.trim(),
          activeEnergyKcal: workout.activeEnergyKcal.trim() || null,
        })),
      };
    } catch {
      setFormError(uk
        ? "Цей місцевий час не існує або повторюється під час переходу на літній/зимовий час."
        : "This local time is nonexistent or ambiguous during a daylight-saving transition.");
      setSaving(false);
      return;
    }
    const isCreate = editor.mode === "create";
    const response = await fetch(
      isCreate ? "/api/v1/days" : `/api/v1/days/${encodeURIComponent(values.date)}`,
      {
        method: isCreate ? "POST" : "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(isCreate ? { date: values.date, ...metrics, ...workoutPayload } : { ...metrics, ...workoutPayload }),
      },
    );

    if (!response.ok) {
      setFormError(await responseError(response, uk));
      setSaving(false);
      return;
    }

    const body = await response.json() as { day?: DailyMetricDto };
    if (!body.day) {
      setFormError(uk ? "Запис збережено, але сервер не повернув його для оновлення історії." : "Saved, but the server did not return the day to refresh History.");
      setSaving(false);
      return;
    }
    await onSaved(body.day);
  }

  return (
    <dialog ref={dialogRef} className={styles.dialog} onCancel={onClose} onClose={onClose}>
      <form onSubmit={(event) => void submit(event)}>
        <div className={styles.dialogHeader}>
          <div>
            <p className={styles.eyebrow}>{editor.mode === "create" ? (uk ? "Новий запис" : "New record") : (uk ? "Ручне виправлення" : "Manual correction")}</p>
            <h2>{editor.mode === "create" ? (uk ? "Додати день" : "Add a day") : (uk ? `Редагувати ${values.date}` : `Edit ${values.date}`)}</h2>
          </div>
          <button className={styles.closeButton} type="button" aria-label={uk ? "Закрити" : "Close"} onClick={onClose}>×</button>
        </div>

        {formError && <div className={styles.formError} role="alert">{formError}</div>}

        <div className={styles.formGrid}>
          <label className={styles.field}>
            <span>{uk ? "Дата" : "Date"}</span>
            <input type="date" value={values.date} disabled={editor.mode === "edit"} required onChange={(event) => setValue("date", event.target.value)} />
          </label>
          {formMetricFields.map(({ key, placeholder }) => (
            <label className={styles.field} key={key}>
              <span>{localizedMetricLabel(key, uk)}</span>
              <input
                type="text"
                inputMode={key === "steps" ? "numeric" : "decimal"}
                value={values[key]}
                placeholder={placeholder ?? (uk ? "Необов’язково" : "Optional")}
                onChange={(event) => setValue(key, event.target.value)}
              />
            </label>
          ))}
        </div>

        {legacyWorkoutFields ? (
          <section className={styles.legacyWorkoutSection}>
            <div>
              <strong>{uk ? "Легасі-запис тренування" : "Legacy workout record"}</strong>
              <p>{uk ? "Цей старий запис містить лише денну суму. Можна виправити її або перетворити на окреме тренування." : "This older record only has a daily total. You can correct it or convert it into one workout."}</p>
            </div>
            <div className={styles.formGrid}>
              {(["strengthTrainingMinutes", "activeEnergyKcal"] as const).map((key) => (
                <label className={styles.field} key={key}>
                  <span>{localizedMetricLabel(key, uk)}</span>
                  <input type="text" inputMode="decimal" value={values[key]} placeholder={uk ? "Необов’язково" : "Optional"} onChange={(event) => setValue(key, event.target.value)} />
                </label>
              ))}
            </div>
            <button className={styles.secondaryButton} type="button" onClick={() => {
              setWorkouts([{
                type: uk ? "Силове тренування" : "Strength training",
                startAt: `${values.date}T12:00`,
                durationMinutes: values.strengthTrainingMinutes,
                activeEnergyKcal: values.activeEnergyKcal,
              }]);
              setWorkoutsDirty(true);
              setLegacyWorkoutFields(false);
            }}>{uk ? "Перетворити на окреме тренування" : "Convert to an individual workout"}</button>
          </section>
        ) : (
          <section className={styles.workoutEditor}>
            <div className={styles.workoutEditorHeader}>
              <div>
                <strong>{uk ? "Тренування" : "Workouts"}</strong>
                <p>{uk ? "Кожне тренування має свою тривалість і активну енергію." : "Each workout has its own duration and active energy."}</p>
              </div>
              <button className={styles.secondaryButton} type="button" onClick={() => { setWorkouts((current) => [...current, newWorkout(values.date)]); setWorkoutsDirty(true); }}>{uk ? "Додати тренування" : "Add workout"}</button>
            </div>
            {workouts.length === 0 ? <p className={styles.workoutEmpty}>{uk ? "Тренувань за цей день немає." : "There are no workouts for this day."}</p> : (
              <div className={styles.workoutRows}>
                {workouts.map((workout, index) => (
                  <div className={styles.workoutRow} key={`${index}-${workout.startAt}`}>
                    <label className={styles.field}><span>{uk ? "Тип" : "Type"}</span><input type="text" required value={workout.type} placeholder={uk ? "Напр. силове" : "E.g. strength training"} onChange={(event) => setWorkout(index, "type", event.target.value)} /></label>
                    <label className={styles.field}><span>{uk ? "Початок" : "Start"}</span><input type="datetime-local" required value={workout.startAt} onChange={(event) => setWorkout(index, "startAt", event.target.value)} /></label>
                    <label className={styles.field}><span>{uk ? "Тривалість (хв)" : "Duration (min)"}</span><input type="text" required inputMode="decimal" value={workout.durationMinutes} onChange={(event) => setWorkout(index, "durationMinutes", event.target.value)} /></label>
                    <label className={styles.field}><span>{uk ? "Активна енергія (ккал)" : "Active energy (kcal)"}</span><input type="text" inputMode="decimal" value={workout.activeEnergyKcal} placeholder={uk ? "Необов’язково" : "Optional"} onChange={(event) => setWorkout(index, "activeEnergyKcal", event.target.value)} /></label>
                    <button className={styles.deleteWorkoutButton} type="button" onClick={() => { setWorkouts((current) => current.filter((_, workoutIndex) => workoutIndex !== index)); setWorkoutsDirty(true); }}>{uk ? "Прибрати" : "Remove"}</button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <p className={styles.formHint}>{uk ? "Порожнє поле або 0 означає, що запису немає. У таблиці показується —." : "An empty field or 0 means no record. The table displays —."}</p>
        <div className={styles.dialogActions}>
          <button className={styles.secondaryButton} type="button" onClick={onClose} disabled={saving}>{uk ? "Скасувати" : "Cancel"}</button>
          <button className={styles.primaryButton} type="submit" disabled={saving}>{saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти день" : "Save day")}</button>
        </div>
      </form>
    </dialog>
  );
}
