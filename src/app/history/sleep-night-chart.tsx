"use client";

import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { DashboardDatePicker } from "@/components/dashboard/dashboard-date-picker";
import { SleepMoonIcon } from "@/components/dashboard/dashboard-icons";
import { useI18n } from "@/i18n/i18n-provider";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import type { NightlySleepSummaryDto } from "@/modules/days/day.types";
import { formatCalendarDay, formatDurationMinutes } from "@/modules/days/metric-format";
import styles from "./history.module.css";

const PHASES = [
  { state: "awake", labelUk: "Без сну", labelEn: "Awake", descUk: "Періоди пробуджень протягом ночі", descEn: "Awake periods during the night", color: "#d4a017" },
  { state: "rem", labelUk: "Швидкий", labelEn: "REM", descUk: "Відновлення нервової системи та пам’яті", descEn: "Cognitive and nervous system recovery", color: "#7b6cc9" },
  { state: "core", labelUk: "Легкий", labelEn: "Light", descUk: "Базовий поверхневий сон", descEn: "Core light sleep", color: "#4d8fd9" },
  { state: "deep", labelUk: "Глибокий", labelEn: "Deep", descUk: "Фізичне відновлення м’язів і тканин", descEn: "Physical recovery and tissue repair", color: "#1f5fbf" },
] as const;

function localToday(): string {
  return todayInCalendarTimeZone();
}

