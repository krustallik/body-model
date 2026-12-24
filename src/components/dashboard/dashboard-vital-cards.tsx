"use client";

import { memo, useEffect, useMemo, useState } from "react";
import { BeatingHeartIcon, HeartEcgTrace, SleepMoonIcon } from "@/components/dashboard/dashboard-icons";
import { AnimatedMetricValue } from "@/components/dashboard/dashboard-motion";
import { SleepPhasesBar } from "@/components/dashboard/dashboard-visuals";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { computeDashboardSleepVisual, formatRelativeSyncLabel } from "@/modules/days/dashboard-presentation";
import type { NightlySleepSummaryDto } from "@/modules/days/day.types";
import { formatCalendarDay, formatDateTime, formatDurationMinutes, formatMetric, unitLabel } from "@/modules/days/metric-format";

/**
 * Isolated relative phone-sync timestamp badge.
 * Owns its own 60-second clock tick so updating "12m ago" never re-renders the rest of the Dashboard.
 */
export const SyncTimeBadge = memo(function SyncTimeBadge({
  lastSyncAt,
  intlLocale,
  uk,
  className,
  dotClassName,
}: {
  lastSyncAt: string | null;
  intlLocale: string;
  uk: boolean;
  className?: string;
  dotClassName?: string;
}) {
  const [clockMs, setClockMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!lastSyncAt) return;
    const id = window.setInterval(() => setClockMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [lastSyncAt]);

  const relativeSync = useMemo(
    () => formatRelativeSyncLabel(lastSyncAt, clockMs, uk),
    [clockMs, lastSyncAt, uk],
  );

  return (
    <time
      className={className}
      dateTime={lastSyncAt ?? undefined}
      title={lastSyncAt
        ? (uk
          ? `Остання синхронізація з телефоном: ${formatDateTime(lastSyncAt, intlLocale)}`
          : `Last phone health sync: ${formatDateTime(lastSyncAt, intlLocale)}`)
        : (uk ? "Дані з телефона ще не надходили" : "No health sync received yet")}
    >
      {lastSyncAt === null
        ? (uk ? "Ще не синхронізовано" : "No phone sync yet")
        : (
          <>
            <span className={dotClassName} aria-hidden="true" />
            {uk
              ? `Синхронізовано ${relativeSync ?? formatDateTime(lastSyncAt, intlLocale)}`
              : `Synced ${relativeSync ?? formatDateTime(lastSyncAt, intlLocale)}`}
          </>
        )}
    </time>
  );
});

/**
 * Memoized Sleep card with stable footprint so switching between days with/without sleep
 * never causes vertical layout jumps.
 */
export const DashboardSleepCard = memo(function DashboardSleepCard({
  sleep,
  showSleepPhases,
  intlLocale,
  uk,
  classes,
}: {
  sleep: NightlySleepSummaryDto | null;
  showSleepPhases: boolean;
  intlLocale: string;
  uk: boolean;
  classes: {
    sleepCard: string;
    sleepHeaderRow: string;
    sleepTitleRow: string;
    sleepPrimary: string;
    sleepEfficiencyPill: string;
    sleepStages: string;
    sleepMeta: string;
    sleepEmpty: string;
    sleepFade: string;
    groupTitle: string;
  };
}) {
  const sleepLocale = uk ? "uk" : "en";
  const sleepVisual = useMemo(() => computeDashboardSleepVisual(sleep), [sleep]);

  return (
    <article
      className={classes.sleepCard}
      data-phases={showSleepPhases ? "on" : "off"}
      aria-label={uk ? "Сон" : "Sleep"}
    >
      {sleep ? (
        <div className={classes.sleepFade} key={sleep.sleepDate}>
          <div className={classes.sleepHeaderRow}>
            <div className={classes.sleepTitleRow}>
              <SleepMoonIcon title={uk ? "Сон: тривалість, ефективність та структура фаз за ніч" : "Sleep: duration, efficiency, and nightly sleep stages"} />
              <div className={classes.sleepPrimary}>
                <div title={uk ? "Фактичний сумарний час сну (без періодів пробудження)" : "Actual total sleep duration excluding awake periods"}>
                  <p>{uk ? "Сон" : "Sleep"}</p>
                  <strong>{formatDurationMinutes(sleep.totalSleepMinutes, sleepLocale)}</strong>
                </div>
                <div title={uk ? "Загальний час, проведений у ліжку за ніч" : "Total time spent in bed during the night"}>
                  <p>{uk ? "Час у ліжку" : "Time in bed"}</p>
                  <strong>{formatDurationMinutes(sleep.timeInBedMinutes, sleepLocale)}</strong>
                </div>
              </div>
            </div>
            {sleepVisual.efficiencyPercent !== null && (
              <span
                className={classes.sleepEfficiencyPill}
                title={uk
                  ? `Частка часу в ліжку, проведеного уві сні: ${formatDurationMinutes(sleep.totalSleepMinutes, sleepLocale)} з ${formatDurationMinutes(sleep.timeInBedMinutes, sleepLocale)}`
                  : `Share of time in bed spent asleep: ${formatDurationMinutes(sleep.totalSleepMinutes, sleepLocale)} of ${formatDurationMinutes(sleep.timeInBedMinutes, sleepLocale)}`}
              >
                {uk ? `Сон у ліжку ${sleepVisual.efficiencyPercent}%` : `Asleep ${sleepVisual.efficiencyPercent}%`}
              </span>
            )}
          </div>
          {showSleepPhases && <SleepPhasesBar visual={sleepVisual} uk={uk} />}
          {showSleepPhases && (
            <dl className={classes.sleepStages}>
              <div title={uk ? "Глибокий сон — фаза фізичного відновлення м’язів і тканин" : "Deep sleep — physical recovery and tissue repair"}>
                <dt>{uk ? "Глибокий" : "Deep"}</dt>
                <dd>{formatDurationMinutes(sleep.deepMinutes, sleepLocale)}</dd>
              </div>
              <div title={uk ? "Швидкий (REM) сон — відновлення нервової системи та пам’яті" : "REM sleep — cognitive and nervous system recovery"}>
                <dt>{uk ? "Швидкий" : "REM"}</dt>
                <dd>{formatDurationMinutes(sleep.remMinutes, sleepLocale)}</dd>
              </div>
              <div title={uk ? "Легкий сон: основна частина ночі між глибокими та швидкими фазами" : "Light sleep: most of the night, between the deep and REM stages"}>
                <dt>{uk ? "Легкий" : "Light"}</dt>
                <dd>{formatDurationMinutes(sleepVisual.segments.find(({ key }) => key === "light")?.minutes ?? null, sleepLocale)}</dd>
              </div>
              <div title={uk ? "Сумарний час пробуджень протягом ночі" : "Total awake time during the sleep session"}>
                <dt>{uk ? "Без сну" : "Awake"}</dt>
                <dd>{formatDurationMinutes(sleep.awakeMinutes, sleepLocale)}</dd>
              </div>
            </dl>
          )}
          <span
            className={classes.sleepMeta}
            title={uk ? `Дата ранкового пробудження, до якої віднесено цей сон (${formatCalendarDay(sleep.sleepDate, intlLocale)})` : `Wake-up calendar date attributed to this sleep session (${formatCalendarDay(sleep.sleepDate, intlLocale)})`}
          >
            {`${uk ? "Ніч" : "Night"} · ${formatCalendarDay(sleep.sleepDate, intlLocale)}`}
          </span>
        </div>
      ) : (
        <div className={`${classes.sleepEmpty} ${classes.sleepFade}`} key="sleep-empty">
          <div className={classes.groupTitle}>
            <SleepMoonIcon title={uk ? "Сон: тривалість, ефективність та структура фаз за ніч" : "Sleep: duration, efficiency, and nightly sleep stages"} />
            <p>{uk ? "Сон" : "Sleep"}</p>
          </div>
          <strong>{uk ? "Немає даних про сон" : "No sleep data"}</strong>
        </div>
      )}
    </article>
  );
});

