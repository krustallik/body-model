"use client";

import { memo, useMemo, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { isCalendarDate } from "@/modules/days/day.schema";
import { formatMetric } from "@/modules/days/metric-format";
import type { Locale } from "@/i18n/i18n-provider";
import styles from "./history.module.css";

export type WorkChartRow = {
  date: string;
  workHours: number | null;
};

const tooltipStyle = {
  backgroundColor: "var(--surface-2)",
  border: "1px solid var(--line)",
  borderRadius: "10px",
  color: "var(--ink)",
  fontSize: "13px",
};

function shortDate(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

function longDate(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

function formatHoursShort(value: number, uk: boolean): string {
  return new Intl.NumberFormat(uk ? "uk-UA" : "en-US", { maximumFractionDigits: 1 }).format(value);
}

/**
 * Vertical bar chart for discrete occupational work shifts.
 * Off-days stay empty on the calendar X-axis (never joined by a flat line),
 * while worked days stand out as vertical bars with exact hour heights.
 */
export const HistoryWorkBarChart = memo(function HistoryWorkBarChart({
  title,
  description,
  icon,
  headerAction,
  days,
  loading = false,
  locale,
  onPointClick,
}: {
  title: string;
  description: string;
  icon?: ReactNode;
  headerAction?: ReactNode;
  days: WorkChartRow[];
  loading?: boolean;
  locale: Locale;
  onPointClick?: (date: string) => void;
}) {
  const uk = locale === "uk";
  const intlLocale = uk ? "uk-UA" : "en-US";
  const unit = uk ? "год" : "h";

  const stats = useMemo(() => {
    const worked = days.filter((row): row is { date: string; workHours: number } => (
      typeof row.workHours === "number" && Number.isFinite(row.workHours) && row.workHours > 0
    ));
    if (worked.length === 0) return { workedDays: 0, totalHours: 0, averageHours: null as number | null };
    const totalHours = worked.reduce((sum, row) => sum + row.workHours, 0);
    return {
      workedDays: worked.length,
      totalHours,
      averageHours: totalHours / worked.length,
    };
  }, [days]);

  const hasAnyData = stats.workedDays > 0;
  const showBarLabels = stats.workedDays <= 18 && days.length <= 40;

  const summaryFooter = hasAnyData && stats.averageHours !== null
    ? (uk
      ? `Робочих днів: ${stats.workedDays} · Усього ${formatHoursShort(stats.totalHours, true)} год · У середньому ${formatHoursShort(stats.averageHours, true)} год/зміну`
      : `Worked days: ${stats.workedDays} · Total ${formatHoursShort(stats.totalHours, false)} h · Avg ${formatHoursShort(stats.averageHours, false)} h/shift`)
    : null;

  if (loading && !hasAnyData) {
    return (
      <article id="history-chart-work" className={styles.chartCard} data-tone="work">
        <div className={styles.chartHeadingBar}>
          <div className={styles.chartHeadingRow}>
            {icon}
            <div className={styles.chartHeading}>
              <h3>{title}</h3>
              <p>{description}</p>
            </div>
          </div>
          {headerAction && <div className={styles.chartHeadingAction}>{headerAction}</div>}
        </div>
        <div className={`${styles.chartCanvasPlaceholder} ${styles.shimmerBlock}`} aria-hidden="true" />
      </article>
    );
  }

  if (!hasAnyData) {
    return (
      <article id="history-chart-work" className={styles.chartCard} data-tone="work">
        <div className={styles.chartHeadingBar}>
          <div className={styles.chartHeadingRow}>
            {icon}
            <div className={styles.chartHeading}>
              <h3>{title}</h3>
              <p>{description}</p>
            </div>
          </div>
          {headerAction && <div className={styles.chartHeadingAction}>{headerAction}</div>}
        </div>
        <div className={styles.chartEmpty}>{uk ? "За цей період робочих змін немає" : "No work shifts for this period"}</div>
      </article>
    );
  }

  return (
    <article
      id="history-chart-work"
      className={styles.chartCard}
      data-tone="work"
      data-clickable={onPointClick ? "true" : undefined}
      data-updating={loading ? "true" : undefined}
    >
      <div className={styles.chartHeadingBar}>
        <div className={styles.chartHeadingRow}>
          {icon}
          <div className={styles.chartHeading}>
            <h3>{title}</h3>
            <p>{description}</p>
          </div>
        </div>
        {headerAction && <div className={styles.chartHeadingAction}>{headerAction}</div>}
      </div>

      <div className={styles.chartCanvas}>
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            data={days}
            margin={{ top: 20, right: 8, left: 4, bottom: 4 }}
            accessibilityLayer
            onClick={onPointClick ? (state) => {
              const label = typeof state?.activeLabel === "string" ? state.activeLabel : null;
              if (label && isCalendarDate(label)) onPointClick(label);
            } : undefined}
          >
            <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
            <XAxis
              dataKey="date"
              tickFormatter={(value) => shortDate(String(value), locale)}
              tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
              tickLine={false}
              axisLine={{ stroke: "var(--line)" }}
              minTickGap={24}
            />
            <YAxis
              tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              width={60}
              domain={[0, (dataMax: number) => Math.max(8, Math.ceil((Number.isFinite(dataMax) ? dataMax : 0) + 1))]}
              unit={` ${unit}`}
            />
            <Tooltip
              cursor={{ fill: "rgba(63, 167, 163, 0.12)" }}
              contentStyle={tooltipStyle}
              labelFormatter={(label) => longDate(String(label), locale)}
              formatter={(value) => {
                if (typeof value === "number" && Number.isFinite(value)) {
                  return [`${formatMetric(value, intlLocale)} ${unit}`, uk ? "Робота" : "Work"];
                }
                return [uk ? "Вихідний" : "Off day", uk ? "Робота" : "Work"];
              }}
            />
            <Bar
              dataKey="workHours"
              name={uk ? "Робота" : "Work"}
              fill="#3fa7a3"
              radius={[6, 6, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            >
              {showBarLabels && (
                <LabelList
                  dataKey="workHours"
                  position="top"
                  formatter={(value: unknown) => (
                    typeof value === "number" && Number.isFinite(value) && value > 0
                      ? formatHoursShort(value, uk)
                      : ""
                  )}
                  style={{ fill: "var(--text-secondary)", fontSize: 11, fontWeight: 600 }}
                />
              )}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      {summaryFooter && (
        <p
          className={styles.chartFooter}
          title={uk ? "Підсумок робочих днів і годин за вибраний період" : "Summary of worked days and net hours in the selected period"}
        >
          {summaryFooter}
        </p>
      )}
    </article>
  );
});
