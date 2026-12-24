"use client";

import { memo, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  BeatingHeartIcon,
  BodyScaleIcon,
  MovementBarbellIcon,
  NutritionDonutIcon,
  SleepMoonIcon,
  StepsFootprintsIcon,
  WorkBriefcaseIcon,
} from "@/components/dashboard/dashboard-icons";
import { isCalendarDate } from "@/modules/days/day.schema";
import {
  buildWeightBodyFatChartRows,
  type InBodyTrendAnchor,
  type ModelBodyFatDay,
} from "@/modules/body-composition/inbody-calibrated-trend";
import type { HistoryChartDay } from "@/modules/days/history-chart-data";
import type { DailyMetricDto } from "@/modules/days/day.types";
import {
  rangeStartDate,
  type HistoryRange,
} from "@/modules/days/history-chart-data";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { formatMetric, unitLabel } from "@/modules/days/metric-format";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";
import { HistoryWorkBarChart } from "./history-work-chart";
import styles from "./history.module.css";

function round2(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.round(Number(`${value}e+2`)) / 100;
}

function minutesToHours(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return round2(value / 60);
}

type Series = {
  key: string;
  /** Group key for interactive legend toggling (e.g. multiple modelBodyFat segments share one toggle). */
  toggleGroup?: string;
  label: string;
  unit: string;
  color: string;
  yAxisId?: string;
  strokeWidth?: number;
  strokeDasharray?: string;
  dot?: boolean;
  /** Gaps break the line; used for calibration segments that must not join. */
  connectNulls?: boolean;
  /** Draw only the point markers (InBody reports), never a connecting line. */
  lineless?: boolean;
  /** Set false to keep a series out of the legend. */
  legend?: boolean;
};

const tooltipStyle = {
  backgroundColor: "var(--surface-2)",
  border: "1px solid var(--line)",
  borderRadius: "10px",
  color: "var(--ink)",
  fontSize: "13px",
};

function shortDate(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", { day: "2-digit", month: "short", timeZone: "UTC" })
    .format(new Date(`${value}T00:00:00Z`));
}

function longDate(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", { dateStyle: "medium", timeZone: "UTC" })
    .format(new Date(`${value}T00:00:00Z`));
}

