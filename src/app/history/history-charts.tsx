"use client";

import { useEffect, useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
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
import { formatMetric } from "@/modules/days/metric-format";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";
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

function HistoryLineChart({
  title,
  description,
  days,
  series,
  tone,
  dualAxis = false,
  loading = false,
  locale,
  footer = null,
}: {
  title: string;
  description: string;
  days: Array<Record<string, unknown>>;
  series: Series[];
  tone: "body" | "heart" | "nutrition" | "sleep" | "steps" | "movement";
  dualAxis?: boolean;
  loading?: boolean;
  locale: Locale;
  footer?: string | null;
}) {
  const leftAxisSeries = series.find(({ yAxisId }) => yAxisId === "left")
    ?? series.find(({ yAxisId }) => yAxisId === undefined)
    ?? series[0];
  const rightAxisSeries = series.find(({ yAxisId }) => yAxisId === "right");
  if (loading) {
    return (
      <article className={styles.chartCard} data-tone={tone}>
        <ChartHeading title={title} description={description} />
        {dualAxis && <div className={styles.axisUnitsPlaceholder} aria-hidden="true" />}
        <div className={styles.chartCanvasPlaceholder} aria-hidden="true" />
      </article>
    );
  }
  if (!series.some(({ key }) => days.some((day) => typeof day[key] === "number"))) {
    return (
      <article className={styles.chartCard} data-tone={tone}>
        <ChartHeading title={title} description={description} />
        <div className={styles.chartEmpty}>{locale === "uk" ? "За цей період даних немає" : "No data for this period"}</div>
      </article>
    );
  }

  return (
    <article className={styles.chartCard} data-tone={tone}>
      <ChartHeading title={title} description={description} />
      {dualAxis && leftAxisSeries && rightAxisSeries && (
        <div className={styles.axisUnits} aria-label={locale === "uk" ? "Одиниці лівої та правої осей" : "Left and right axis units"}>
          <span>
            <i aria-hidden="true" style={{ backgroundColor: leftAxisSeries.color }} />{locale === "uk" ? "Ліва вісь" : "Left axis"} · {leftAxisSeries.unit}
          </span>
          <span>
            <i aria-hidden="true" style={{ backgroundColor: rightAxisSeries.color }} />{locale === "uk" ? "Права вісь" : "Right axis"} · {rightAxisSeries.unit}
          </span>
        </div>
      )}
      <div className={styles.chartCanvas}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={days} margin={{ top: 10, right: dualAxis ? 6 : 4, left: 4, bottom: 4 }} accessibilityLayer>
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
              unit={!dualAxis && leftAxisSeries?.unit && leftAxisSeries.unit.length <= 4 ? ` ${leftAxisSeries.unit}` : undefined}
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
                unit={undefined}
              />
            )}
            <Tooltip
              contentStyle={tooltipStyle}
              labelFormatter={(label) => longDate(String(label), locale)}
              formatter={(value, name) => {
                const item = series.find(({ label }) => label === name);
                const intlLocale = locale === "uk" ? "uk-UA" : "en-US";
                const formatted = typeof value === "number"
                  ? formatMetric(value, intlLocale)
                  : String(value);
                return [`${formatted} ${item?.unit ?? ""}`.trim(), String(name)];
              }}
            />
            {series.length > 1 && (
              <Legend
                wrapperStyle={{ color: "var(--text-secondary)", fontSize: "12px", paddingTop: "10px" }}
                formatter={(value) => <span style={{ color: "var(--text-secondary)" }}>{value}</span>}
              />
            )}
            {series.map(({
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
      {footer && <p className={styles.chartFooter}>{footer}</p>}
    </article>
  );
}

function ChartHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className={styles.chartHeading}>
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  );
}

const ALL_ON = HEALTH_SYNC_PREFERENCE_DEFAULTS;

export function HistoryCharts({ days, range = 30, loading = false, preferences = ALL_ON }: { days: Array<HistoryChartDay | DailyMetricDto>; range?: HistoryRange; loading?: boolean; preferences?: Pick<HealthSyncPreferences, "restingHeartRate" | "sleepDuration"> & Partial<Pick<HealthSyncPreferences, "bodyFatTracking">> }) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const today = todayInCalendarTimeZone();
  const [inbodyAnchors, setInbodyAnchors] = useState<InBodyTrendAnchor[]>([]);

  useEffect(() => {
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
  }, []);

  const [modelDays, setModelDays] = useState<ModelBodyFatDay[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const modelToday = todayInCalendarTimeZone();
    const query = new URLSearchParams({ to: modelToday, includePending: "true" });
    if (range !== "all") query.set("from", rangeStartDate(range, modelToday));
    fetch(`/api/v1/model/history?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return [];
        const body = await response.json() as {
          days?: Array<{ date: string; fatMassKg: number | null; endWeightKg: number | null }>;
        };
        // Model fat percentage is the persisted fat-mass to weight ratio; a missing input stays null, not zero.
        return (body.days ?? []).map((day) => ({
          date: day.date,
          modelBodyFatPercent: day.fatMassKg !== null && day.endWeightKg !== null && day.endWeightKg > 0
            ? (day.fatMassKg / day.endWeightKg) * 100
            : null,
        }));
      })
      .then((nextModelDays) => {
        if (!controller.signal.aborted) setModelDays(nextModelDays);
      })
      .catch(() => {
        if (!controller.signal.aborted) setModelDays([]);
      });
    return () => controller.abort();
  }, [range]);
  const projectedDays: HistoryChartDay[] = days.map((day) => ({
    date: day.date,
    weightKg: day.weightKg,
    bodyFatPercent: day.bodyFatPercent,
    caloriesKcal: day.caloriesKcal,
    proteinG: day.proteinG,
    fatG: day.fatG,
    carbsG: day.carbsG,
    steps: day.steps,
    walkingDistanceKm: day.walkingDistanceKm,
    sleepMinutes: day.sleepMinutes ?? null,
    restingHeartRateLatest: "restingHeartRateLatest" in day ? day.restingHeartRateLatest : day.restingHeartRate?.latestBpm ?? null,
    totalWorkoutMinutes: day.totalWorkoutMinutes,
    workoutEventCount: "workoutEventCount" in day ? day.workoutEventCount : day.trainingDayFact?.eventCount ?? (day.workoutSource === "workouts" ? day.workouts.length : 0),
  }));
  const chronologicalDays = projectedDays.sort((left, right) => left.date.localeCompare(right.date));
  const sleepAverageHours = meanOfPresent(chronologicalDays.map((day) => minutesToHours(day.sleepMinutes)));
  const restingAverageBpm = meanOfPresent(chronologicalDays.map((day) => day.restingHeartRateLatest));
  const todayRow = chronologicalDays.find((day) => day.date === today);
  const firstObservedDate = chronologicalDays[0]?.date ?? today;
  const from = range === "all" ? firstObservedDate : rangeStartDate(range, today);
  const byDate = new Map(chronologicalDays.map((day) => [day.date, day]));
  const movementTraining = [];
  for (let date = from; date <= today; date = addCalendarDays(date, 1)) {
    const day = byDate.get(date);
    const eventCount = day?.workoutEventCount ?? 0;
    movementTraining.push({
      date,
      walkingDistanceKm: day?.walkingDistanceKm ?? null,
      totalWorkoutMinutes: day?.totalWorkoutMinutes ?? (eventCount === 0 ? 0 : null),
    });
  }

  const bodyFat = buildWeightBodyFatChartRows({
    days: chronologicalDays.map((day) => ({
      date: day.date,
      weightKg: day.weightKg,
      scaleBodyFatPercent: day.bodyFatPercent,
    })),
    modelDays,
    anchors: inbodyAnchors,
    from,
    to: today,
  });
  const bodyFatRows = bodyFat.rows as Array<Record<string, unknown>>;
  const showBodyFat = preferences.bodyFatTracking !== false;
  const allBodyFatSeries: Series[] = [
    { key: "weightKg", label: uk ? "Вага" : "Weight", unit: "kg", color: "#4db890", yAxisId: "left" },
    { key: "scaleBodyFatPercent", label: uk ? "Жир з ваги" : "Scale body fat", unit: "%", color: "#b45f45", yAxisId: "right", dot: false },
    ...bodyFat.modelSegmentIndexes.map((index, position) => ({
      key: `modelBodyFat${index}`,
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
  ];
  // Body fat off: only the weight line, on the left axis; the stored body fat and InBody points are not drawn.
  const bodyFatSeries = showBodyFat ? allBodyFatSeries : allBodyFatSeries.slice(0, 1);
  const hasInBody = bodyFat.hasInBody;

  return (
    <section className={styles.chartsSection} aria-labelledby="charts-heading" aria-busy={loading}>
      <div className={styles.chartsTitle}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Лише фактичні дані" : "Actual data only"}</p>
          <h2 id="charts-heading">{uk ? "Графіки" : "Charts"}</h2>
        </div>
      </div>
      <div className={styles.chartsGrid}>
        <HistoryLineChart
          tone="body"
          loading={loading}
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
        {preferences.restingHeartRate && (
          <HistoryLineChart
            tone="heart"
            loading={loading}
            title={uk ? "Пульс у спокої" : "Resting heart rate"}
            description={uk ? "Останнє значення кожного дня · bpm" : "Latest value on each day · bpm"}
            days={chronologicalDays.map((day) => ({ ...day, restingAverageBpm }))}
            locale={locale}
            footer={todayAgainstAverageNote({ todayValue: todayRow?.restingHeartRateLatest ?? null, average: restingAverageBpm, unit: "bpm", uk })}
            series={[
              { key: "restingHeartRateLatest", label: uk ? "Пульс у спокої" : "Resting HR", unit: "bpm", color: "#b45f45" },
              { key: "restingAverageBpm", label: uk ? "Середнє за період" : "Period average", unit: "bpm", color: "var(--text-secondary)", strokeWidth: 1, strokeDasharray: "3 4", dot: false },
            ]}
          />
        )}
        <HistoryLineChart
          tone="nutrition"
          loading={loading}
          title={uk ? "Харчування" : "Nutrition"}
          description={uk ? "Калорії · ккал та макронутрієнти · г" : "Calories · kcal and macros · g"}
          days={chronologicalDays}
          dualAxis
          locale={locale}
          series={[
            {
              key: "caloriesKcal",
              label: uk ? "Калорії" : "Calories",
              unit: "kcal",
              color: "#e07a2f",
              yAxisId: "right",
              strokeWidth: 2.8,
              strokeDasharray: "7 4",
              dot: false,
            },
            { key: "proteinG", label: uk ? "Білки" : "Protein", unit: "g", color: "#d4a017", yAxisId: "left" },
            { key: "fatG", label: uk ? "Жири" : "Fat", unit: "g", color: "#b45f9b", yAxisId: "left" },
            { key: "carbsG", label: uk ? "Вуглеводи" : "Carbs", unit: "g", color: "#1aabb8", yAxisId: "left" },
          ]}
        />
        {preferences.sleepDuration && (
          <HistoryLineChart
            tone="sleep"
            loading={loading}
            title={uk ? "Тривалість сну" : "Sleep duration"}
            description={uk ? "Загальний сон за ніч · години (wake date)" : "Total sleep per night · hours (wake date)"}
            days={chronologicalDays.map((day) => ({
              date: day.date,
              sleepHours: minutesToHours(day.sleepMinutes),
              sleepAverageHours,
            }))}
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
        <HistoryLineChart
          tone="steps"
          loading={loading}
          title={uk ? "Кроки" : "Steps"}
          description={uk ? "Кількість кроків за день" : "Daily step count"}
          days={chronologicalDays}
          locale={locale}
          series={[{ key: "steps", label: uk ? "Кроки" : "Steps", unit: uk ? "кроків" : "steps", color: "#5b69c9" }]}
        />
        <HistoryLineChart
          tone="movement"
          loading={loading}
          title={uk ? "Рух і тренування" : "Movement & training"}
          description={uk ? "Дистанція ходьби (де немає вимірювання — оцінка за кроками) та сумарна тривалість тренувань" : "Walking distance (estimated from steps where not measured) and total workout duration"}
          days={movementTraining}
          dualAxis
          locale={locale}
          series={[
            { key: "walkingDistanceKm", label: uk ? "Ходьба" : "Walking", unit: "km", color: "#168ca3", yAxisId: "left" },
            {
              key: "totalWorkoutMinutes",
              label: uk ? "Тренування" : "Training",
              unit: "min",
              color: "#bf5b45",
              yAxisId: "right",
            },
          ]}
        />
      </div>
    </section>
  );
}
