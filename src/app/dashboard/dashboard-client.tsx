"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AppNav } from "@/components/app-nav";
import { DemoDataBadge } from "@/components/demo-data-badge";
import { DashboardDatePicker } from "@/components/dashboard/dashboard-date-picker";
import {
  BodyScaleIcon,
  MovementBarbellIcon,
  NutritionDonutIcon,
  WorkBriefcaseIcon,
} from "@/components/dashboard/dashboard-icons";
import { AnimatedMetricValue, LiveElapsedTimer } from "@/components/dashboard/dashboard-motion";
import {
  MetricSparkline,
  NutritionProgressStrip,
} from "@/components/dashboard/dashboard-visuals";
import {
  buildDashboardMetricTooltip,
  eventTime,
  workSourceCopy,
} from "@/components/dashboard/dashboard-tooltips";
import {
  DashboardHeartRateCard,
  DashboardSleepCard,
  SyncTimeBadge,
} from "@/components/dashboard/dashboard-vital-cards";
import { useI18n } from "@/i18n/i18n-provider";
import type { NutritionTargets } from "@/modules/calorie-diary/nutrition-goals";
import type { DailyMetricDto, DailyMetricField } from "@/modules/days/day.types";
import type { DashboardDto } from "@/modules/days/dashboard.types";
import { isCalendarDate } from "@/modules/days/day.schema";
import {
  buildCalibratedBodyFatSparkline,
  buildDashboardSparkline,
  computeDashboardMacroSplit,
  dashboardTrainingMetricCaption,
  resolveCenteredSparklineWindow,
  resolveDashboardBodyFatValue,
  resolveDashboardRestingHeartRateForDate,
  resolveDashboardSleepForDate,
} from "@/modules/days/dashboard-presentation";
import { calibrateSeriesToInBody } from "@/modules/body-composition/inbody-calibrated-trend";
import { emptyTrainingDayFact } from "@/modules/days/training-day-fact-empty";
import type { TrainingDayFact } from "@/modules/days/training-day-fact";
import type { StrengthSessionSummaryDto } from "@/modules/training/training.types";
import { workoutTypeLabel } from "@/modules/days/workout-type-label";
import { matchStatusLabel, trainingSessionTitle } from "@/app/training/training-labels";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { formatCalendarDay, formatDateTime, formatMetric, formatWithUnit, unitFractionDigits, unitLabel } from "@/modules/days/metric-format";
import { TrainingFinishPublicationNotice } from "@/app/training/training-finish-publication-notice";
import { StopGarminWaitAction } from "@/components/training/stop-garmin-wait-action";
import { DashboardWorkActivity } from "./dashboard-work-activity";
import styles from "./dashboard.module.css";

function localToday(): string {
  return todayInCalendarTimeZone();
}

function resolveInitialDate(initialDate: string | undefined, todayDate: string): string {
  let candidate = initialDate;
  if (!candidate && typeof window !== "undefined") {
    const fromUrl = new URLSearchParams(window.location.search).get("date");
    if (fromUrl && isCalendarDate(fromUrl)) candidate = fromUrl;
  }
  if (!candidate || !isCalendarDate(candidate)) return todayDate;
  return candidate > todayDate ? todayDate : candidate;
}

function syncDateInUrl(nextDate: string, todayDate: string): void {
  if (typeof window === "undefined" || typeof window.history?.replaceState !== "function") return;
  try {
    const url = new URL(window.location.href);
    if (nextDate === todayDate) {
      if (!url.searchParams.has("date")) return;
      url.searchParams.delete("date");
    } else {
      if (url.searchParams.get("date") === nextDate) return;
      url.searchParams.set("date", nextDate);
    }
    const nextSearch = url.searchParams.toString();
    const nextHref = `${url.pathname}${nextSearch ? `?${nextSearch}` : ""}${url.hash}`;
    window.history.replaceState(null, "", nextHref);
  } catch {
    // Ignore history API failures in restricted contexts.
  }
}

function emptyDashboard(date: string = localToday()): DashboardDto {
  return {
    today: null,
    todayTrainingDay: emptyTrainingDayFact(date),
    recentDays: [],
    recentTrainingDays: [],
    hasToday: false,
    lastSync: { at: null, status: null },
    restingHeartRate: { latestBpm: null, timestamp: null },
    sleep: null,
  };
}

async function loadDashboard(date: string, uk: boolean, signal?: AbortSignal): Promise<DashboardDto> {
  const response = await fetch(`/api/v1/dashboard?date=${encodeURIComponent(date)}&buffer=2`, { cache: "no-store", signal });
  if (!response.ok) throw new Error(uk ? `Не вдалося завантажити огляд (${response.status})` : `Could not load dashboard (${response.status})`);
  return response.json() as Promise<DashboardDto>;
}

type ActiveSessionPreview = { id: number; programName: string | null; webStartedAt: string | null; exerciseCount: number };
type CalibratedBodyFatState = {
  series: ReadonlyMap<string, number>;
  hasAnchors: boolean;
};