/** Mean of the finite values; null when the period has none, so no average is invented. */
export function meanOfPresent(values: ReadonlyArray<number | null | undefined>): number | null {
  const present = values.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  if (present.length === 0) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

function axisNumber(value: unknown, uk: boolean): string {
  return typeof value === "number" ? formatOneDecimal(value, uk) : String(value);
}

function formatOneDecimal(value: number, uk: boolean): string {
  return new Intl.NumberFormat(uk ? "uk-UA" : "en-US", { maximumFractionDigits: 1 }).format(value);
}

/** One line under a chart: today against the period mean. Null when the period has no values. */
export function todayAgainstAverageNote(input: { todayValue: number | null; average: number | null; unit: string; uk: boolean }): string | null {
  const { todayValue, average, unit, uk } = input;
  if (average === null) return null;
  const avg = formatOneDecimal(average, uk);
  if (todayValue === null) {
    return uk ? `Сьогодні даних ще немає · середнє за період ${avg} ${unit}` : `No value today yet · period average ${avg} ${unit}`;
  }
  const today = formatOneDecimal(todayValue, uk);
  const diff = todayValue - average;
  if (Math.abs(diff) < 0.05) {
    return uk ? `Сьогодні ${today} ${unit} · як зазвичай (середнє ${avg} ${unit})` : `Today ${today} ${unit} · typical (average ${avg} ${unit})`;
  }
  const delta = formatOneDecimal(Math.abs(diff), uk);
  const side = diff > 0 ? (uk ? "більше" : "above") : (uk ? "менше" : "below");
  return uk
    ? `Сьогодні ${today} ${unit} · на ${delta} ${unit} ${side} за середнє ${avg} ${unit}`
    : `Today ${today} ${unit} · ${delta} ${unit} ${side} the period average of ${avg} ${unit}`;
}

const HIDDEN_SERIES_STORAGE_KEY = "bodycast:history-hidden-series:v1";
const hiddenSeriesListeners = new Set<() => void>();

function subscribeHiddenSeries(listener: () => void): () => void {
  hiddenSeriesListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === HIDDEN_SERIES_STORAGE_KEY) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    hiddenSeriesListeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

function readPersistedHiddenSnapshot(chartId: string): string {
  if (typeof window === "undefined") return "";
  try {
    const raw = window.localStorage.getItem(HIDDEN_SERIES_STORAGE_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const list = (parsed as Record<string, unknown>)[chartId];
    if (!Array.isArray(list)) return "";
    const clean = list.filter((item): item is string => typeof item === "string");
    return clean.length > 0 ? JSON.stringify(clean) : "";
  } catch {
    return "";
  }
}

function writePersistedHiddenGroups(chartId: string, groups: ReadonlySet<string>) {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(HIDDEN_SERIES_STORAGE_KEY);
    const current = raw ? (JSON.parse(raw) as unknown) : null;
    const map: Record<string, string[]> = current && typeof current === "object" && !Array.isArray(current)
      ? { ...(current as Record<string, string[]>) }
      : {};
    if (groups.size === 0) {
      delete map[chartId];
    } else {
      map[chartId] = [...groups];
    }
    window.localStorage.setItem(HIDDEN_SERIES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
  for (const listener of hiddenSeriesListeners) listener();
}

const HistoryLineChart = memo(function HistoryLineChart({
  chartId,
  title,
  description,
  icon,
  headerAction,
  days,
  series,
  tone,
  dualAxis = false,
  loading = false,
  locale,
  footer = null,
  onPointClick,
}: {
  chartId: string;
  title: string;
  description: string;
  icon?: ReactNode;
  headerAction?: ReactNode;
  days: Array<Record<string, unknown>>;
  series: Series[];
  tone: "body" | "heart" | "nutrition" | "sleep" | "steps" | "movement" | "work";
  dualAxis?: boolean;
  loading?: boolean;
  locale: Locale;
  footer?: string | null;
  onPointClick?: (date: string) => void;
}) {
  const uk = locale === "uk";
  const hiddenSnapshot = useSyncExternalStore(
    subscribeHiddenSeries,
    () => readPersistedHiddenSnapshot(chartId),
    () => "",
  );
  const hiddenGroups = useMemo<ReadonlySet<string>>(() => {
    if (!hiddenSnapshot) return new Set();
    try {
      const parsed = JSON.parse(hiddenSnapshot) as unknown;
      return Array.isArray(parsed)
        ? new Set(parsed.filter((item): item is string => typeof item === "string"))
        : new Set();
    } catch {
      return new Set();
    }
  }, [hiddenSnapshot]);

  const legendItems = useMemo(() => {
    const seen = new Set<string>();
    const items: Array<{ group: string; label: string; color: string; unit: string; dashed: boolean }> = [];
    for (const item of series) {
      if (item.legend === false) continue;
      const group = item.toggleGroup ?? item.key;
      if (seen.has(group)) continue;
      seen.add(group);
      items.push({
        group,
        label: item.label,
        color: item.color,
        unit: item.unit,
        dashed: Boolean(item.strokeDasharray),
      });
    }
    return items;
  }, [series]);

  const effectiveHiddenGroups = useMemo(() => {
    if (hiddenGroups.size === 0 || legendItems.length <= 1) return new Set<string>();
    const validHidden = new Set(
      legendItems.filter((item) => hiddenGroups.has(item.group)).map((item) => item.group),
    );
    // Safety guard: never allow persisted preferences to hide every line in a chart.
    if (validHidden.size >= legendItems.length) {
      validHidden.delete(legendItems[0]!.group);
    }
    return validHidden;
  }, [hiddenGroups, legendItems]);

  const toggleSeriesGroup = (group: string) => {
    const next = new Set(effectiveHiddenGroups);
    if (next.has(group)) {
      next.delete(group);
      writePersistedHiddenGroups(chartId, next);
      return;
    }
    // Keep at least one visible series so the chart never becomes blank by accident.
    const visibleCount = legendItems.filter((item) => !next.has(item.group)).length;
    if (visibleCount <= 1) return;
    next.add(group);
    writePersistedHiddenGroups(chartId, next);
  };

  const visibleSeries = useMemo(
    () => series.filter((item) => !effectiveHiddenGroups.has(item.toggleGroup ?? item.key)),
    [effectiveHiddenGroups, series],
  );

  const leftAxisSeries = visibleSeries.find(({ yAxisId }) => yAxisId === "left")
    ?? visibleSeries.find(({ yAxisId }) => yAxisId === undefined)
    ?? series.find(({ yAxisId }) => yAxisId === "left")
    ?? series[0];
  const rightAxisSeries = visibleSeries.find(({ yAxisId }) => yAxisId === "right")
    ?? series.find(({ yAxisId }) => yAxisId === "right");
  const hasAnyData = series.some(({ key }) => days.some((day) => typeof day[key] === "number"));

  if (loading && !hasAnyData) {
    return (
      <article id={`history-chart-${chartId}`} className={styles.chartCard} data-tone={tone}>
        <ChartHeading title={title} description={description} icon={icon} action={headerAction} />
        {dualAxis && <div className={styles.axisUnitsPlaceholder} aria-hidden="true" />}
        <div className={`${styles.chartCanvasPlaceholder} ${styles.shimmerBlock}`} aria-hidden="true" />
      </article>
    );
  }
  if (!hasAnyData) {
    return (
      <article id={`history-chart-${chartId}`} className={styles.chartCard} data-tone={tone}>
        <ChartHeading title={title} description={description} icon={icon} action={headerAction} />
        <div className={styles.chartEmpty}>{uk ? "За цей період даних немає" : "No data for this period"}</div>
      </article>
    );
  }

  return (
    <article
      id={`history-chart-${chartId}`}
      className={styles.chartCard}
      data-tone={tone}
      data-clickable={onPointClick ? "true" : undefined}
      data-updating={loading ? "true" : undefined}
    >
      <ChartHeading title={title} description={description} icon={icon} action={headerAction} />
      {dualAxis && leftAxisSeries && rightAxisSeries && (
        <div className={styles.axisUnits} aria-label={uk ? "Одиниці лівої та правої осей" : "Left and right axis units"}>
          <span title={uk ? `Ліва вісь Y: ${leftAxisSeries.label} (${leftAxisSeries.unit})` : `Left Y axis: ${leftAxisSeries.label} (${leftAxisSeries.unit})`}>
            <i aria-hidden="true" style={{ backgroundColor: leftAxisSeries.color }} />{uk ? "Ліва вісь" : "Left axis"} · {leftAxisSeries.unit}
          </span>
          <span title={uk ? `Права вісь Y: ${rightAxisSeries.label} (${rightAxisSeries.unit})` : `Right Y axis: ${rightAxisSeries.label} (${rightAxisSeries.unit})`}>
            <i aria-hidden="true" style={{ backgroundColor: rightAxisSeries.color }} />{uk ? "Права вісь" : "Right axis"} · {rightAxisSeries.unit}
          </span>
        </div>
      )}
      {legendItems.length > 1 && (
        <div className={styles.seriesToggles} role="group" aria-label={uk ? `Лінії графіка «${title}»` : `${title} series toggles`}>
          {legendItems.map((item) => {
            const active = !effectiveHiddenGroups.has(item.group);
            return (
              <button
                key={item.group}
                type="button"
                className={styles.seriesChip}
                aria-pressed={active}
                data-active={active ? "true" : "false"}
                title={active
                  ? (uk ? `Приховати лінію «${item.label}» (${item.unit}) — зберігається в браузері` : `Hide "${item.label}" (${item.unit}) — saved in browser`)
                  : (uk ? `Показати лінію «${item.label}» (${item.unit})` : `Show "${item.label}" (${item.unit})`)}
                onClick={() => toggleSeriesGroup(item.group)}
              >
                <i
                  aria-hidden="true"
                  className={item.dashed ? styles.seriesSwatchDashed : styles.seriesSwatch}
                  style={{ ["--swatch-color" as string]: item.color }}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}
      <div className={styles.chartCanvas}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart
            data={days}
            margin={{ top: 10, right: dualAxis ? 6 : 4, left: 4, bottom: 4 }}
            accessibilityLayer
            onClick={onPointClick ? (state) => {
              const label = typeof state?.activeLabel === "string" ? state.activeLabel : null;
              if (label && isCalendarDate(label)) onPointClick(label);
            } : undefined}
          >
            <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
            <XAxis
              dataKey="date"
              tickFormatter={(value) => shortDate(value, locale)}
              tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: "var(--line)" }}
              minTickGap={24}
            />
            <YAxis
              yAxisId={dualAxis ? "left" : undefined}
              tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              width={64}
              domain={["auto", "auto"]}
              tickFormatter={(value) => axisNumber(value, uk)}
              unit={!dualAxis && leftAxisSeries?.unit && leftAxisSeries.unit.length <= 5 ? ` ${leftAxisSeries.unit}` : undefined}
            />
            {dualAxis && (
              <YAxis
                yAxisId="right"
                orientation="right"
                tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
                tickLine={false}
                axisLine={false}
                width={64}
                domain={["auto", "auto"]}
                tickFormatter={(value) => axisNumber(value, uk)}
                unit={undefined}
              />
            )}
            <Tooltip
              contentStyle={tooltipStyle}
              labelFormatter={(label) => longDate(String(label), locale)}
              formatter={(value, name) => {
                const item = series.find(({ label }) => label === name);
                const intlLocale = uk ? "uk-UA" : "en-US";
                const formatted = typeof value === "number"
                  ? formatMetric(value, intlLocale)
                  : String(value);
                return [`${formatted} ${item?.unit ?? ""}`.trim(), String(name)];
              }}
            />
            {visibleSeries.map(({
              key, label, color, yAxisId, strokeWidth = 2.4, strokeDasharray, dot = true,
              connectNulls = true, lineless = false, legend = true,
            }) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                name={label}
                yAxisId={dualAxis ? yAxisId ?? "left" : undefined}
                stroke={lineless ? "none" : color}
                strokeWidth={strokeWidth}
                strokeDasharray={strokeDasharray}
                connectNulls={connectNulls}
                dot={dot ? { r: lineless ? 4 : 2.5, fill: color, strokeWidth: 0 } : false}
                activeDot={{ r: 4 }}
                legendType={legend ? undefined : "none"}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {footer && (
        <p
          className={styles.chartFooter}
          title={uk ? "Порівняння сьогоднішнього значення із середнім за вибраний діапазон" : "Today's reading compared against the selected period average"}
        >
          {footer}
        </p>
      )}
    </article>
  );
});

function ChartHeading({ title, description, icon, action }: {
  title: string;
  description: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={styles.chartHeadingBar}>
      <div className={styles.chartHeadingRow}>
        {icon}
        <div className={styles.chartHeading}>
          <h3>{title}</h3>
          <p>{description}</p>
        </div>
      </div>
      {action && <div className={styles.chartHeadingAction}>{action}</div>}
    </div>
  );
}

const ALL_ON = HEALTH_SYNC_PREFERENCE_DEFAULTS;

export type HistoryChartsPreferences = Pick<HealthSyncPreferences, "restingHeartRate" | "sleepDuration">
  & Partial<Pick<HealthSyncPreferences, "weightTracking" | "bodyFatTracking" | "nutritionTracking" | "stepsTracking" | "walkingDistance" | "walkingSpeedSync" | "trainingTracking" | "workTracking" | "heartRate">>;

export const HistoryCharts = memo(function HistoryCharts({
  days,
  range = 30,
  loading = false,
  preferences = ALL_ON,
  onOpenWork,
}: {
  days: Array<HistoryChartDay | DailyMetricDto>;
  range?: HistoryRange;
  loading?: boolean;
  preferences?: HistoryChartsPreferences;
  onOpenWork?: (date?: string) => void;
}) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const today = todayInCalendarTimeZone();
  const [inbodyAnchors, setInbodyAnchors] = useState<InBodyTrendAnchor[]>([]);

  const showWeight = preferences.weightTracking !== false;
  const showBodyFat = showWeight && preferences.bodyFatTracking !== false;
  const showNutrition = preferences.nutritionTracking !== false;
  const showSteps = preferences.stepsTracking !== false;
  const showWalkingDistance = showSteps && preferences.walkingDistance !== false;
  const showWalkingSpeed = showSteps && preferences.walkingSpeedSync !== false;
  const showTraining = preferences.trainingTracking !== false;
  const showMovement = showWalkingDistance || showTraining;
  const showSleep = preferences.sleepDuration !== false;
  const showRestingHeartRate = preferences.heartRate !== false && preferences.restingHeartRate !== false;
  const showWorkPref = preferences.workTracking !== false;

  useEffect(() => {
    if (!showBodyFat) return;
    const controller = new AbortController();
    fetch("/api/v1/profile/body-composition-reference-measurements", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return [];
        const body = await response.json() as { measurements?: Array<{ measuredOn: string; bodyFatPercent: number }> };
        return body.measurements ?? [];
      })
      .then((measurements) => {
        if (!controller.signal.aborted) {
          setInbodyAnchors(measurements.map(({ measuredOn, bodyFatPercent }) => ({ measuredOn, bodyFatPercent })));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setInbodyAnchors([]);
      });
    return () => controller.abort();
  }, [showBodyFat]);

  const [modelDays, setModelDays] = useState<ModelBodyFatDay[]>([]);
  useEffect(() => {
    if (!showBodyFat || inbodyAnchors.length === 0) return;
    const controller = new AbortController();
    const modelToday = todayInCalendarTimeZone();
    const earliestAnchor = inbodyAnchors.reduce(
      (earliest, anchor) => (anchor.measuredOn < earliest ? anchor.measuredOn : earliest),
      inbodyAnchors[0]!.measuredOn,
    );
    const modelFrom = addCalendarDays(earliestAnchor, -3);
    void (async () => {
      const collected: ModelBodyFatDay[] = [];
      const pageSize = 366;
      for (let offset = 0; offset < 3660; offset += pageSize) {
        const query = new URLSearchParams({
          from: modelFrom,
          to: modelToday,
          limit: String(pageSize),
          offset: String(offset),
          includePending: "true",
        });
        const response = await fetch(`/api/v1/model/history?${query}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) break;
        const body = await response.json() as {
          days?: Array<{ date: string; fatMassKg: number | null; endWeightKg: number | null }>;
        };
        const batch = body.days ?? [];
        for (const day of batch) {
          collected.push({
            date: day.date,
            modelBodyFatPercent: day.fatMassKg !== null && day.endWeightKg !== null && day.endWeightKg > 0
              ? (day.fatMassKg / day.endWeightKg) * 100
              : null,
          });
        }
        if (batch.length < pageSize) break;
      }
      if (!controller.signal.aborted) setModelDays(collected);
    })().catch(() => {
      if (!controller.signal.aborted) setModelDays([]);
    });
    return () => controller.abort();
  }, [inbodyAnchors, showBodyFat]);

  const chronologicalDays = useMemo(() => (
    days
      .map((day): HistoryChartDay => ({
        date: day.date,
        weightKg: day.weightKg,
        bodyFatPercent: day.bodyFatPercent,
        caloriesKcal: day.caloriesKcal,
        proteinG: day.proteinG,
        fatG: day.fatG,
        carbsG: day.carbsG,
        steps: day.steps,
        averageWalkingSpeedKmh: day.averageWalkingSpeedKmh ?? null,
        walkingDistanceKm: day.walkingDistanceKm,
        workMinutes: "workMinutes" in day ? (day.workMinutes ?? null) : null,
        sleepMinutes: day.sleepMinutes ?? null,
        restingHeartRateLatest: "restingHeartRateLatest" in day ? day.restingHeartRateLatest : day.restingHeartRate?.latestBpm ?? null,
        totalWorkoutMinutes: day.totalWorkoutMinutes,
        workoutEventCount: "workoutEventCount" in day ? day.workoutEventCount : day.trainingDayFact?.eventCount ?? (day.workoutSource === "workouts" ? day.workouts.length : 0),
      }))
      .sort((left, right) => left.date.localeCompare(right.date))
  ), [days]);

  const sleepAverageHours = useMemo(() => meanOfPresent(chronologicalDays.map((day) => minutesToHours(day.sleepMinutes))), [chronologicalDays]);
  const restingAverageBpm = useMemo(() => meanOfPresent(chronologicalDays.map((day) => day.restingHeartRateLatest)), [chronologicalDays]);
  const todayRow = useMemo(() => chronologicalDays.find((day) => day.date === today), [chronologicalDays, today]);
  const firstObservedDate = chronologicalDays[0]?.date ?? today;
  const from = range === "all" ? firstObservedDate : rangeStartDate(range, today);

  const movementTraining = useMemo(() => {
    const byDate = new Map(chronologicalDays.map((day) => [day.date, day]));
    const rows = [];
    for (let date = from; date <= today; date = addCalendarDays(date, 1)) {
      const day = byDate.get(date);
      const eventCount = day?.workoutEventCount ?? 0;
      rows.push({
        date,
        walkingDistanceKm: day?.walkingDistanceKm ?? null,
        totalWorkoutMinutes: day?.totalWorkoutMinutes ?? (eventCount === 0 ? 0 : null),
      });
    }
    return rows;
  }, [chronologicalDays, from, today]);

  const bodyFat = useMemo(() => buildWeightBodyFatChartRows({
    days: chronologicalDays.map((day) => ({
      date: day.date,
      weightKg: day.weightKg,
      scaleBodyFatPercent: day.bodyFatPercent,
    })),
    modelDays,
    anchors: inbodyAnchors,
    from,
    to: today,
  }), [chronologicalDays, from, inbodyAnchors, modelDays, today]);

  const bodyFatRows = bodyFat.rows as Array<Record<string, unknown>>;
  const allBodyFatSeries: Series[] = useMemo(() => [
    { key: "weightKg", label: uk ? "Вага" : "Weight", unit: unitLabel("kg", uk), color: "#4db890", yAxisId: "left" },
    { key: "scaleBodyFatPercent", label: uk ? "Жир з ваги" : "Scale body fat", unit: "%", color: "#b45f45", yAxisId: "right", dot: false },
    ...bodyFat.modelSegmentIndexes.map((index, position) => ({
      key: `modelBodyFat${index}`,
      toggleGroup: "modelBodyFat",
      label: uk ? "Модель від InBody" : "Model from InBody",
      unit: "%",
      color: "#6fb3d9",
      yAxisId: "right",
      dot: false,
      connectNulls: false,
      legend: position === 0,
    })),
    {
      key: "inbodyBodyFatPercent",
      label: "InBody",
      unit: "%",
      color: "#e7c06a",
      yAxisId: "right",
      lineless: true,
      connectNulls: false,
    },
  ], [bodyFat.modelSegmentIndexes, uk]);

  const bodyFatSeries = showBodyFat ? allBodyFatSeries : allBodyFatSeries.slice(0, 1);
  const hasInBody = bodyFat.hasInBody;

  const restingChartDays = useMemo(
    () => chronologicalDays.map((day) => ({ ...day, restingAverageBpm })),
    [chronologicalDays, restingAverageBpm],
  );
  const sleepChartDays = useMemo(
    () => chronologicalDays.map((day) => ({
      date: day.date,
      sleepHours: minutesToHours(day.sleepMinutes),
      sleepAverageHours,
    })),
    [chronologicalDays, sleepAverageHours],
  );
  const workChartDays = useMemo(() => {
    const byDate = new Map(chronologicalDays.map((day) => [day.date, day]));
    const rows: Array<{ date: string; workHours: number | null }> = [];
    for (let date = from; date <= today; date = addCalendarDays(date, 1)) {
      const day = byDate.get(date);
      const hours = minutesToHours(day?.workMinutes);
      rows.push({
        date,
        workHours: hours !== null && hours > 0 ? hours : null,
      });
    }
    return rows;
  }, [chronologicalDays, from, today]);
  const stepsSeries = useMemo(() => {
    const list: Series[] = [
      { key: "steps", label: uk ? "Кроки" : "Steps", unit: uk ? "кроків" : "steps", color: "#5b69c9", yAxisId: showWalkingSpeed ? "left" : undefined },
    ];
    if (showWalkingSpeed) {
      list.push({
        key: "averageWalkingSpeedKmh",
        label: uk ? "Швидкість ходьби" : "Walking speed",
        unit: uk ? "км/год" : "km/h",
        color: "#38b2ac",
        yAxisId: "right",
        strokeWidth: 2.2,
        strokeDasharray: "6 4",
        dot: false,
      });
    }
    return list;
  }, [showWalkingSpeed, uk]);
  const movementSeries = useMemo(() => {
    const list: Series[] = [];
    if (showWalkingDistance) {
      list.push({ key: "walkingDistanceKm", label: uk ? "Ходьба" : "Walking", unit: unitLabel("km", uk), color: "#168ca3", yAxisId: showTraining ? "left" : undefined });
    }
    if (showTraining) {
      list.push({ key: "totalWorkoutMinutes", label: uk ? "Тренування" : "Training", unit: unitLabel("min", uk), color: "#bf5b45", yAxisId: showWalkingDistance ? "right" : undefined });
    }
    return list;
  }, [showTraining, showWalkingDistance, uk]);

  const showWorkChart = showWorkPref && (Boolean(onOpenWork) || workChartDays.some((row) => typeof row.workHours === "number"));
  const visibleChartCount = [showWeight, showRestingHeartRate, showNutrition, showSleep, showSteps, showMovement, showWorkChart].filter(Boolean).length;
  if (visibleChartCount === 0) return null;

  return (
    <section
      className={`${styles.chartsSection} ${styles.bandContainer}`}
      data-band="trends"
      aria-label={uk ? "Графіки історії" : "History charts"}
      aria-busy={loading}
    >
      <div className={styles.bandHeader}>
        <div>
          <p className={styles.bandEyebrow}>{uk ? "Динаміка показників" : "Metrics overview"}</p>
          <h2 className={styles.bandTitle}>{uk ? "Тренди за період" : "Period trends"}</h2>
        </div>
        <span
          className={styles.bandHint}
          title={uk ? "Натисніть на чіп у легенді графіка, щоб приховати або показати лінію; вибір зберігається в браузері" : "Click any legend chip to hide or show a series; saved in your browser"}
        >
          {uk ? "Клік по легенді зберігає видимість ліній" : "Legend toggles save automatically"}
        </span>
      </div>
      <div className={styles.chartsGrid} data-single={visibleChartCount === 1 ? "true" : undefined}>
        {showWeight && (
          <HistoryLineChart
            chartId="weight-body-fat"
            tone="body"
            loading={loading}
            icon={<BodyScaleIcon title={uk ? "Тіло: динаміка ваги та жирової маси" : "Body: weight and body fat trend"} />}
            title={showBodyFat ? (uk ? "Вага і жир" : "Weight & body fat") : (uk ? "Вага" : "Weight")}
            description={!showBodyFat ? (uk ? "Маса тіла · кг" : "Body weight · kg") : hasInBody
              ? (uk
                ? "Маса тіла · кг; жир з ваги · % і модель від точки InBody · %"
                : "Body weight · kg; scale body fat · % and the model from each InBody point · %")
              : (uk
                ? "Маса тіла · кг; жир з ваги · %. Лінія моделі з'явиться після InBody."
                : "Body weight · kg; scale body fat · %. A model line appears after an InBody.")}
            days={bodyFatRows}
            dualAxis={showBodyFat}
            locale={locale}
            series={bodyFatSeries}
          />
        )}
        {showRestingHeartRate && (
          <HistoryLineChart
            chartId="resting-heart-rate"
            tone="heart"
            loading={loading}
            icon={<BeatingHeartIcon bpm={restingAverageBpm} title={uk ? "Пульс у спокої за вибраний період" : "Resting heart rate trend"} />}
            title={uk ? "Пульс у спокої" : "Resting heart rate"}
            description={uk ? "Останнє значення кожного дня · уд/хв" : "Latest value on each day · bpm"}
            days={restingChartDays}
            locale={locale}
            footer={todayAgainstAverageNote({ todayValue: todayRow?.restingHeartRateLatest ?? null, average: restingAverageBpm, unit: unitLabel("bpm", uk), uk })}
            series={[
              { key: "restingHeartRateLatest", label: uk ? "Пульс у спокої" : "Resting HR", unit: unitLabel("bpm", uk), color: "#b45f45" },
              { key: "restingAverageBpm", label: uk ? "Середнє за період" : "Period average", unit: unitLabel("bpm", uk), color: "var(--text-secondary)", strokeWidth: 1, strokeDasharray: "3 4", dot: false },
            ]}
          />
        )}
        {showNutrition && (
          <HistoryLineChart
            chartId="nutrition"
            tone="nutrition"
            loading={loading}
            icon={<NutritionDonutIcon title={uk ? "Харчування: калорії та макронутрієнти за період" : "Nutrition: calories and macros trend"} />}
            title={uk ? "Харчування" : "Nutrition"}
            description={uk ? "Калорії · ккал та макронутрієнти · г" : "Calories · kcal and macros · g"}
            days={chronologicalDays}
            dualAxis
            locale={locale}
            series={[
              {
                key: "caloriesKcal",
                label: uk ? "Калорії" : "Calories",
                unit: unitLabel("kcal", uk),
                color: "#e07a2f",
                yAxisId: "right",
                strokeWidth: 2.8,
                strokeDasharray: "7 4",
                dot: false,
              },
              { key: "proteinG", label: uk ? "Білки" : "Protein", unit: unitLabel("g", uk), color: "#d4a017", yAxisId: "left" },
              { key: "fatG", label: uk ? "Жири" : "Fat", unit: unitLabel("g", uk), color: "#b45f9b", yAxisId: "left" },
              { key: "carbsG", label: uk ? "Вуглеводи" : "Carbs", unit: unitLabel("g", uk), color: "#1aabb8", yAxisId: "left" },
            ]}
          />
        )}
        {showSleep && (
          <HistoryLineChart
            chartId="sleep-duration"
            tone="sleep"
            loading={loading}
            icon={<SleepMoonIcon title={uk ? "Тривалість сну за ночами" : "Nightly sleep duration trend"} />}
            title={uk ? "Тривалість сну" : "Sleep duration"}
            description={uk ? "Загальний сон за ніч · години (за датою пробудження)" : "Total sleep per night · hours (wake date)"}
            days={sleepChartDays}
            locale={locale}
            footer={todayAgainstAverageNote({ todayValue: minutesToHours(todayRow?.sleepMinutes), average: sleepAverageHours, unit: uk ? "год" : "h", uk })}
            series={[
              {
                key: "sleepHours",
                label: uk ? "Сон" : "Sleep",
                unit: uk ? "год" : "h",
                color: "var(--health-sleep)",
              },
              {
                key: "sleepAverageHours",
                label: uk ? "Середнє за період" : "Period average",
                unit: uk ? "год" : "h",
                color: "var(--text-secondary)",
                strokeWidth: 1,
                strokeDasharray: "3 4",
                dot: false,
              },
            ]}
          />
        )}
        {showSteps && (
          <HistoryLineChart
            chartId="steps"
            tone="steps"
            loading={loading}
            icon={<StepsFootprintsIcon title={uk ? "Кроки та швидкість ходьби за період" : "Steps and walking speed trend"} />}
            title={showWalkingSpeed ? (uk ? "Кроки і швидкість ходьби" : "Steps & walking speed") : (uk ? "Кроки" : "Steps")}
            description={showWalkingSpeed
              ? (uk ? "Кількість кроків за день та середня швидкість ходьби · км/год" : "Daily step count and average walking speed · km/h")
              : (uk ? "Кількість кроків за день" : "Daily step count")}
            days={chronologicalDays}
            dualAxis={showWalkingSpeed}
            locale={locale}
            series={stepsSeries}
          />
        )}
        {showMovement && (
          <HistoryLineChart
            chartId="movement-training"
            tone="movement"
            loading={loading}
            icon={<MovementBarbellIcon title={uk ? "Рух і тренування за період" : "Movement and workout duration trend"} />}
            title={showWalkingDistance && showTraining
              ? (uk ? "Рух і тренування" : "Movement & training")
              : showTraining
                ? (uk ? "Тренування" : "Training")
                : (uk ? "Ходьба" : "Walking")}
            description={showWalkingDistance && showTraining
              ? (uk ? "Дистанція ходьби (де немає вимірювання — оцінка за кроками) та сумарна тривалість тренувань" : "Walking distance (estimated from steps where not measured) and total workout duration")
              : showTraining
                ? (uk ? "Сумарна тривалість тренувань · хв" : "Total workout duration · min")
                : (uk ? "Дистанція ходьби · км" : "Walking distance · km")}
            days={movementTraining}
            dualAxis={showWalkingDistance && showTraining}
            locale={locale}
            series={movementSeries}
          />
        )}
        {showWorkChart && (
          <HistoryWorkBarChart
            loading={loading}
            icon={<WorkBriefcaseIcon title={uk ? "Робоча активність за період" : "Occupational work hours by day"} />}
            title={uk ? "Робота" : "Work"}
            description={onOpenWork
              ? (uk ? "Чисті робочі години по днях (без перерв) · клік по дню відкриває редагування" : "Net work hours by day (excluding breaks) · click a day to edit")
              : (uk ? "Чисті робочі години по днях (без перерв)" : "Net work hours by day (excluding breaks)")}
            headerAction={onOpenWork ? (
              <button
                type="button"
                className={styles.chartActionButton}
                title={uk ? "Додати або змінити робочі проміжки за будь-який день" : "Add or edit work intervals for any day"}
                onClick={() => onOpenWork()}
              >
                {uk ? "+ Робота" : "+ Work"}
              </button>
            ) : undefined}
            days={workChartDays}
            locale={locale}
            onPointClick={onOpenWork ? (date) => onOpenWork(date) : undefined}
          />
        )}
      </div>
    </section>
  );
});
