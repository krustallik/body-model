"use client";

import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { HistoryChartDay } from "@/modules/days/history-chart-data";
import type { DailyMetricDto } from "@/modules/days/day.types";
import {
  rangeStartDate,
  type HistoryRange,
} from "@/modules/days/history-chart-data";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { formatMetric } from "@/modules/days/metric-format";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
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

function HistoryLineChart({
  title,
  description,
  days,
  series,
  tone,
  dualAxis = false,
  loading = false,
  locale,
}: {
  title: string;
  description: string;
  days: Array<Record<string, unknown>>;
  series: Series[];
  tone: "body" | "heart" | "nutrition" | "sleep" | "steps" | "movement";
  dualAxis?: boolean;
  loading?: boolean;
  locale: Locale;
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
            {series.map(({ key, label, color, yAxisId, strokeWidth = 2.4, strokeDasharray, dot = true }) => (
              <Line
                key={key}
                type="monotone"
                dataKey={key}
                name={label}
                yAxisId={dualAxis ? yAxisId ?? "left" : undefined}
                stroke={color}
                strokeWidth={strokeWidth}
                strokeDasharray={strokeDasharray}
                connectNulls
                dot={dot ? { r: 2.5, fill: color, strokeWidth: 0 } : false}
                activeDot={{ r: 4 }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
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

export function HistoryCharts({ days, range = 30, loading = false }: { days: Array<HistoryChartDay | DailyMetricDto>; range?: HistoryRange; loading?: boolean }) {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const today = todayInCalendarTimeZone();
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

  return (
    <section className={styles.chartsSection} aria-labelledby="charts-heading" aria-busy={loading}>
      <div className={styles.chartsTitle}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Лише фактичні дані" : "Actual data only"}</p>
          <h2 id="charts-heading">{uk ? "Графіки" : "Charts"}</h2>
        </div>
      <p>{uk ? "Нуль подій тренування означає день без події; відсутні вимірювання залишаються порожніми." : "Zero training events means no event that day; missing measurements remain blank."}</p>
      </div>
      <div className={styles.chartsGrid}>
        <HistoryLineChart
          tone="body"
          loading={loading}
          title={uk ? "Вага і жир" : "Weight & body fat"}
          description={uk ? "Маса тіла · кг та жирова маса · %" : "Body weight · kg and body fat · %"}
          days={chronologicalDays.map((day) => ({
            date: day.date,
            weightKg: round2(day.weightKg),
            bodyFatPercent: round2(day.bodyFatPercent),
          }))}
          dualAxis
          locale={locale}
          series={[
            { key: "weightKg", label: uk ? "Вага" : "Weight", unit: "kg", color: "#4db890", yAxisId: "left" },
            {
              key: "bodyFatPercent",
              label: uk ? "Жир" : "Body fat",
              unit: "%",
              color: "#b45f45",
              yAxisId: "right",
            },
          ]}
        />
        <HistoryLineChart
          tone="heart"
          loading={loading}
          title={uk ? "Пульс у спокої" : "Resting heart rate"}
          description={uk ? "Останнє значення кожного дня · bpm" : "Latest value on each day · bpm"}
          days={chronologicalDays}
          locale={locale}
          series={[{ key: "restingHeartRateLatest", label: uk ? "Пульс у спокої" : "Resting HR", unit: "bpm", color: "#b45f45" }]}
        />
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
        <HistoryLineChart
          tone="sleep"
          loading={loading}
          title={uk ? "Тривалість сну" : "Sleep duration"}
          description={uk ? "Загальний сон за ніч · години (wake date)" : "Total sleep per night · hours (wake date)"}
          days={chronologicalDays.map((day) => ({
            date: day.date,
            sleepHours: minutesToHours(day.sleepMinutes),
          }))}
          locale={locale}
          series={[
            {
              key: "sleepHours",
              label: uk ? "Сон" : "Sleep",
              unit: uk ? "год" : "h",
              color: "var(--health-sleep)",
            },
          ]}
        />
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
          description={uk ? "Дистанція ходьби та сумарна тривалість тренувань" : "Walking distance and total workout duration"}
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