function formatClockAtOffset(iso: string, offsetMinutes: number | null): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const shifted = new Date(ms + (offsetMinutes ?? 0) * 60_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

export const SleepNightChart = memo(function SleepNightChart({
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
  const [sleep, setSleep] = useState<NightlySleepSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const query = new URLSearchParams({ date });
    if (allowFallback) query.set("fallback", "latest");

    fetch(`/api/v1/sleep?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(uk ? `Помилка запиту (${response.status})` : `Request failed (${response.status})`);
        }
        const body = await response.json() as {
          date?: string;
          sleep: NightlySleepSummaryDto | null;
          resolvedFromFallback?: boolean;
        };
        if (!active) return;
        setSleep(body.sleep);
        setResolvedDate(body.date ?? date);
        setResolvedFromFallback(Boolean(body.resolvedFromFallback));
        setError(null);
        setHasLoadedOnce(true);
      })
      .catch((loadError: unknown) => {
        if (!active || controller.signal.aborted) return;
        setSleep(null);
        setResolvedDate(date);
        setResolvedFromFallback(false);
        setError(loadError instanceof Error
          ? loadError.message
          : (uk ? "Не вдалося завантажити сон" : "Could not load sleep"));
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
  const dayLabel = formatCalendarDay(displayedDate, intlLocale);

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

  const chartSegments = useMemo(() => {
    if (!sleep) return [];
    return sleep.segments.filter((segment) => (
      segment.state === "awake"
      || segment.state === "rem"
      || segment.state === "core"
      || segment.state === "deep"
    ));
  }, [sleep]);

  const chartWindow = useMemo(() => {
    if (!sleep || chartSegments.length === 0) return null;
    const startMs = Math.min(...chartSegments.map((segment) => Date.parse(segment.startAt)));
    const endMs = Math.max(...chartSegments.map((segment) => Date.parse(segment.endAt)));
    return { startMs, endMs, spanMs: Math.max(endMs - startMs, 1) };
  }, [chartSegments, sleep]);

  const tickLabels = useMemo(() => {
    if (!chartWindow || !sleep) return [];
    const ticks: string[] = [];
    const step = Math.max(Math.round(chartWindow.spanMs / 4), 30 * 60_000);
    for (let ms = chartWindow.startMs; ms <= chartWindow.endMs; ms += step) {
      ticks.push(formatClockAtOffset(new Date(ms).toISOString(), sleep.wakeOffsetMinutes));
    }
    return ticks;
  }, [chartWindow, sleep]);

  const efficiencyPct = sleep && sleep.timeInBedMinutes > 0
    ? Math.min(100, Math.max(0, Math.round((sleep.totalSleepMinutes / sleep.timeInBedMinutes) * 100)))
    : null;

  return (
    <article
      className={`${styles.chartCard} ${styles.heartRateDayCard}`}
      data-updating={loading && hasLoadedOnce ? "true" : undefined}
      aria-labelledby="sleep-night-heading"
      aria-busy={loading}
    >
      <div className={styles.heartRateDayHeader}>
        <div className={styles.chartHeadingRow}>
          <SleepMoonIcon title={uk ? `Фази сну за ніч ${dayLabel}` : `Sleep stages for ${dayLabel}`} />
          <div className={styles.chartHeading}>
            <div className={styles.signalTitleRow}>
              <h3 id="sleep-night-heading">{uk ? "Фази сну" : "Sleep stages"}</h3>
              {resolvedFromFallback && (
                <span
                  className={styles.latestFallbackBadge}
                  title={uk
                    ? `За сьогодні даних сну ще немає, тому автоматично показано останню доступну ніч (${dayLabel})`
                    : `No sleep data for today yet, automatically showing the latest available night (${dayLabel})`}
                >
                  {uk ? "Останні дані" : "Latest"}
                </span>
              )}
            </div>
            <p>{uk
              ? "Гіпнограма обраної ночі (за датою пробудження)"
              : "Hypnogram for the selected night (wake date)"}</p>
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
        ) : !sleep || chartSegments.length === 0 || !chartWindow ? (
          <div className={styles.chartEmpty}>
            {uk ? `За ніч ${dayLabel} даних сну немає` : `No sleep data for ${dayLabel}`}
          </div>
        ) : (
          <div className={styles.signalContent} key={sleep.sleepDate}>
            <dl className={styles.heartRateDayMeta}>
              <div title={uk ? "Фактичний час сну без урахування пробуджень" : "Actual sleep duration excluding awake periods"}>
                <dt>{uk ? "Час у сні" : "Time asleep"}</dt>
                <dd>{formatDurationMinutes(sleep.totalSleepMinutes, uk ? "uk" : "en")}</dd>
              </div>
              <div title={uk ? "Загальний час у ліжку за ніч" : "Total time spent in bed"}>
                <dt>{uk ? "Час у ліжку" : "Time in bed"}</dt>
                <dd>
                  {formatDurationMinutes(sleep.timeInBedMinutes, uk ? "uk" : "en")}
                  {efficiencyPct !== null && (
                    <span
                      className={styles.inlineEffBadge}
                      title={uk
                        ? `Частка часу в ліжку, проведеного уві сні: ${efficiencyPct}%`
                        : `Share of time in bed spent asleep: ${efficiencyPct}%`}
                    >
                      {efficiencyPct}%
                    </span>
                  )}
                </dd>
              </div>
              {([
                { state: "awake" as const, minutes: sleep.awakeMinutes },
                { state: "core" as const, minutes: sleep.coreMinutes },
                { state: "deep" as const, minutes: sleep.deepMinutes },
                { state: "rem" as const, minutes: sleep.remMinutes },
              ]).map(({ state, minutes }) => {
                const phase = PHASES.find((item) => item.state === state)!;
                return (
                  <div key={state} title={uk ? `${phase.labelUk}: ${phase.descUk}` : `${phase.labelEn}: ${phase.descEn}`}>
                    <dt>{uk ? phase.labelUk : phase.labelEn}</dt>
                    <dd style={{ color: phase.color }}>
                      {formatDurationMinutes(minutes, uk ? "uk" : "en")}
                    </dd>
                  </div>
                );
              })}
            </dl>

            <div className={styles.sleepHypnogram} role="img" aria-label={uk ? "Графік фаз сну" : "Sleep stage chart"}>
              <div className={styles.sleepHypnogramLabels}>
                {PHASES.map((phase) => (
                  <span key={phase.state} title={uk ? phase.descUk : phase.descEn}>{uk ? phase.labelUk : phase.labelEn}</span>
                ))}
              </div>
              <div className={styles.sleepHypnogramTrack}>
                {PHASES.map((phase, rowIndex) => (
                  <div key={phase.state} className={styles.sleepHypnogramRow}>
                    {chartSegments
                      .filter((segment) => segment.state === phase.state)
                      .map((segment) => {
                        const start = Date.parse(segment.startAt);
                        const end = Date.parse(segment.endAt);
                        const left = ((start - chartWindow.startMs) / chartWindow.spanMs) * 100;
                        const width = ((end - start) / chartWindow.spanMs) * 100;
                        return (
                          <span
                            key={`${segment.startAt}-${segment.state}-${rowIndex}`}
                            className={styles.sleepHypnogramBlock}
                            style={{
                              left: `${left}%`,
                              width: `${Math.max(width, 0.35)}%`,
                              background: phase.color,
                            }}
                            title={`${uk ? phase.labelUk : phase.labelEn} · ${formatClockAtOffset(segment.startAt, sleep.wakeOffsetMinutes)}–${formatClockAtOffset(segment.endAt, sleep.wakeOffsetMinutes)}`}
                          />
                        );
                      })}
                  </div>
                ))}
                {sleep.segments.some((segment) => segment.state === "inBed") && (
                  <div className={styles.sleepInBedBand} aria-hidden="true">
                    {sleep.segments
                      .filter((segment) => segment.state === "inBed")
                      .map((segment) => {
                        const start = Date.parse(segment.startAt);
                        const end = Date.parse(segment.endAt);
                        const left = ((start - chartWindow.startMs) / chartWindow.spanMs) * 100;
                        const width = ((end - start) / chartWindow.spanMs) * 100;
                        return (
                          <span
                            key={`inbed-${segment.startAt}`}
                            style={{ left: `${left}%`, width: `${Math.max(width, 0.35)}%` }}
                          />
                        );
                      })}
                  </div>
                )}
              </div>
              <div className={styles.sleepHypnogramTicks}>
                {tickLabels.map((label) => <span key={label}>{label}</span>)}
              </div>
              <p className={styles.sleepHypnogramNote}>
                {uk
                  ? `Вікно сну: ${formatClockAtOffset(sleep.sleepStartAt, sleep.wakeOffsetMinutes)} → ${formatClockAtOffset(sleep.sleepEndAt, sleep.wakeOffsetMinutes)}`
                  : `Sleep window: ${formatClockAtOffset(sleep.sleepStartAt, sleep.wakeOffsetMinutes)} → ${formatClockAtOffset(sleep.sleepEndAt, sleep.wakeOffsetMinutes)}`}
              </p>
            </div>
          </div>
        )}
      </div>
    </article>
  );
});
