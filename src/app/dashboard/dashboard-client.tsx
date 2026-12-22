"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { DemoDataBadge } from "@/components/demo-data-badge";
import { useI18n } from "@/i18n/i18n-provider";
import type { DailyMetricField } from "@/modules/days/day.types";
import type { DashboardDto } from "@/modules/days/dashboard.types";
import { dashboardRecentRows, dashboardTrainingMetricCaption } from "@/modules/days/dashboard-presentation";
import { calibrateSeriesToInBody, latestCalibratedSeriesValue } from "@/modules/body-composition/inbody-calibrated-trend";
import { emptyTrainingDayFact } from "@/modules/days/training-day-fact-empty";
import type { TrainingDayEventFact } from "@/modules/days/training-day-fact";
import type { StrengthSessionSummaryDto } from "@/modules/training/training.types";
import type { WorkIntervalDto } from "@/modules/work-intervals/work-interval.types";
import { OCCUPATIONAL_CATEGORIES, type OccupationalCategory } from "@/model/occupational-activity";
import { displayWorkoutType } from "@/modules/days/day-workout-presentation";
import { matchStatusLabel, trainingSessionTitle } from "@/app/training/training-labels";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { DEFAULT_TIME_ZONE, instantToLocalDateTime } from "@/model/time-zone";
import { formatDateTime, formatDurationMinutes, formatMetric } from "@/modules/days/metric-format";
import { WorkActivityDialog } from "@/app/history/work-activity-dialog";
import { TrainingFinishPublicationNotice } from "@/app/training/training-finish-publication-notice";
import { StopGarminWaitAction } from "@/components/training/stop-garmin-wait-action";
import styles from "./dashboard.module.css";

function localToday(): string {
  return todayInCalendarTimeZone();
}

function emptyDashboard(): DashboardDto {
  return {
    today: null,
    todayTrainingDay: emptyTrainingDayFact(localToday()),
    recentDays: [],
    recentTrainingDays: [],
    hasToday: false,
    lastSync: { at: null, status: null },
    restingHeartRate: { latestBpm: null, timestamp: null },
    sleep: null,
  };
}

async function loadDashboard(uk: boolean): Promise<DashboardDto> {
  const response = await fetch(`/api/v1/dashboard?date=${localToday()}`, { cache: "no-store" });
  if (!response.ok) throw new Error(uk ? `Не вдалося завантажити огляд (${response.status})` : `Could not load dashboard (${response.status})`);
  return response.json() as Promise<DashboardDto>;
}

type ActiveSessionPreview = { id: number; programName: string | null; webStartedAt: string | null; exerciseCount: number };

function workCategoryCopy(category: string, uk: boolean): string {
  if (!Object.hasOwn(OCCUPATIONAL_CATEGORIES, category)) return uk ? "Робоча активність" : "Work activity";
  if (!uk) return OCCUPATIONAL_CATEGORIES[category as OccupationalCategory].label;
  const labels: Record<OccupationalCategory, string> = {
    standingLight: "Дуже легка стояча",
    manualLight: "Легка ручна",
    standingLightModerate: "Активна легка",
    manualModerate: "Помірна ручна",
  };
  return labels[category as OccupationalCategory];
}

function eventTime(instant: string | null, locale: string, uk = false): string {
  if (instant === null) return uk ? "Час не записано" : "Time unavailable";
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(new Date(instant));
}

function workSourceCopy(source: TrainingDayEventFact["source"], uk: boolean, watchEnabled: boolean): string {
  if (source === "matched" && watchEnabled) return uk ? "Garmin і щоденник тренування" : "Garmin and training diary";
  if (source === "matched") return uk ? "Щоденник тренування" : "Training diary";
  if (source === "diary") return uk ? "Щоденник тренування" : "Training diary";
  return uk ? "Запис активності" : "Activity record";
}