/**
 * Memoized Resting Heart Rate card — skips re-renders whenever the day's RHR reading is unchanged.
 */
export const DashboardHeartRateCard = memo(function DashboardHeartRateCard({
  latestBpm,
  timestamp,
  isViewingToday,
  selectedDate,
  todayDate,
  intlLocale,
  uk,
  classes,
}: {
  latestBpm: number | null;
  timestamp: string | null;
  isViewingToday: boolean;
  selectedDate: string;
  todayDate: string;
  intlLocale: string;
  uk: boolean;
  classes: {
    heartRateCard: string;
    heartRateLead: string;
    heartRateAside: string;
  };
}) {
  return (
    <article className={classes.heartRateCard} aria-label={uk ? "Пульс у спокої" : "Resting Heart Rate"}>
      <div
        className={classes.heartRateLead}
        title={latestBpm !== null
          ? (uk
            ? `Пульс у спокої: ${formatMetric(latestBpm, intlLocale)} уд/хв${timestamp ? ` · зафіксовано ${formatDateTime(timestamp, intlLocale)}` : ""}`
            : `Resting heart rate: ${formatMetric(latestBpm, intlLocale)} bpm${timestamp ? ` · recorded ${formatDateTime(timestamp, intlLocale)}` : ""}`)
          : (uk ? "Немає зафіксованого пульсу у спокої за вибрану дату" : "No resting heart rate recorded for the selected date")}
      >
        <BeatingHeartIcon
          bpm={latestBpm}
          title={latestBpm !== null
            ? (uk
              ? `Ритм анімації серця відповідає ${formatMetric(latestBpm, intlLocale)} уд/хв`
              : `Heart animation cadence synced to ${formatMetric(latestBpm, intlLocale)} bpm`)
            : (uk ? "Пульс у спокої відсутній" : "No resting heart rate reading")}
        />
        <div>
          <p>{uk ? "Пульс у спокої" : "Resting Heart Rate"}</p>
          <strong>
            <AnimatedMetricValue
              value={latestBpm}
              intlLocale={intlLocale}
              suffix={` ${unitLabel("bpm", uk)}`}
              maximumFractionDigits={0}
            />
          </strong>
        </div>
      </div>
      <div className={stylesOrClasses(classes.heartRateAside)}>
        <HeartEcgTrace
          bpm={latestBpm}
          title={latestBpm !== null
            ? (uk
              ? `Ілюстративна пульсова хвиля (${formatMetric(latestBpm, intlLocale)} уд/хв, не медична ЕКГ)`
              : `Illustrative pulse trace (${formatMetric(latestBpm, intlLocale)} bpm, not a medical ECG)`)
            : undefined}
        />
        <span
          title={timestamp
            ? (uk ? `Час останнього виміру: ${formatDateTime(timestamp, intlLocale)}` : `Recorded at: ${formatDateTime(timestamp, intlLocale)}`)
            : (uk ? "Запис пульсу відсутній" : "No reading available")}
        >
          {latestBpm === null
            ? (uk ? "Немає даних" : "No data")
            : !isViewingToday
              ? formatCalendarDay(selectedDate, intlLocale)
              : timestamp && instantToLocalDateTime(new Date(timestamp), DEFAULT_TIME_ZONE).date === todayDate
                ? (uk ? "Сьогодні" : "Today")
                : (uk ? "Останнє значення" : "Latest")}
        </span>
      </div>
    </article>
  );
});

function stylesOrClasses(value: string): string {
  return value;
}
