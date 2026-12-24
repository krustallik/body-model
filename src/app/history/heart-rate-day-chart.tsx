"use client";

import { memo, useCallback, useEffect, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DashboardDatePicker } from "@/components/dashboard/dashboard-date-picker";
import { BeatingHeartIcon } from "@/components/dashboard/dashboard-icons";
import { useI18n } from "@/i18n/i18n-provider";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { formatCalendarDay, unitLabel } from "@/modules/days/metric-format";
import type { HeartRateDayDto } from "@/modules/days/day.types";
import styles from "./history.module.css";

const EMPTY_HEART_RATE: HeartRateDayDto = {
  sampleCount: 0,
  minBpm: null,
  maxBpm: null,
  avgBpm: null,
  latestBpm: null,
  latestTimestamp: null,
  samples: [],
};

const tooltipStyle = {
  backgroundColor: "var(--surface-2)",
  border: "1px solid var(--line)",
  borderRadius: "10px",
  color: "var(--ink)",
  fontSize: "13px",
};

function localToday(): string {
  return todayInCalendarTimeZone();
}

function formatClock(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(new Date(iso));
}

export const HeartRateDayChart = memo(function HeartRateDayChart({
  selectedDate,
  fallbackLatest = false,
  onSelectDate,
}: {
  selectedDate?: string;
  fallbackLatest?: boolean;
  onSelectDate?: (date: string) => void;
} = {}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const today = localToday();
  const [internalDate, setInternalDate] = useState(today);
  const [internalFallback, setInternalFallback] = useState(fallbackLatest);
  const date = selectedDate ?? internalDate;
  const allowFallback = selectedDate !== undefined ? fallbackLatest : internalFallback;
  const [resolvedDate, setResolvedDate] = useState<string>(date);
  const [resolvedFromFallback, setResolvedFromFallback] = useState(false);
  const [heartRate, setHeartRate] = useState<HeartRateDayDto>(EMPTY_HEART_RATE);
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const query = new URLSearchParams({ date });
    if (allowFallback) query.set("fallback", "latest");

    fetch(`/api/v1/heart-rate?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(uk ? `Помилка запиту (${response.status})` : `Request failed (${response.status})`);
        }
        const body = await response.json() as {
          date?: string;
          heartRate: HeartRateDayDto;
          resolvedFromFallback?: boolean;
        };
        if (!active) return;
        setHeartRate(body.heartRate ?? EMPTY_HEART_RATE);
        setResolvedDate(body.date ?? date);
        setResolvedFromFallback(Boolean(body.resolvedFromFallback));
        setError(null);
        setHasLoadedOnce(true);
      })
      .catch((loadError: unknown) => {
        if (!active || controller.signal.aborted) return;
        setHeartRate(EMPTY_HEART_RATE);
        setResolvedDate(date);
        setResolvedFromFallback(false);
        setError(loadError instanceof Error
          ? loadError.message
          : (uk ? "Не вдалося завантажити пульс" : "Could not load heart rate"));
        setHasLoadedOnce(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [allowFallback, date, uk]);

  const displayedDate = hasLoadedOnce ? resolvedDate : date;

  const handleSelectDate = useCallback((nextDate: string) => {
    if (nextDate === displayedDate && !resolvedFromFallback) return;
    setLoading(true);
    setError(null);
    setResolvedDate(nextDate);
    setResolvedFromFallback(false);
    if (onSelectDate) onSelectDate(nextDate);
    else {
      setInternalFallback(false);
      setInternalDate(nextDate);
    }
  }, [displayedDate, onSelectDate, resolvedFromFallback]);

  const dayLabel = formatCalendarDay(displayedDate, intlLocale);
  const bpmUnit = unitLabel("bpm", uk);
  const iconBpm = heartRate.avgBpm ?? heartRate.latestBpm;

  return (
    <article
      className={`${styles.chartCard} ${styles.heartRateDayCard}`}
      data-updating={loading && hasLoadedOnce ? "true" : undefined}
      aria-labelledby="heart-rate-day-heading"
      aria-busy={loading}
    >
      <div className={styles.heartRateDayHeader}>
        <div className={styles.chartHeadingRow}>
          <BeatingHeartIcon
            bpm={iconBpm}
            title={iconBpm !== null
              ? (uk ? `Пульс за ${dayLabel} · середній ${Math.round(iconBpm)} уд/хв` : `Heart rate on ${dayLabel} · mean ${Math.round(iconBpm)} bpm`)
              : (uk ? `Пульс за ${dayLabel}` : `Heart rate on ${dayLabel}`)}
          />
          <div className={styles.chartHeading}>
            <div className={styles.signalTitleRow}>
              <h3 id="heart-rate-day-heading">{uk ? "Пульс за день" : "Heart rate by day"}</h3>
              {resolvedFromFallback && (
                <span
                  className={styles.latestFallbackBadge}
                  title={uk
                    ? `За сьогодні даних ще немає, тому автоматично показано останній доступний день (${dayLabel})`
                    : `No data for today yet, automatically showing the latest available day (${dayLabel})`}
                >
                  {uk ? "Останні дані" : "Latest"}
                </span>
              )}
            </div>
            <p>{uk
              ? "Похвилинні виміри протягом обраної доби"
              : "Intraday heart rate readings for the selected day"}</p>
          </div>
        </div>
        <DashboardDatePicker
          selectedDate={displayedDate}
          todayDate={today}
          intlLocale={intlLocale}
          uk={uk}
          onSelectDate={handleSelectDate}
        />
      </div>

      {error && <div className={styles.chartInlineError} role="alert">{error}</div>}

      <div className={styles.signalBody}>
        {loading && !hasLoadedOnce ? (
          <div className={`${styles.chartCanvasPlaceholder} ${styles.shimmerBlock}`} aria-hidden="true" />
        ) : heartRate.sampleCount === 0 ? (
          <div className={styles.chartEmpty}>
            {uk ? `За ${dayLabel} даних пульсу немає` : `No heart rate data for ${dayLabel}`}
          </div>
        ) : (
          <div className={styles.signalContent} key={displayedDate}>
            <dl className={styles.heartRateDayMeta}>
              <div title={uk ? `Середній пульс за всі виміри дня (${heartRate.sampleCount} точок)` : `Mean heart rate across all ${heartRate.sampleCount} samples`}>
                <dt>{uk ? "Середній" : "Mean"}</dt>
                <dd>{heartRate.avgBpm === null ? "—" : `${Math.round(heartRate.avgBpm)} ${bpmUnit}`}</dd>
              </div>
              <div title={uk ? "Максимальний зафіксований пульс за день" : "Peak heart rate recorded on this day"}>
                <dt>{uk ? "Максимальний" : "Maximum"}</dt>
                <dd>{heartRate.maxBpm === null ? "—" : `${Math.round(heartRate.maxBpm)} ${bpmUnit}`}</dd>
              </div>
              <div title={uk ? "Мінімальний зафіксований пульс за день" : "Lowest heart rate recorded on this day"}>
                <dt>{uk ? "Мінімальний" : "Minimum"}</dt>
                <dd>{heartRate.minBpm === null ? "—" : `${Math.round(heartRate.minBpm)} ${bpmUnit}`}</dd>
              </div>
            </dl>
            <div className={styles.chartCanvas}>
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <LineChart data={heartRate.samples} margin={{ top: 10, right: 6, left: 4, bottom: 4 }} accessibilityLayer>
                  <CartesianGrid stroke="var(--line)" strokeDasharray="4 5" vertical={false} />
                  <XAxis
                    dataKey="timestamp"
                    tickFormatter={(value) => formatClock(String(value), intlLocale)}
                    tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
                    tickLine={false}
                    axisLine={{ stroke: "var(--line)" }}
                    minTickGap={28}
                  />
                  <YAxis
                    tick={{ fill: "var(--text-secondary)", fontSize: 12 }}
                    tickLine={false}
                    axisLine={false}
                    width={76}
                    domain={["auto", "auto"]}
                    unit={` ${bpmUnit}`}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    labelFormatter={(label) => formatClock(String(label), intlLocale)}
                    formatter={(value) => [`${value} ${bpmUnit}`, uk ? "Пульс" : "Heart rate"]}
                  />
                  <Line
                    type="monotone"
                    dataKey="bpm"
                    name={uk ? "Пульс" : "Heart rate"}
                    stroke="var(--health-heart)"
                    strokeWidth={2.4}
                    connectNulls
                    dot={{ r: 2, fill: "var(--health-heart)", strokeWidth: 0 }}
                    activeDot={{ r: 4 }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
    </article>
  );
});