export function DashboardClient({ demoMode = false }: { demoMode?: boolean } = {}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const metricCards: Array<{ key: DailyMetricField | "totalWorkoutMinutes"; label: string; unit?: string }> = [
    { key: "weightKg", label: uk ? "Вага" : "Weight", unit: "kg" },
    { key: "bodyFatPercent", label: uk ? "Жирова маса · InBody" : "Body fat · InBody", unit: "%" },
    { key: "caloriesKcal", label: uk ? "Калорії" : "Calories", unit: "kcal" },
    { key: "proteinG", label: uk ? "Білки" : "Protein", unit: "g" },
    { key: "fatG", label: uk ? "Жири" : "Fat", unit: "g" },
    { key: "carbsG", label: uk ? "Вуглеводи" : "Carbs", unit: "g" },
    { key: "steps", label: uk ? "Кроки" : "Steps" },
    { key: "averageWalkingSpeedKmh", label: uk ? "Середня швидкість ходьби" : "Average Walking Speed", unit: "km/h" },
    { key: "totalWorkoutMinutes", label: uk ? "Тренування" : "Training", unit: "min" },
  ];
  const metricGroups: Array<{
    key: string;
    label: string;
    metricKeys: Set<DailyMetricField | "totalWorkoutMinutes">;
  }> = [
    {
      key: "body",
      label: uk ? "Тіло" : "Body",
      metricKeys: new Set(["weightKg", "bodyFatPercent"]),
    },
    {
      key: "nutrition",
      label: uk ? "Харчування" : "Nutrition",
      metricKeys: new Set(["caloriesKcal", "proteinG", "fatG", "carbsG"]),
    },
    {
      key: "movement",
      label: uk ? "Рух і тренування" : "Movement & training",
      metricKeys: new Set(["steps", "averageWalkingSpeedKmh", "totalWorkoutMinutes"]),
    },
  ];
  const groupedMetrics = metricGroups.map((group) => ({
    ...group,
    metrics: metricCards.filter(({ key }) => group.metricKeys.has(key)),
  }));
  const [dashboard, setDashboard] = useState<DashboardDto>(emptyDashboard);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveSessionPreview | null>(null);
  const [activeSessionLoading, setActiveSessionLoading] = useState(() => !demoMode);
  const [activeSessionError, setActiveSessionError] = useState(false);
  const [attentionSessions, setAttentionSessions] = useState<StrengthSessionSummaryDto[]>([]);
  const [attentionCount, setAttentionCount] = useState(0);
  const [attentionLoading, setAttentionLoading] = useState(() => !demoMode);
  const [attentionError, setAttentionError] = useState(false);
  // Body fat from the InBody calibration (same rule as the history chart's "model from InBody" line).
  // Models complete through yesterday rather than today, so we display the latest available day on or before today.
  const [inbodyBodyFatLatest, setInbodyBodyFatLatest] = useState<number | null>(null);

  useEffect(() => {
    if (demoMode) return;
    const controller = new AbortController();
    const today = todayInCalendarTimeZone();
    (async () => {
      const measurementsResponse = await fetch("/api/v1/profile/body-composition-reference-measurements", { cache: "no-store", signal: controller.signal });
      if (!measurementsResponse.ok) return null;
      const measurementsBody = await measurementsResponse.json() as { measurements?: Array<{ measuredOn: string; bodyFatPercent: number }> };
      const anchors = (measurementsBody.measurements ?? [])
        .filter(({ measuredOn }) => measuredOn <= today)
        .map(({ measuredOn, bodyFatPercent }) => ({ measuredOn, value: bodyFatPercent }));
      if (anchors.length === 0) return null;
      // The latest modeled day falls in the latest InBody segment, whose baseline sits within a few days of that report.
      const lastAnchor = anchors.reduce((latest, anchor) => (anchor.measuredOn > latest.measuredOn ? anchor : latest), anchors[0]);
      const from = new Date(Date.parse(`${lastAnchor.measuredOn}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
      const modelResponse = await fetch(`/api/v1/model/history?${new URLSearchParams({ from, to: today, includePending: "true" })}`, { cache: "no-store", signal: controller.signal });
      if (!modelResponse.ok) return lastAnchor.measuredOn === today ? Math.round(lastAnchor.value * 10) / 10 : null;
      const modelBody = await modelResponse.json() as { days?: Array<{ date: string; fatMassKg: number | null; endWeightKg: number | null }> };
      const observations = (modelBody.days ?? []).map((day) => ({
        date: day.date,
        value: day.fatMassKg !== null && day.endWeightKg !== null && day.endWeightKg > 0 ? (day.fatMassKg / day.endWeightKg) * 100 : null,
      }));
      const calibrated = calibrateSeriesToInBody({ anchors, observations });
      const latest = latestCalibratedSeriesValue(calibrated, today);
      if (latest !== null) return Math.round(latest.value * 10) / 10;
      return lastAnchor.measuredOn === today ? Math.round(lastAnchor.value * 10) / 10 : null;
    })()
      .then((value) => { if (!controller.signal.aborted) setInbodyBodyFatLatest(value); })
      .catch(() => { if (!controller.signal.aborted) setInbodyBodyFatLatest(null); });
    return () => controller.abort();
  }, [demoMode]);
  const [resolvingAttentionId, setResolvingAttentionId] = useState<number | null>(null);
  const [workIntervals, setWorkIntervals] = useState<WorkIntervalDto[]>([]);
  const [workLoading, setWorkLoading] = useState(true);
  const [workError, setWorkError] = useState(false);
  const [workDialogOpen, setWorkDialogOpen] = useState(false);
  const workRequestSequence = useRef(0);
  const restingHeartRate = dashboard.restingHeartRate;
  const sleep = dashboard.sleep;
  const showWatch = dashboard.healthSyncPreferences?.watchForStrengthTraining ?? true;
  const showBodyFat = dashboard.healthSyncPreferences?.bodyFatTracking ?? true;
  const showSleep = dashboard.healthSyncPreferences?.sleepDuration ?? true;
  const showSleepPhases = dashboard.healthSyncPreferences?.sleepPhases ?? true;
  const showRestingHeartRate = dashboard.healthSyncPreferences?.restingHeartRate ?? true;
  const sleepLocale = uk ? "uk" : "en";
  const recentRows = dashboardRecentRows(dashboard);
  const hasRecentHealthOrTraining = dashboard.recentDays.length > 0
    || dashboard.recentTrainingDays.some((fact) => fact.eventCount > 0);

  const refreshWorkIntervals = useCallback(async (signal?: AbortSignal) => {
    if (signal?.aborted) return;
    const requestSequence = ++workRequestSequence.current;
    setWorkLoading(true);
    try {
      const response = await fetch(`/api/v1/work-intervals?date=${encodeURIComponent(localToday())}`, {
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new Error("work_activity_unavailable");
      const body = await response.json() as { intervals: WorkIntervalDto[] };
      if (!signal?.aborted && requestSequence === workRequestSequence.current) {
        setWorkError(false);
        setWorkIntervals(body.intervals);
      }
    } catch {
      if (!signal?.aborted && requestSequence === workRequestSequence.current) setWorkError(true);
    } finally {
      if (!signal?.aborted && requestSequence === workRequestSequence.current) setWorkLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const workRequestSequenceAtStart = ++workRequestSequence.current;
    loadDashboard(uk)
      .then((result) => {
        if (active) setDashboard(result);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : uk ? "Не вдалося завантажити огляд" : "Could not load dashboard");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    if (!demoMode) {
      void fetch("/api/v1/training/sessions/active", { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("active_session_unavailable");
          const body = await response.json() as { session: { id: number; programName: string | null; webStartedAt: string | null; exercises: unknown[] } | null };
          if (active) {
            setActiveSessionError(false);
            setActiveSession(body.session ? {
              id: body.session.id,
              programName: body.session.programName,
              webStartedAt: body.session.webStartedAt,
              exerciseCount: body.session.exercises.length,
            } : null);
          }
        })
        .catch(() => { if (active && !controller.signal.aborted) setActiveSessionError(true); })
        .finally(() => { if (active) setActiveSessionLoading(false); });
      void fetch("/api/v1/training/sessions/match-attention?limit=3&offset=0", { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("match_attention_unavailable");
          const body = await response.json() as { sessions: StrengthSessionSummaryDto[]; totalCount: number };
          if (active) {
            setAttentionError(false);
            setAttentionSessions(body.sessions);
            setAttentionCount(body.totalCount);
          }
        })
        .catch(() => { if (active && !controller.signal.aborted) setAttentionError(true); })
        .finally(() => { if (active) setAttentionLoading(false); });
    }
    void fetch(`/api/v1/work-intervals?date=${encodeURIComponent(localToday())}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("work_activity_unavailable");
        const body = await response.json() as { intervals: WorkIntervalDto[] };
        if (active && workRequestSequenceAtStart === workRequestSequence.current) {
          setWorkError(false);
          setWorkIntervals(body.intervals);
        }
      })
      .catch(() => { if (active && !controller.signal.aborted && workRequestSequenceAtStart === workRequestSequence.current) setWorkError(true); })
      .finally(() => { if (active && workRequestSequenceAtStart === workRequestSequence.current) setWorkLoading(false); });
    return () => {
      active = false;
      controller.abort();
    };
  }, [demoMode, refreshWorkIntervals, uk]);

  const todayTrainingDay = dashboard.recentTrainingDays.find((fact) => fact.date === localToday())
    ?? dashboard.todayTrainingDay;
  const showMatchPriority = !demoMode && !attentionLoading && !attentionError && attentionCount > 0;
  const showActiveSessionPriority = !demoMode && !activeSessionLoading && !activeSessionError && Boolean(activeSession);

  const matchAttentionCard = (
    <section className={`${styles.priorityCard} ${styles.matchAttentionCard}`} aria-label={uk ? "Увага до зіставлення" : "Match attention"}>
      <div className={styles.priorityCardHeader}>
        <div><p className={styles.eyebrow}>{uk ? "Потрібна увага" : "Needs attention"}</p><h2>{uk ? "Увага до зіставлення" : "Match attention"}</h2></div>
        {!attentionLoading && !attentionError && <span className={styles.priorityCount}>{attentionCount}</span>}
      </div>
      <ul className={styles.priorityList}>{attentionSessions.map((session) => <li key={session.id}>
        <div><span>{trainingSessionTitle(session.programName, uk)}</span><b>{matchStatusLabel(session.matchStatus, uk)}</b></div>
        {session.matchStatus === "PENDING" && <StopGarminWaitAction
          sessionId={session.id}
          uk={uk}
          className={styles.priorityAction}
          disabled={resolvingAttentionId !== null}
          busy={resolvingAttentionId === session.id}
          onBusyChange={setResolvingAttentionId}
          onResolved={() => {
            setAttentionSessions((current) => current.filter((item) => item.id !== session.id));
            setAttentionCount((current) => Math.max(0, current - 1));
          }}
        />}
      </li>)}</ul>
      <Link className={styles.priorityLink} href="/training?attentionPage=1">{uk ? `Переглянути всі (${attentionCount})` : `Review all (${attentionCount})`}</Link>
    </section>
  );
  const activeSessionCard = (
    <section className={`${styles.priorityCard} ${styles.activeSessionCard}`} aria-label={uk ? "Активна сесія" : "Active session"}>
      <div className={styles.priorityCardHeader}><div><p className={styles.eyebrow}>{uk ? "Тренування" : "Training"}</p><h2>{uk ? "Активна сесія" : "Active workout"}</h2></div></div>
      {activeSession ? <>
            <strong className={styles.activeSessionName}>{trainingSessionTitle(activeSession.programName, uk)}</strong>
            <p>{uk ? `${activeSession.exerciseCount} вправ · розпочато ${formatDateTime(activeSession.webStartedAt, intlLocale)}` : `${activeSession.exerciseCount} exercises · started ${formatDateTime(activeSession.webStartedAt, intlLocale)}`}</p>
            <Link className={styles.priorityLink} href={`/training/sessions/${activeSession.id}?returnTo=${encodeURIComponent("/dashboard")}`}>{uk ? "Продовжити тренування" : "Resume workout"}</Link>
          </> : null}
    </section>
  );

  return (
    <main className={styles.page} data-priority={!demoMode && (activeSession || attentionCount > 0) ? "present" : "empty"}>
      <a className={styles.skipLink} href="#daily-overview">{uk ? "Перейти до показників дня" : "Skip to today’s measurements"}</a>
      <header className={styles.topbar}>
        <LinkBrand uk={uk} />
        <AppNav active="dashboard" />
      </header>
      <TrainingFinishPublicationNotice />

      <section className={styles.hero}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Поточний огляд" : "Daily record"}<DemoDataBadge active={demoMode} /></p>
          <h1>{uk ? "Ваш день у цифрах" : "Your daily snapshot"}</h1>
          <p>{uk ? "Огляд сьогоднішніх показників здоров’я та тренувань за останні сім днів." : "A clear view of today’s health data and training events over the last seven days."}</p>
        </div>
        <div className={styles.heroAside}>
          <time className={styles.heroDate} dateTime={localToday()}>{localToday()}</time>
        </div>
      </section>

      {!demoMode && attentionError && <div className={styles.errorBanner} role="alert">{uk ? "Не вдалося перевірити зіставлення." : "Could not check workout matches."}</div>}
      {!demoMode && activeSessionError && <div className={styles.errorBanner} role="alert">{uk ? "Не вдалося перевірити активну сесію." : "Could not check the active workout."}</div>}
      {showMatchPriority && showWatch && matchAttentionCard}
      {showActiveSessionPriority && activeSessionCard}

      {error && <div className={styles.errorBanner} role="alert">{error}</div>}

      <section className={styles.metricLedger} id="daily-overview" tabIndex={-1} aria-busy={loading}>
        <div className={styles.ledgerHeading}>
          <div>
            <p className={styles.eyebrow}>{uk ? "Запис за день" : "Today’s record"}</p>
            <h2>{uk ? "Показники" : "Measurements"}</h2>
          </div>
          <div className={styles.ledgerMeta}>
            <span>{uk ? "Дані здоров’я та активності" : "Health and activity data"}</span>
            {dashboard.healthSyncPreferences?.healthSyncEnabled && (
              <time dateTime={dashboard.lastSync.at ?? undefined}>
                {dashboard.lastSync.at === null
                  ? (uk ? "Синхронізація з телефоном ще не відбувалася" : "No phone sync yet")
                  : (uk ? `Остання синхронізація з телефоном: ${formatDateTime(dashboard.lastSync.at, intlLocale)}` : `Last phone sync: ${formatDateTime(dashboard.lastSync.at, intlLocale)}`)}
              </time>
            )}
          </div>
        </div>
        <div className={styles.metricGroups} role="group" aria-label={uk ? "Денні показники" : "Daily measurements"}>
          {groupedMetrics.map(({ key: groupKey, label: groupLabel, metrics }) => (
            <section className={styles.metricGroup} key={groupKey} aria-label={groupLabel} data-group={groupKey}>
              <h3>{groupLabel}</h3>
              <dl className={styles.metricRows}>
                {metrics.filter(({ key }) => showBodyFat || key !== "bodyFatPercent").map(({ key, label, unit }) => {
                  const value = key === "totalWorkoutMinutes"
                    ? (dashboard.todayTrainingDay
                      ? dashboard.todayTrainingDay.durationMinutes
                      : dashboard.today?.totalWorkoutMinutes ?? 0)
                    : key === "bodyFatPercent"
                      ? inbodyBodyFatLatest
                      : key === "averageWalkingSpeedKmh"
                        ? (dashboard.today?.averageWalkingSpeedKmh ?? dashboard.walkingSpeedFallbackKmh ?? null)
                        : dashboard.today?.[key] ?? null;
                  return (
                    <div className={styles.metricRow} key={key}>
                      <dt>{label}</dt>
                      <dd
                        className={styles.metricReading}
                        data-primary-metric={key === "weightKg" || key === "caloriesKcal" || key === "steps" ? key : undefined}
                      >
                        <strong>{key === "walkingDistanceKm" && dashboard.today?.walkingDistanceEstimated ? "≈ " : ""}{formatMetric(value, intlLocale)}</strong>
                        <span>{key === "totalWorkoutMinutes"
                          ? dashboardTrainingMetricCaption(dashboard.todayTrainingDay, uk)
                          : value === null ? (key === "bodyFatPercent" ? (uk ? "Немає InBody" : "No InBody") : (uk ? "Немає даних" : "No data")) : key === "walkingDistanceKm" && dashboard.today?.walkingDistanceEstimated ? (uk ? "км · оцінка за кроками" : "km · estimated from steps") : key === "caloriesKcal" && dashboard.today?.nutritionSource === "diary" ? (uk ? "kcal · щоденник" : "kcal · diary") : unit ?? (uk ? "сьогодні" : "today")}</span>
                      </dd>
                    </div>
                  );
                })}
              </dl>
              {groupKey === "movement" && (
                <div className={styles.todayActivity}>
                  <h4>{uk ? "Сьогоднішні тренування" : "Today’s workouts"}</h4>
                  {todayTrainingDay.events.length > 0 ? todayTrainingDay.events.map((event) => (
                    <details className={styles.todayWorkout} key={event.eventId}>
                      <summary>
                        <span>{displayWorkoutType({ type: event.type, canonicalType: null })}</span>
                        {event.occurrenceAt === null
                          ? <span>{eventTime(null, intlLocale, uk)}</span>
                          : <time dateTime={event.occurrenceAt}>{eventTime(event.occurrenceAt, intlLocale, uk)}</time>}
                      </summary>
                      <dl>
                        <div><dt>{uk ? "Джерело" : "Source"}</dt><dd>{workSourceCopy(event.source, uk, showWatch)}</dd></div>
                        <div><dt>{uk ? "Тривалість" : "Duration"}</dt><dd>{event.durationMinutes === null ? (uk ? "Невідома" : "Unknown") : `${formatMetric(event.durationMinutes, intlLocale)} ${uk ? "хв" : "min"}`}</dd></div>
                        <div><dt>{uk ? "Активна енергія" : "Active energy"}</dt><dd>{event.activeEnergyKcal === null ? "—" : `${formatMetric(event.activeEnergyKcal, intlLocale)} kcal`}</dd></div>
                        {event.diarySessionId !== null && <div><dt>{uk ? "Запис" : "Diary"}</dt><dd><Link href={`/training/sessions/${event.diarySessionId}?returnTo=${encodeURIComponent("/dashboard")}`}>{uk ? "Відкрити деталі" : "Open details"}</Link></dd></div>}
                      </dl>
                    </details>
                  )) : todayTrainingDay.hiddenEventCount > 0
                    ? <p>{uk ? `Є ${todayTrainingDay.hiddenEventCount} прихованих подій тренування.` : `${todayTrainingDay.hiddenEventCount} workout events are hidden.`}</p>
                    : <p>{uk ? "Тренувань за сьогодні ще немає." : "No workouts recorded today."}</p>}
                  <h4>{uk ? "Робоча активність" : "Work activity"}</h4>
                  {workLoading ? <p role="status">{uk ? "Завантажуємо інтервали…" : "Loading work intervals…"}</p>
                    : workError ? <p role="alert">{uk ? "Не вдалося завантажити робочу активність." : "Could not load work activity."}</p>
                      : workIntervals.length > 0 ? <ul className={styles.workIntervalList}>{workIntervals.map((interval) => <li key={interval.id}><span>{interval.startTime}–{interval.endTime}</span><b>{workCategoryCopy(interval.category, uk)}</b></li>)}</ul>
                        : <p>{uk ? "Робочі інтервали за сьогодні не записані." : "No work intervals recorded today."}</p>}
                  {!demoMode && <button className={styles.workActivityButton} type="button" onClick={() => setWorkDialogOpen(true)}>
                    {uk ? "Додати або змінити робочий проміжок" : "Add or edit work interval"}
                  </button>}
                </div>
              )}
            </section>
          ))}
          {showSleep && <article className={styles.sleepCard} aria-label={uk ? "Сон" : "Sleep"}>
            {sleep ? (
              <>
                <div className={styles.sleepPrimary}>
                  <div>
                    <p>{uk ? "Сон" : "Sleep"}</p>
                    <strong>{formatDurationMinutes(sleep.totalSleepMinutes, sleepLocale)}</strong>
                  </div>
                  <div>
                    <p>{uk ? "Час у ліжку" : "Time in bed"}</p>
                    <strong>{formatDurationMinutes(sleep.timeInBedMinutes, sleepLocale)}</strong>
                  </div>
                </div>
                {showSleepPhases && <dl className={styles.sleepStages}>
                  <div>
                    <dt>{uk ? "Глибокий" : "Deep"}</dt>
                    <dd>{formatDurationMinutes(sleep.deepMinutes, sleepLocale)}</dd>
                  </div>
                  <div>
                    <dt>{uk ? "Швидкий" : "REM"}</dt>
                    <dd>{formatDurationMinutes(sleep.remMinutes, sleepLocale)}</dd>
                  </div>
                  <div>
                    <dt>{uk ? "Без сну" : "Awake"}</dt>
                    <dd>{formatDurationMinutes(sleep.awakeMinutes, sleepLocale)}</dd>
                  </div>
                </dl>}
                <span className={styles.sleepMeta}>
                  {uk ? `Ніч · ${sleep.sleepDate}` : `Night · ${sleep.sleepDate}`}
                </span>
              </>
            ) : (
              <div className={styles.sleepEmpty}>
                <p>{uk ? "Сон" : "Sleep"}</p>
                <strong>{uk ? "Немає даних про сон" : "No sleep data"}</strong>
              </div>
            )}
          </article>}
          {showRestingHeartRate && <article className={styles.heartRateCard} aria-label={uk ? "Пульс у спокої" : "Resting Heart Rate"}>
            <div><p>{uk ? "Пульс у спокої" : "Resting Heart Rate"}</p><strong>{formatMetric(restingHeartRate.latestBpm, intlLocale)}{restingHeartRate.latestBpm === null ? "" : " bpm"}</strong></div>
            <span>{restingHeartRate.timestamp ? (instantToLocalDateTime(new Date(restingHeartRate.timestamp), DEFAULT_TIME_ZONE).date === localToday() ? (uk ? "Сьогодні" : "Today") : (uk ? "Останнє значення" : "Latest")) : (uk ? "Немає даних" : "No data")}</span>
          </article>}
        </div>
      </section>

      <section className={styles.lowerGrid}>
        <article className={styles.historyCard}>
          <div className={styles.sectionHeading}>
            <div>
              <p className={styles.eyebrow}>{uk ? "Останні записи" : "Recent records"}</p>
              <h2>{uk ? "Останні 7 днів" : "Last 7 days"}</h2>
            </div>
          </div>
          {!hasRecentHealthOrTraining ? (
            <div className={styles.emptyHistory}>{uk ? "Останніх денних показників немає." : "No recent daily metrics."}</div>
          ) : (
            <div className={styles.tableWrap}>
              <table>
                <thead><tr><th>{uk ? "дата" : "date"}</th><th>{uk ? "вага" : "weight"}</th><th>{uk ? "калорії" : "calories"}</th><th>{uk ? "білки" : "protein"}</th><th>{uk ? "кроки" : "steps"}</th><th>{uk ? "тренування" : "training"}</th></tr></thead>
                <tbody>
                  {recentRows.map((day) => {
                    const duration = day.trainingDay.durationMinutes;
                    const durationText = duration === null
                      ? "—"
                      : `${formatMetric(duration, intlLocale)} ${uk ? "хв" : "min"}`;
                    const eventText = day.trainingDay.eventCount === 0
                      ? ""
                      : ` · ${uk ? "подій" : "events"}: ${day.trainingDay.eventCount}`;
                    return (
                    <tr key={day.date}>
                      <td>{day.date}</td>
                      <td data-label={uk ? "вага" : "weight"}>{formatMetric(day.weightKg, intlLocale)}</td>
                      <td data-label={uk ? "калорії" : "calories"}>{formatMetric(day.caloriesKcal, intlLocale)}</td>
                      <td data-label={uk ? "білки" : "protein"}>{formatMetric(day.proteinG, intlLocale)}</td>
                      <td data-label={uk ? "кроки" : "steps"}>{formatMetric(day.steps, intlLocale)}</td>
                      <td data-label={uk ? "тренування" : "training"}>{durationText}{eventText}</td>
                    </tr>
                  );})}
                </tbody>
              </table>
            </div>
          )}
        </article>
      </section>
      {!demoMode && workDialogOpen && <WorkActivityDialog
        date={localToday()}
        onClose={() => setWorkDialogOpen(false)}
        onChanged={() => refreshWorkIntervals()}
      />}
    </main>
  );
}

function LinkBrand({ uk }: { uk: boolean }) {
  return <Link className={styles.brand} href="/dashboard">BodyCast<span>{uk ? "Панель здоров’я" : "Health console"}</span></Link>;
}