const SLEEP_CARD_CLASSES = {
  sleepCard: styles.sleepCard,
  sleepHeaderRow: styles.sleepHeaderRow,
  sleepTitleRow: styles.sleepTitleRow,
  sleepPrimary: styles.sleepPrimary,
  sleepEfficiencyPill: styles.sleepEfficiencyPill,
  sleepStages: styles.sleepStages,
  sleepMeta: styles.sleepMeta,
  sleepEmpty: styles.sleepEmpty,
  sleepFade: styles.sleepFade,
  groupTitle: styles.groupTitle,
};

const HEART_RATE_CARD_CLASSES = {
  heartRateCard: styles.heartRateCard,
  heartRateLead: styles.heartRateLead,
  heartRateAside: styles.heartRateAside,
};

export function DashboardClient({
  demoMode = false,
  initialDate,
}: {
  demoMode?: boolean;
  initialDate?: string;
} = {}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const todayDate = localToday();
  const [selectedDate, setSelectedDate] = useState<string>(() => resolveInitialDate(initialDate, todayDate));
  const [windowAnchorDate, setWindowAnchorDate] = useState<string>(() => (
    resolveCenteredSparklineWindow(resolveInitialDate(initialDate, todayDate), todayDate).to
  ));
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const isViewingToday = selectedDate === todayDate;

  const [dashboard, setDashboard] = useState<DashboardDto>(() => emptyDashboard(windowAnchorDate));
  const [daysCache, setDaysCache] = useState<ReadonlyMap<string, DailyMetricDto>>(() => new Map());
  const [trainingDaysCache, setTrainingDaysCache] = useState<ReadonlyMap<string, TrainingDayFact>>(() => new Map());
  const lastRefreshTickRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveSessionPreview | null>(null);
  const [activeSessionLoading, setActiveSessionLoading] = useState(() => !demoMode);
  const [activeSessionError, setActiveSessionError] = useState(false);
  const [attentionSessions, setAttentionSessions] = useState<StrengthSessionSummaryDto[]>([]);
  const [attentionCount, setAttentionCount] = useState(0);
  const [attentionLoading, setAttentionLoading] = useState(() => !demoMode);
  const [attentionError, setAttentionError] = useState(false);
  const [nutritionTargets, setNutritionTargets] = useState<NutritionTargets | null>(null);
  const [resolvingAttentionId, setResolvingAttentionId] = useState<number | null>(null);
  // Body fat from the InBody calibration (same rule as the history chart's "model from InBody" line).
  // Models complete through yesterday rather than today, so we display the latest available day on or before selectedDate.
  const [inbodyCalibrated, setInbodyCalibrated] = useState<CalibratedBodyFatState>(() => ({ series: new Map(), hasAnchors: false }));

  const prefs = dashboard.healthSyncPreferences;
  const showWeight = prefs?.weightTracking ?? true;
  const showBodyFat = showWeight && (prefs?.bodyFatTracking ?? true);
  const showNutrition = prefs?.nutritionTracking ?? true;
  const showSteps = prefs?.stepsTracking ?? true;
  const showWalkingSpeed = showSteps && (prefs?.walkingSpeedSync ?? true);
  const showTraining = prefs?.trainingTracking ?? true;
  const showWork = prefs?.workTracking ?? true;
  const showWatch = showTraining && (prefs?.watchForStrengthTraining ?? true);
  const showSleep = prefs?.sleepDuration ?? true;
  const showSleepPhases = showSleep && (prefs?.sleepPhases ?? true);
  const showRestingHeartRate = (prefs?.heartRate ?? true) && (prefs?.restingHeartRate ?? true);
  const showHealthSync = prefs?.healthSyncEnabled ?? false;
  const showMovement = showSteps || showTraining || (showWork && !demoMode);

  const groupedMetrics = useMemo(() => {
    const metricCards: Array<{ key: DailyMetricField | "totalWorkoutMinutes"; label: string; unit?: string }> = [
      { key: "weightKg", label: uk ? "Вага" : "Weight", unit: "kg" },
      { key: "bodyFatPercent", label: uk ? "Частка жиру" : "Body fat", unit: "%" },
      { key: "caloriesKcal", label: uk ? "Калорії" : "Calories", unit: "kcal" },
      { key: "proteinG", label: uk ? "Білки" : "Protein", unit: "g" },
      { key: "fatG", label: uk ? "Жири" : "Fat", unit: "g" },
      { key: "carbsG", label: uk ? "Вуглеводи" : "Carbs", unit: "g" },
      { key: "steps", label: uk ? "Кроки" : "Steps" },
      { key: "averageWalkingSpeedKmh", label: uk ? "Середня швидкість ходьби" : "Average Walking Speed", unit: "km/h" },
      { key: "totalWorkoutMinutes", label: uk ? "Тренування" : "Training", unit: "min" },
    ];
    const metricGroups: Array<{
      key: "body" | "nutrition" | "movement";
      label: string;
      visible: boolean;
      metricKeys: Set<DailyMetricField | "totalWorkoutMinutes">;
    }> = [
      {
        key: "body",
        label: uk ? "Тіло" : "Body",
        visible: showWeight,
        metricKeys: new Set(["weightKg", "bodyFatPercent"]),
      },
      {
        key: "nutrition",
        label: uk ? "Харчування" : "Nutrition",
        visible: showNutrition,
        metricKeys: new Set(["caloriesKcal", "proteinG", "fatG", "carbsG"]),
      },
      {
        key: "movement",
        label: !showSteps && !showTraining
          ? (uk ? "Робота" : "Work")
          : !showTraining
            ? (uk ? "Рух" : "Movement")
            : !showSteps
              ? (uk ? "Тренування" : "Training")
              : (uk ? "Рух і тренування" : "Movement & training"),
        visible: showMovement,
        metricKeys: new Set(["steps", "averageWalkingSpeedKmh", "totalWorkoutMinutes"]),
      },
    ];
    return metricGroups
      .filter((group) => group.visible)
      .map((group) => ({
        ...group,
        metrics: metricCards.filter(({ key }) => {
          if (!group.metricKeys.has(key)) return false;
          if (key === "bodyFatPercent" && !showBodyFat) return false;
          if (key === "steps" && !showSteps) return false;
          if (key === "averageWalkingSpeedKmh" && !showWalkingSpeed) return false;
          if (key === "totalWorkoutMinutes" && !showTraining) return false;
          return true;
        }),
      }));
  }, [showBodyFat, showMovement, showNutrition, showSteps, showTraining, showWalkingSpeed, showWeight, uk]);

  const isPartialGrid = !showWeight || !showNutrition || !showMovement || !showSleep || !showRestingHeartRate;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const next = resolveInitialDate(undefined, todayDate);
      setSelectedDate(next);
      setWindowAnchorDate(resolveCenteredSparklineWindow(next, todayDate).to);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [todayDate]);

  useEffect(() => {
    if (demoMode || !showBodyFat) return;
    const controller = new AbortController();
    const today = todayInCalendarTimeZone();
    (async (): Promise<CalibratedBodyFatState> => {
      const measurementsResponse = await fetch("/api/v1/profile/body-composition-reference-measurements", { cache: "no-store", signal: controller.signal });
      if (!measurementsResponse.ok) return { series: new Map(), hasAnchors: false };
      const measurementsBody = await measurementsResponse.json() as { measurements?: Array<{ measuredOn: string; bodyFatPercent: number }> };
      const anchors = (measurementsBody.measurements ?? [])
        .filter(({ measuredOn }) => measuredOn <= today)
        .map(({ measuredOn, bodyFatPercent }) => ({ measuredOn, value: bodyFatPercent }));
      if (anchors.length === 0) return { series: new Map(), hasAnchors: false };
      const firstAnchor = anchors.reduce((earliest, anchor) => (anchor.measuredOn < earliest.measuredOn ? anchor : earliest), anchors[0]);
      const from = addCalendarDays(firstAnchor.measuredOn, -3);
      const observations: Array<{ date: string; value: number | null }> = [];
      const pageSize = 366;
      for (let offset = 0; offset < 3660; offset += pageSize) {
        const modelResponse = await fetch(
          `/api/v1/model/history?${new URLSearchParams({
            from,
            to: today,
            limit: String(pageSize),
            offset: String(offset),
            includePending: "true",
          })}`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!modelResponse.ok) break;
        const modelBody = await modelResponse.json() as { days?: Array<{ date: string; fatMassKg: number | null; endWeightKg: number | null }> };
        const batch = modelBody.days ?? [];
        for (const day of batch) {
          observations.push({
            date: day.date,
            value: day.fatMassKg !== null && day.endWeightKg !== null && day.endWeightKg > 0
              ? (day.fatMassKg / day.endWeightKg) * 100
              : null,
          });
        }
        if (batch.length < pageSize) break;
      }
      const series = new Map<string, number>();
      if (observations.length > 0) {
        for (const [date, value] of calibrateSeriesToInBody({ anchors, observations })) {
          series.set(date, value);
        }
      }
      // Ensure each InBody report date itself is represented even if the model has not yet run for that day (e.g., today).
      for (const anchor of anchors) {
        if (!series.has(anchor.measuredOn) && Number.isFinite(anchor.value)) {
          series.set(anchor.measuredOn, anchor.value);
        }
      }
      return { series, hasAnchors: true };
    })()
      .then((state) => { if (!controller.signal.aborted) setInbodyCalibrated(state); })
      .catch(() => { if (!controller.signal.aborted) setInbodyCalibrated({ series: new Map(), hasAnchors: false }); });
    return () => controller.abort();
  }, [demoMode, refreshTick, showBodyFat]);

  useEffect(() => {
    if (demoMode) return;
    const controller = new AbortController();
    void fetch("/api/v1/profile/nutrition-goals", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return null;
        const body = await response.json() as { targets?: NutritionTargets | null };
        return body.targets ?? null;
      })
      .then((targets) => { if (!controller.signal.aborted) setNutritionTargets(targets); })
      .catch(() => { if (!controller.signal.aborted) setNutritionTargets(null); });
    return () => controller.abort();
  }, [demoMode, refreshTick]);

  const sparklineWindow = useMemo(
    () => resolveCenteredSparklineWindow(selectedDate, todayDate),
    [selectedDate, todayDate],
  );
  const workoutDates = useMemo(() => {
    if (!showTraining) return undefined;
    const set = new Set<string>();
    for (const fact of trainingDaysCache.values()) {
      if (fact.eventCount > 0) set.add(fact.date);
    }
    for (const fact of dashboard.recentTrainingDays) {
      if (fact.eventCount > 0) set.add(fact.date);
    }
    return set;
  }, [dashboard.recentTrainingDays, showTraining, trainingDaysCache]);

  // Fetch main 7-day window + 2-day left/right buffer whenever the centered window shifts or user refreshes.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    loadDashboard(windowAnchorDate, uk, controller.signal)
      .then((result) => {
        if (active) {
          const isExplicitRefresh = refreshTick !== lastRefreshTickRef.current;
          lastRefreshTickRef.current = refreshTick;
          setError(null);
          setDashboard(result);
          setDaysCache((prev) => {
            const next = isExplicitRefresh ? new Map<string, DailyMetricDto>() : new Map(prev);
            for (const day of result.bufferDays ?? []) next.set(day.date, day);
            for (const day of result.recentDays) next.set(day.date, day);
            if (result.today) next.set(result.today.date, result.today);
            return next;
          });
          setTrainingDaysCache((prev) => {
            const next = isExplicitRefresh ? new Map<string, TrainingDayFact>() : new Map(prev);
            for (const fact of result.bufferTrainingDays ?? []) next.set(fact.date, fact);
            for (const fact of result.recentTrainingDays) next.set(fact.date, fact);
            next.set(result.todayTrainingDay.date, result.todayTrainingDay);
            return next;
          });
          setHasLoadedOnce(true);
        }
      })
      .catch((loadError: unknown) => {
        if (active && !controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : uk ? "Не вдалося завантажити огляд" : "Could not load dashboard");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [uk, windowAnchorDate, refreshTick]);

  // Active LIVE session & match attention are global to the user, NOT per selected date —
  // so keep them out of the windowAnchorDate effect to avoid refetching when browsing dates.
  useEffect(() => {
    if (demoMode) return;
    let active = true;
    const controller = new AbortController();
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
    return () => {
      active = false;
      controller.abort();
    };
  }, [demoMode, uk, refreshTick]);

  const handleSelectDate = useCallback((nextDate: string) => {
    const clamped = nextDate > todayDate ? todayDate : nextDate;
    setSelectedDate((current) => {
      if (clamped === current) return current;
      syncDateInUrl(clamped, todayDate);
      const nextWindow = resolveCenteredSparklineWindow(clamped, todayDate);
      setWindowAnchorDate((prevAnchor) => (prevAnchor === nextWindow.to ? prevAnchor : nextWindow.to));
      return clamped;
    });
  }, [todayDate]);

  const handleManualRefresh = useCallback(() => {
    setRefreshing(true);
    setRefreshTick((tick) => tick + 1);
  }, []);

  const cachedDaysList = useMemo(() => [...daysCache.values()], [daysCache]);

  const selectedDayRecord = useMemo(() => {
    const cached = daysCache.get(selectedDate);
    if (cached) return cached;
    if (selectedDate === windowAnchorDate) return dashboard.today;
    return dashboard.recentDays.find((day) => day.date === selectedDate) ?? null;
  }, [dashboard.recentDays, dashboard.today, daysCache, selectedDate, windowAnchorDate]);

  const selectedTrainingDay = useMemo(() => {
    const cached = trainingDaysCache.get(selectedDate);
    if (cached) return cached;
    const fromRecent = dashboard.recentTrainingDays.find((fact) => fact.date === selectedDate);
    if (fromRecent) return fromRecent;
    if (selectedDate === windowAnchorDate) return dashboard.todayTrainingDay;
    return emptyTrainingDayFact(selectedDate);
  }, [dashboard.recentTrainingDays, dashboard.todayTrainingDay, selectedDate, trainingDaysCache, windowAnchorDate]);

  const sparklineRangeWithOverscan = useMemo(
    () => ({ ...sparklineWindow, overscanDays: 2 }),
    [sparklineWindow],
  );
  const weightSparkline = useMemo(
    () => buildDashboardSparkline(cachedDaysList, "weightKg", selectedDate, sparklineRangeWithOverscan),
    [cachedDaysList, selectedDate, sparklineRangeWithOverscan],
  );
  const resolvedBodyFat = useMemo(
    () => resolveDashboardBodyFatValue({
      hasInBodyAnchors: inbodyCalibrated.hasAnchors,
      calibratedSeries: inbodyCalibrated.series,
      selectedDate,
      scaleBodyFatPercent: selectedDayRecord?.bodyFatPercent ?? null,
    }),
    [inbodyCalibrated.hasAnchors, inbodyCalibrated.series, selectedDate, selectedDayRecord?.bodyFatPercent],
  );
  const bodyFatSparkline = useMemo(() => {
    if (inbodyCalibrated.hasAnchors) {
      const calibrated = buildCalibratedBodyFatSparkline(
        inbodyCalibrated.series,
        sparklineWindow.from,
        sparklineWindow.to,
        selectedDate,
        2,
      );
      if (calibrated.nonNullCount > 0) return calibrated;
    }
    return buildDashboardSparkline(cachedDaysList, "bodyFatPercent", selectedDate, sparklineRangeWithOverscan);
  }, [cachedDaysList, inbodyCalibrated.hasAnchors, inbodyCalibrated.series, selectedDate, sparklineRangeWithOverscan, sparklineWindow.from, sparklineWindow.to]);
  const caloriesSparkline = useMemo(
    () => buildDashboardSparkline(cachedDaysList, "caloriesKcal", selectedDate, sparklineRangeWithOverscan, todayDate),
    [cachedDaysList, selectedDate, sparklineRangeWithOverscan, todayDate],
  );
  const stepsSparkline = useMemo(
    () => buildDashboardSparkline(cachedDaysList, "steps", selectedDate, sparklineRangeWithOverscan, todayDate),
    [cachedDaysList, selectedDate, sparklineRangeWithOverscan, todayDate],
  );
  const macroSplit = useMemo(
    () => computeDashboardMacroSplit(selectedDayRecord?.proteinG, selectedDayRecord?.fatG, selectedDayRecord?.carbsG),
    [selectedDayRecord?.carbsG, selectedDayRecord?.fatG, selectedDayRecord?.proteinG],
  );
  const sleep = useMemo(
    () => resolveDashboardSleepForDate(dashboard, selectedDayRecord, selectedDate, isViewingToday),
    [dashboard, isViewingToday, selectedDate, selectedDayRecord],
  );
  const restingHeartRate = useMemo(
    () => resolveDashboardRestingHeartRateForDate(dashboard, selectedDayRecord, isViewingToday),
    [dashboard, isViewingToday, selectedDayRecord],
  );

  const metricRowTooltip = useCallback((key: DailyMetricField | "totalWorkoutMinutes", value: number | null): string => (
    buildDashboardMetricTooltip({
      key,
      value,
      uk,
      intlLocale,
      weightAverage: weightSparkline.average,
      stepsAverage: stepsSparkline.average,
      nutritionTargets,
      macroSplit,
      selectedDayRecord,
      workoutEventCount: selectedTrainingDay.eventCount,
      bodyFatSource: resolvedBodyFat.source,
    })
  ), [intlLocale, macroSplit, nutritionTargets, resolvedBodyFat.source, selectedDayRecord, selectedTrainingDay.eventCount, stepsSparkline.average, uk, weightSparkline.average]);

  const showMatchPriority = !demoMode && showTraining && showWatch && !attentionLoading && !attentionError && attentionCount > 0;
  const showActiveSessionPriority = !demoMode && showTraining && !activeSessionLoading && !activeSessionError && Boolean(activeSession);
  const showSkeleton = loading && !hasLoadedOnce;
  const selectedDayLabel = formatCalendarDay(selectedDate, intlLocale);

  const matchAttentionCard = (
    <section className={`${styles.priorityCard} ${styles.matchAttentionCard}`} aria-label={uk ? "Увага до зіставлення" : "Match attention"}>
      <div className={styles.priorityCardHeader}>
        <div><p className={styles.eyebrow}>{uk ? "Потрібна увага" : "Needs attention"}</p><h2>{uk ? "Увага до зіставлення" : "Match attention"}</h2></div>
        {!attentionLoading && !attentionError && (
          <span
            className={styles.priorityCount}
            title={uk ? `Тренувань, які очікують підтвердження або зіставлення з годинником: ${attentionCount}` : `Workouts waiting for watch match review: ${attentionCount}`}
          >
            {attentionCount}
          </span>
        )}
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
      <div className={styles.priorityCardHeader}>
        <div>
          <p className={styles.eyebrow}>
            <span
              className={styles.liveBadge}
              title={uk ? "Силове тренування зараз триває в реальному часі" : "Strength workout is currently in progress"}
            >
              <span className={styles.liveDot} aria-hidden="true" />
              LIVE
            </span>{" "}
            {uk ? "Тренування" : "Training"}
          </p>
          <h2>{uk ? "Активна сесія" : "Active workout"}</h2>
        </div>
        {activeSession?.webStartedAt && (
          <LiveElapsedTimer startedAt={activeSession.webStartedAt} uk={uk} className={styles.liveTimer} />
        )}
      </div>
      {activeSession ? <>
            <strong className={styles.activeSessionName}>{trainingSessionTitle(activeSession.programName, uk)}</strong>
            <p>{uk ? `${activeSession.exerciseCount} вправ · розпочато ${formatDateTime(activeSession.webStartedAt, intlLocale)}` : `${activeSession.exerciseCount} exercises · started ${formatDateTime(activeSession.webStartedAt, intlLocale)}`}</p>
            <Link className={styles.priorityLink} href={`/training/sessions/${activeSession.id}?returnTo=${encodeURIComponent("/dashboard")}`}>{uk ? "Продовжити тренування" : "Resume workout"}</Link>
          </> : null}
    </section>
  );

  return (
    <main className={styles.page} data-priority={!demoMode && showTraining && (activeSession || attentionCount > 0) ? "present" : "empty"}>
      <a className={styles.skipLink} href="#daily-overview">{uk ? "Перейти до показників дня" : "Skip to today’s measurements"}</a>
      <header className={styles.topbar}>
        <LinkBrand uk={uk} />
        <AppNav active="dashboard" />
      </header>
      <TrainingFinishPublicationNotice />

      <section className={styles.unifiedHeader}>
        <div className={styles.headerTitleBlock}>
          <div className={styles.headerMetaLine}>
            <span
              className={styles.eyebrow}
              title={isViewingToday
                ? (uk ? "Поточний календарний день у таймзоні профілю" : "Current calendar day in your profile time zone")
                : (uk ? `Історичний зріз за ${selectedDayLabel}; натисніть «Сьогодні», щоб повернутися` : `Historical snapshot for ${selectedDayLabel}; click Back to today to return`)}
            >
              {isViewingToday
                ? (uk ? "Запис за день" : "Today’s record")
                : (uk ? `Запис за ${selectedDayLabel}` : `Record for ${selectedDayLabel}`)}
            </span>
            <DemoDataBadge active={demoMode} />
            {showHealthSync && (
              <SyncTimeBadge
                lastSyncAt={dashboard.lastSync.at}
                intlLocale={intlLocale}
                uk={uk}
                className={styles.syncTime}
                dotClassName={styles.syncDot}
              />
            )}
          </div>
          <h1>{uk ? "Ваш день у цифрах" : "Your daily snapshot"}</h1>
        </div>

        <div className={styles.headerControls}>
          <DashboardDatePicker
            selectedDate={selectedDate}
            todayDate={todayDate}
            intlLocale={intlLocale}
            uk={uk}
            workoutDates={workoutDates}
            onSelectDate={handleSelectDate}
          />
          {!isViewingToday && (
            <button
              type="button"
              className={styles.todayReturnButton}
              title={uk ? `Повернутися до сьогоднішньої дати (${formatCalendarDay(todayDate, intlLocale)})` : `Return to today (${formatCalendarDay(todayDate, intlLocale)})`}
              onClick={() => handleSelectDate(todayDate)}
            >
              {uk ? "Сьогодні" : "Back to today"}
            </button>
          )}
          <button
            type="button"
            className={styles.refreshButton}
            aria-label={uk ? "Оновити показники" : "Refresh measurements"}
            disabled={refreshing}
            data-spinning={refreshing ? "true" : undefined}
            onClick={handleManualRefresh}
            title={uk ? "Перезавантажити дані здоров’я, цілей і тренувань" : "Reload health, nutrition goals, and training data"}
          >
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.68" />
              <path d="M13.5 2.75v2.75h-2.75" />
            </svg>
            <span className={styles.refreshLabel}>{uk ? "Оновити" : "Refresh"}</span>
          </button>
        </div>
      </section>

      {!demoMode && showTraining && attentionError && <div className={styles.errorBanner} role="alert">{uk ? "Не вдалося перевірити зіставлення." : "Could not check workout matches."}</div>}
      {!demoMode && showTraining && activeSessionError && <div className={styles.errorBanner} role="alert">{uk ? "Не вдалося перевірити активну сесію." : "Could not check the active workout."}</div>}
      {showMatchPriority && matchAttentionCard}
      {showActiveSessionPriority && activeSessionCard}

      {error && <div className={styles.errorBanner} role="alert">{error}</div>}

      <section className={styles.metricLedger} id="daily-overview" tabIndex={-1} aria-busy={loading}>
        <div
          className={styles.metricGroups}
          data-partial={isPartialGrid ? "true" : undefined}
          role="group"
          aria-label={uk ? "Денні показники" : "Daily measurements"}
        >
          {groupedMetrics.map(({ key: groupKey, label: groupLabel, metrics }) => (
            <section className={styles.metricGroup} key={groupKey} aria-label={groupLabel} data-group={groupKey}>
              <div className={styles.groupHeader}>
                <div className={styles.groupTitle}>
                  {groupKey === "body" && (
                    <BodyScaleIcon title={uk ? "Тіло: щоденна вага та тренд частки жиру" : "Body: daily weight and body fat trend"} />
                  )}
                  {groupKey === "nutrition" && (
                    <NutritionDonutIcon title={uk ? "Харчування: калорії, Б/Ж/В, виконання денної цілі та 7-денний тренд" : "Nutrition: calories, macros, daily goal progress, and 7-day trend"} />
                  )}
                  {groupKey === "movement" && (
                    !showSteps && !showTraining && showWork
                      ? <WorkBriefcaseIcon title={uk ? "Робоча активність за день" : "Daily work activity"} />
                      : <MovementBarbellIcon title={uk ? "Рух і тренування: кроки, темп ходьби, тренування та робоча активність" : "Movement & training: steps, walking pace, workouts, and work activity"} />
                  )}
                  <h3>{groupLabel}</h3>
                </div>
                <div className={styles.groupActions}>
                  {groupKey === "body" && (
                    <Link
                      className={styles.groupActionLink}
                      href="/history"
                      title={uk ? "Відкрити повну історію та графіки ваги й складу тіла" : "Open full weight and body composition history"}
                    >
                      {uk ? "Історія →" : "History →"}
                    </Link>
                  )}
                  {groupKey === "nutrition" && (
                    <Link
                      className={styles.groupActionLink}
                      href={`/calorie-diary?date=${encodeURIComponent(selectedDate)}`}
                      title={uk ? `Відкрити щоденник калорій за ${selectedDayLabel}` : `Open calorie diary for ${selectedDayLabel}`}
                    >
                      {uk ? "Щоденник →" : "Diary →"}
                    </Link>
                  )}
                  {groupKey === "movement" && showTraining && (
                    <>
                      <Link
                        className={styles.groupActionLink}
                        href="/training"
                        title={uk ? "Відкрити щоденник силових тренувань і програми" : "Open strength training diary and programs"}
                      >
                        {uk ? "Щоденник →" : "Diary →"}
                      </Link>
                      <Link
                        className={styles.groupActionLink}
                        href="/body-map"
                        title={uk ? "Відкрити 3D-карту тіла та статистику навантаження по групах м’язів" : "Open 3D Body Map and muscle-group training analytics"}
                      >
                        {uk ? "Карта тіла →" : "Body map →"}
                      </Link>
                    </>
                  )}
                </div>
              </div>
              {metrics.length > 0 && (
                <dl className={styles.metricRows}>
                  {metrics.map(({ key, label, unit }) => {
                    const isPrimaryMetric = key === "weightKg" || key === "caloriesKcal" || key === "steps";
                    const value = key === "totalWorkoutMinutes"
                      ? (selectedTrainingDay
                        ? selectedTrainingDay.durationMinutes
                        : selectedDayRecord?.totalWorkoutMinutes ?? 0)
                      : key === "bodyFatPercent"
                        ? resolvedBodyFat.value
                        : key === "averageWalkingSpeedKmh"
                          ? (selectedDayRecord?.averageWalkingSpeedKmh ?? dashboard.walkingSpeedFallbackKmh ?? null)
                          : selectedDayRecord?.[key] ?? null;
                    return (
                      <div className={styles.metricRow} key={key} title={metricRowTooltip(key, value)}>
                        <dt>{label}</dt>
                        <dd
                          className={styles.metricReading}
                          data-primary-metric={isPrimaryMetric ? key : undefined}
                        >
                          {showSkeleton ? (
                            <span className={styles.skeletonValue} aria-hidden="true" />
                          ) : (
                            <strong>
                              {isPrimaryMetric ? (
                                <AnimatedMetricValue
                                  value={value}
                                  intlLocale={intlLocale}
                                  maximumFractionDigits={unitFractionDigits(unit)}
                                />
                              ) : (
                                <>
                                  {key === "walkingDistanceKm" && selectedDayRecord?.walkingDistanceEstimated ? "≈ " : ""}
                                  {formatMetric(value, intlLocale, unitFractionDigits(unit))}
                                </>
                              )}
                            </strong>
                          )}
                          <span>{key === "totalWorkoutMinutes"
                            ? dashboardTrainingMetricCaption(selectedTrainingDay, uk)
                            : value === null ? (uk ? "Немає даних" : "No data") : key === "walkingDistanceKm" && selectedDayRecord?.walkingDistanceEstimated ? (uk ? "км · оцінка за кроками" : "km · estimated from steps") : key === "caloriesKcal" && selectedDayRecord?.nutritionSource === "diary" ? `${unitLabel("kcal", uk)} · ${uk ? "щоденник" : "diary"}` : unit ? unitLabel(unit, uk) : (isViewingToday ? (uk ? "сьогодні" : "today") : selectedDayLabel)}</span>
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              )}

              {groupKey === "body" && (
                <>
                  <MetricSparkline
                    summary={weightSparkline}
                    selectedDate={selectedDate}
                    accentColor="var(--health-body)"
                    unit="kg"
                    intlLocale={intlLocale}
                    uk={uk}
                    label={uk ? "Вага" : "Weight"}
                    seriesTitle={uk ? "Вага" : "Weight"}
                    onSelectDate={handleSelectDate}
                  />
                  {showBodyFat && (
                    <MetricSparkline
                      summary={bodyFatSparkline}
                      selectedDate={selectedDate}
                      accentColor="#63c7a2"
                      unit="%"
                      intlLocale={intlLocale}
                      uk={uk}
                      label={uk ? "Частка жиру" : "Body fat"}
                      seriesTitle={uk ? "Жир" : "Body fat"}
                      onSelectDate={handleSelectDate}
                    />
                  )}
                </>
              )}

              {groupKey === "nutrition" && (
                <>
                  <NutritionProgressStrip
                    caloriesKcal={selectedDayRecord?.caloriesKcal ?? null}
                    targets={nutritionTargets}
                    macroSplit={macroSplit}
                    intlLocale={intlLocale}
                    uk={uk}
                  />
                  <MetricSparkline
                    summary={caloriesSparkline}
                    selectedDate={selectedDate}
                    accentColor="var(--health-nutrition)"
                    unit="kcal"
                    intlLocale={intlLocale}
                    uk={uk}
                    label={uk ? "Калорії" : "Calories"}
                    seriesTitle={uk ? "Калорії" : "Calories"}
                    onSelectDate={handleSelectDate}
                  />
                </>
              )}

              {groupKey === "movement" && (
                <>
                  {showSteps && (
                    <MetricSparkline
                      summary={stepsSparkline}
                      selectedDate={selectedDate}
                      accentColor="var(--health-movement)"
                      unit=""
                      intlLocale={intlLocale}
                      uk={uk}
                      label={uk ? "Кроки" : "Steps"}
                      seriesTitle={uk ? "Кроки" : "Steps"}
                      onSelectDate={handleSelectDate}
                    />
                  )}
                  {(showTraining || showWork) && (
                    <div className={styles.todayActivity}>
                      {showTraining && (
                        <>
                          <h4>{isViewingToday ? (uk ? "Сьогоднішні тренування" : "Today’s workouts") : (uk ? "Тренування за день" : "Day’s workouts")}</h4>
                          {selectedTrainingDay.events.length > 0 ? selectedTrainingDay.events.map((event) => (
                            <details className={styles.todayWorkout} key={event.eventId}>
                              <summary title={uk ? "Натисніть, щоб переглянути джерело, тривалість та активну енергію тренування" : "Click to inspect workout source, duration, and active energy"}>
                                <span>{workoutTypeLabel(event.type, uk)}</span>
                                {event.occurrenceAt === null
                                  ? <span>{eventTime(null, intlLocale, uk)}</span>
                                  : <time dateTime={event.occurrenceAt}>{eventTime(event.occurrenceAt, intlLocale, uk)}</time>}
                              </summary>
                              <dl>
                                <div><dt>{uk ? "Джерело" : "Source"}</dt><dd>{workSourceCopy(event.source, uk, showWatch)}</dd></div>
                                <div><dt>{uk ? "Тривалість" : "Duration"}</dt><dd>{event.durationMinutes === null ? (uk ? "Невідома" : "Unknown") : `${formatMetric(event.durationMinutes, intlLocale)} ${uk ? "хв" : "min"}`}</dd></div>
                                <div><dt>{uk ? "Активна енергія" : "Active energy"}</dt><dd>{event.activeEnergyKcal === null ? "—" : formatWithUnit(event.activeEnergyKcal, "kcal", intlLocale, uk)}</dd></div>
                                {event.diarySessionId !== null && <div><dt>{uk ? "Запис" : "Diary"}</dt><dd><Link href={`/training/sessions/${event.diarySessionId}?returnTo=${encodeURIComponent("/dashboard")}`}>{uk ? "Відкрити деталі" : "Open details"}</Link></dd></div>}
                              </dl>
                            </details>
                          )) : selectedTrainingDay.hiddenEventCount > 0
                            ? <p>{uk ? `Є ${selectedTrainingDay.hiddenEventCount} прихованих подій тренування.` : `${selectedTrainingDay.hiddenEventCount} workout events are hidden.`}</p>
                            : <p>{isViewingToday ? (uk ? "Тренувань за сьогодні ще немає." : "No workouts recorded today.") : (uk ? "Тренувань за цей день немає." : "No workouts recorded on this day.")}</p>}
                        </>
                      )}
                      {showWork && (
                        <DashboardWorkActivity
                          selectedDate={selectedDate}
                          isViewingToday={isViewingToday}
                          demoMode={demoMode}
                          uk={uk}
                          refreshTick={refreshTick}
                        />
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          ))}
          {showSleep && (
            <DashboardSleepCard
              sleep={sleep}
              showSleepPhases={showSleepPhases}
              intlLocale={intlLocale}
              uk={uk}
              classes={SLEEP_CARD_CLASSES}
            />
          )}
          {showRestingHeartRate && (
            <DashboardHeartRateCard
              latestBpm={restingHeartRate.latestBpm}
              timestamp={restingHeartRate.timestamp}
              isViewingToday={isViewingToday}
              selectedDate={selectedDate}
              todayDate={todayDate}
              intlLocale={intlLocale}
              uk={uk}
              classes={HEART_RATE_CARD_CLASSES}
            />
          )}
        </div>
      </section>
    </main>
  );
}

const LinkBrand = memo(function LinkBrand({ uk }: { uk: boolean }) {
  return (
    <Link
      className={styles.brand}
      href="/dashboard"
      title={uk ? "BodyCast — панель здоров’я, харчування та тренувань" : "BodyCast — daily health, nutrition, and training console"}
    >
      BodyCast<span>{uk ? "Панель здоров’я" : "Health console"}</span>
    </Link>
  );
});
