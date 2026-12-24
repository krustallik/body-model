"use client";

import { fetchCurrentModelRead, ModelRefreshPendingError } from "@/lib/model-refresh-read";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { HelpTip } from "@/components/help-tip";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
import { useHealthSyncPreferences } from "@/components/use-health-sync-preferences";
import { SimpleForecastPanel } from "./simple-forecast-panel";
import type { ModelStatusDto, UnknownIntervalDto } from "@/modules/model-episodes/model-episode.types";
import { MODEL_SOFT_STALE_MAX_DAYS, type ModelFreshness } from "@/modules/model-episodes/model-freshness";
import type { ForecastBlockedResult, ForecastResult } from "@/modules/model-forecast/forecast.types";
import { forecastChartLabels } from "@/modules/model-forecast/forecast-chart-data";
import {
  buildForecastRequest,
  beginForecastRequest,
  blockedPresentation,
  DEFAULT_PLAN,
  engineScenarioMode,
  FORECAST_HORIZONS,
  formatDate,
  formatValue,
  initializationFailureMessage,
  modelNeedsRecalculation,
  isCurrentForecastRequest,
  localCalendarDate,
  withMinimumVisibleLoading,
  noActiveModelPresentation,
  recalculateModelPresentation,
  summarizeEndpoint,
  summarizeEnergyOverPeriod,
  type ForecastHorizon,
  type ForecastMetric,
  type PlanValues,
  type ScenarioMode,
} from "@/modules/model-forecast/forecast-ui";
import type { ProvenanceChip } from "@/modules/provenance/provenance-presentation";
import { EMPTY_CALORIE_SCHEDULE, isCaloriePeriodComplete, isCalorieSchedule, type CalorieSchedule } from "@/modules/planning-scenario/calorie-schedule";
import { CaloriePeriods } from "./calorie-periods";
import { ForecastChart } from "./forecast-chart";
import { NumberField } from "./number-field";
import { attachObservedBodyFatPercent } from "./forecast-chart-measurements";
import styles from "./forecast.module.css";
import { isForecastBrowserSettings } from "@/modules/browser-settings/planning-settings";
import { FORECAST_RESULT_CACHE_KEY, readResultCache, writeResultCache } from "@/modules/browser-settings/result-cache";
import type { RecentHabitsSummary } from "@/modules/model-forecast/recent-habits";
import { hasMissingModelPrerequisites, ModelPrerequisitesNotice, type ModelPrerequisitesView } from "@/components/model-prerequisites-notice";
import { FORECAST_SETTINGS_KEY, readBrowserSettings, resetBrowserSettings, writeBrowserSettings } from "@/modules/browser-settings/versioned-settings";

type HistoricalDay = {
  date: string;
  modeledWeightKg: number | null;
  filteredWeightKg?: number | null;
  fatMassKg: number | null;
  leanTissueKg: number | null;
  glycogenAssociatedMassKg: number | null;
  dataQuality: string;
  nutritionSource?: string | null;
  workoutFeedObserved?: boolean | null;
  missingFields?: string[];
};
type ContextProvenance = {
  v7Cache: ProvenanceChip;
  v7Compartments: ProvenanceChip[];
  latestDay: {
    date: string;
    dataQuality: ProvenanceChip | null;
    nutrition: ProvenanceChip | null;
    workoutFeed: ProvenanceChip | null;
  } | null;
};
type Context = {
  status: ModelStatusDto;
  history: HistoricalDay[];
  observedWeights?: Array<{ date: string; weightKg: number; bodyFatPercent?: number | null }>;
  unknownIntervals: UnknownIntervalDto[];
  provenance?: ContextProvenance;
};
type Outcome = (ForecastResult | ForecastBlockedResult) & {
  modelFreshness?: ModelFreshness | null;
  modelRefreshFailure?: { retryAt: string | null } | null;
};
type SubmittedRun = { mode: ScenarioMode; horizon: ForecastHorizon; plan: PlanValues; calories?: CalorieSchedule };
type ForecastAction = "recover" | "recalculate" | "initialize";
type CachedForecast = { outcome: Outcome; context: Context | null; submittedRun: SubmittedRun; planSource: "recent" | "manual" };

function isCachedForecast(value: unknown): value is CachedForecast {
  if (!value || typeof value !== "object") return false;
  const { outcome, submittedRun, planSource } = value as Partial<CachedForecast>;
  return Boolean(outcome && typeof outcome === "object" && typeof (outcome as { status?: unknown }).status === "string"
    && submittedRun && typeof submittedRun === "object" && typeof submittedRun.horizon === "number"
    && typeof submittedRun.mode === "string" && submittedRun.plan && typeof submittedRun.plan === "object"
    && (submittedRun.calories === undefined || isCalorieSchedule(submittedRun.calories))
    && (planSource === "recent" || planSource === "manual"));
}

async function forecastError(response: Response, locale: Locale): Promise<{
  message: string;
  code: string | null;
  reason?: string;
  donorDayCount?: number;
  prerequisites?: ModelPrerequisitesView;
}> {
  const fallback = `Request failed (${response.status})`;
  try {
    const body = await response.json() as {
      error?: string;
      message?: string;
      reason?: string;
      details?: Array<{ message?: string }>;
      prerequisites?: ModelPrerequisitesView;
    };
    const raw = body.message ?? body.details?.[0]?.message ?? body.error?.replaceAll("_", " ") ?? fallback;
    const received = /received\s+(\d+)/i.exec(raw)?.[1];
    if (body.error === "initialization_failed") {
      return {
        message: initializationFailureMessage(body.reason ?? body.message, locale),
        code: body.error,
        reason: body.reason,
      };
    }
    const messages: Record<string, string> = locale === "uk" ? {
      no_active_episode: "Активної моделі ще немає. Запустіть модель тут, якщо вага й калорії вже є в історії.",
      forecast_unavailable: body.reason === "missing-weight" ? "Додайте хоча б одне вимірювання ваги — тоді BodyCast зможе побудувати стартовий прогноз." : "Заповніть профіль, щоб BodyCast міг побудувати стартовий прогноз.",
      insufficient_scenario_evidence: "Історії мало, тому діапазон прогнозу буде ширшим. Оберіть план або додайте дані, щоб зробити його точнішим.",
      recovery_required: "Спочатку перерахуйте модель — вона сама оцінить стан після пропуску.",
    } : {
      no_active_episode: "There is no active model yet. Start the model here if weight and calories are already in your history.",
      forecast_unavailable: body.reason === "missing-weight" ? "Add at least one weight measurement so BodyCast can build a starter forecast." : "Complete your profile so BodyCast can build a starter forecast.",
      operation_in_progress: "A forecast is already being calculated. Try again in a moment.",
      recovery_required: "Recalculate the model first — it will estimate state after the data gap automatically.",
    };
    if (locale === "uk" && body.error === "operation_in_progress") {
      return { message: "Прогноз уже розраховується. Спробуйте ще раз за мить.", code: body.error };
    }
    return {
      message: (body.error && messages[body.error]) || raw,
      code: body.error ?? null,
      ...(received ? { donorDayCount: Number(received) } : {}),
      ...(body.prerequisites ? { prerequisites: body.prerequisites } : {}),
    };
  } catch { return { message: fallback, code: null }; }
}

const MAX_OPERATION_RETRIES = 10;

function waitForOperationRetry(signal: AbortSignal, delayMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("The operation was aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new DOMException("The operation was aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchForecastResponse(payload: unknown, signal: AbortSignal): Promise<Response> {
  for (let retries = 0; ; retries += 1) {
    const response = await fetch("/api/forecast", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    if (response.status !== 429 || retries >= MAX_OPERATION_RETRIES) return response;
    const body = await response.clone().json().catch(() => null) as { error?: string } | null;
    if (body?.error !== "operation_in_progress") return response;
    const retryAfterSeconds = Number(response.headers.get("retry-after"));
    const delayMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? Math.min(5_000, Math.max(250, retryAfterSeconds * 1_000))
      : 1_000;
    await waitForOperationRetry(signal, delayMs);
  }
}

function formatDateTime(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

function FullForecastClient() {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const noActiveModelCopy = noActiveModelPresentation(locale);
  const recalculateCopy = recalculateModelPresentation(locale);
  const scenarios: Array<{ mode: ScenarioMode; label: string; hint: string }> = [
    { mode: "recent-behavior", label: uk ? "Як останнім часом" : "As lately", hint: uk ? "Бере ваші недавні дні з їжею й рухом і повторює схожий ритм." : "Uses your recent food-and-movement days and repeats a similar rhythm." },
    { mode: "fixed", label: uk ? "Точно за планом" : "Exact daily plan", hint: uk ? "Кожен день іде рівно за вашим планом, без відхилень." : "Every day follows your plan exactly, with no day-to-day drift." },
    { mode: "target-centered", label: uk ? "План з невеликими відхиленнями" : "Plan with small drift", hint: uk ? "В цілому за планом, але з реалістичними щоденними коливаннями." : "Mostly on plan, with realistic day-to-day ups and downs." },
  ];
  const scenarioLabel = (selectedMode: ScenarioMode) => scenarios.find((scenario) => scenario.mode === selectedMode)?.label ?? selectedMode;
  const metrics: Array<{ key: ForecastMetric; label: string }> = [
    { key: "physiologicalBodyWeightKg", label: uk ? "Вага" : "Weight" },
    { key: "fatMassKg", label: uk ? "Жир" : "Fat" },
    { key: "leanTissueKg", label: uk ? "М’язи й інше без жиру" : "Lean (non-fat) mass" },
    { key: "glycogenAssociatedMassKg", label: uk ? "Запаси вуглеводів + вода" : "Carb stores + water" },
  ];
  const [horizon, setHorizon] = useState<ForecastHorizon>(30);
  const [mode, setMode] = useState<ScenarioMode>("recent-behavior");
  const [metric, setMetric] = useState<ForecastMetric>("physiologicalBodyWeightKg");
  const [chartHistoryRange, setChartHistoryRange] = useState<"recent" | "full">("recent");
  const [plan, setPlan] = useState<PlanValues>(DEFAULT_PLAN);
  const [calories, setCalories] = useState<CalorieSchedule>(EMPTY_CALORIE_SCHEDULE);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [context, setContext] = useState<Context | null>(null);
  const [submittedRun, setSubmittedRun] = useState<SubmittedRun | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState<ForecastAction | null>(null);
  const [actionComplete, setActionComplete] = useState<"available" | "unavailable" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [prerequisites, setPrerequisites] = useState<ModelPrerequisitesView | null>(null);
  const requestRef = useRef({ current: 0 });
  const controllerRef = useRef<AbortController | null>(null);
  const actionRef = useRef(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [habits, setHabits] = useState<RecentHabitsSummary | null>(null);
  const [habitsLoading, setHabitsLoading] = useState(false);
  // "recent" while the form shows the last days' values; "manual" after any edit.
  const [planSource, setPlanSource] = useState<"recent" | "manual">("recent");
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const planSourceRef = useRef<"recent" | "manual">("recent");
  useEffect(() => { planSourceRef.current = planSource; }, [planSource]);
  const [settingsReady, setSettingsReady] = useState(false);
  const skipSettingsWrite = useRef(false);

  const runForecast = useCallback(async (selectedMode = mode, selectedHorizon = horizon, selectedPlan = plan) => {
    // "As lately" repeats the recent average; the calorie periods belong to the planned modes.
    const selectedCalories = selectedMode === "recent-behavior" ? undefined : calories;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestId = beginForecastRequest(requestRef.current);
    setLoading(true);
    setActionComplete(null);
    setError(null);
    setErrorCode(null);
    try {
      const payload = await withMinimumVisibleLoading((async () => {
        // Wait using GET while a durable writer owns publication. Never
        // compete with it by repeatedly POSTing another recalculation.
        await fetchCurrentModelRead(`/api/forecast/context?locale=${locale}`, {
          signal: controller.signal,
          onPending: () => setError(uk ? "Модель оновлюється. Перевіряємо готовність…" : "Model updating. Checking readiness…"),
        });
        if (isCurrentForecastRequest(requestRef.current, requestId)) setError(null);
        // Forecast may persist DailyModelState first; load context afterward so diagnostics stay in sync.
        const forecastResponse = await fetchForecastResponse(
          buildForecastRequest(engineScenarioMode(selectedMode), selectedHorizon, selectedPlan, localCalendarDate(), selectedCalories),
          controller.signal,
        );
        const contextResponse = await fetch(`/api/forecast/context?locale=${locale}`, { cache: "no-store", signal: controller.signal });
        const nextContextResponse = contextResponse.ok ? await contextResponse.json() as Context : null;
        const nextContext = nextContextResponse
          ? {
            ...nextContextResponse,
            observedWeights: await attachObservedBodyFatPercent(nextContextResponse.observedWeights ?? [], controller.signal),
          }
          : null;
        if (!forecastResponse.ok) {
          const issue = await forecastError(forecastResponse, locale);
          const error = new Error(issue.message) as Error & {
            forecastIssue?: typeof issue;
            nextContext?: Context | null;
          };
          error.forecastIssue = issue;
          error.nextContext = nextContext;
          throw error;
        }
        const nextOutcome = await forecastResponse.json() as Outcome;
        return { nextOutcome, nextContext };
      })());
      if (!isCurrentForecastRequest(requestRef.current, requestId)) return false;
      setOutcome(payload.nextOutcome);
      setContext(payload.nextContext);
      setSubmittedRun({ mode: selectedMode, horizon: selectedHorizon, plan: { ...selectedPlan }, calories });
      setSettingsDirty(false);
      setCachedAt(null);
      if (payload.nextOutcome.status === "ok" || payload.nextOutcome.status === "degraded" || payload.nextOutcome.status === "insufficient-scenario-evidence") {
        writeResultCache(FORECAST_RESULT_CACHE_KEY, {
          outcome: payload.nextOutcome,
          context: payload.nextContext,
          submittedRun: { mode: selectedMode, horizon: selectedHorizon, plan: { ...selectedPlan }, calories },
          planSource: planSourceRef.current,
        });
      }
      return payload.nextOutcome.status === "ok"
        || payload.nextOutcome.status === "degraded"
        || payload.nextOutcome.status === "insufficient-scenario-evidence";
    } catch (runError) {
      if (controller.signal.aborted) return null;
      if (!isCurrentForecastRequest(requestRef.current, requestId)) return null;
      const issue = runError && typeof runError === "object" && "forecastIssue" in runError
        ? (runError as { forecastIssue?: Awaited<ReturnType<typeof forecastError>>; nextContext?: Context | null }).forecastIssue
        : undefined;
      const nextContext = runError && typeof runError === "object" && "nextContext" in runError
        ? (runError as { nextContext?: Context | null }).nextContext
        : undefined;
      if (nextContext) setContext(nextContext);
      if (issue) {
        setErrorCode(issue.code);
        setPrerequisites(issue.prerequisites ?? null);
      }
      setError(runError instanceof ModelRefreshPendingError
        ? (uk ? "Розрахунок ще триває. Повторіть перевірку готовності." : "The calculation is still updating. Check readiness again.")
        : runError instanceof Error ? runError.message : uk ? "Не вдалося побудувати прогноз" : "Could not run forecast");
      return null;
    } finally {
      if (isCurrentForecastRequest(requestRef.current, requestId)) setLoading(false);
    }
  }, [calories, horizon, locale, mode, plan, uk]);

  const loadRecentHabits = useCallback(async (): Promise<RecentHabitsSummary | null> => {
    setHabitsLoading(true);
    try {
      const response = await fetch("/api/forecast/recent-habits", { cache: "no-store" });
      if (!response.ok) { setHabits(null); return null; }
      const body = await response.json() as RecentHabitsSummary;
      setHabits(body);
      return body;
    } catch {
      setHabits(null);
      return null;
    } finally {
      setHabitsLoading(false);
    }
  }, []);

  // Fills the form with the last days' averages, replacing any manual edits. It never builds a forecast.
  // Without enough complete days there is nothing to average, so the form falls back to the defaults.
  const applyRecentHabits = useCallback(async () => {
    const summary = await loadRecentHabits();
    if (summary === null) return;
    setPlanSource("recent");
    setPlan(summary.status === "ok" ? summary.plan : { ...DEFAULT_PLAN });
    setSettingsDirty(true);
  }, [loadRecentHabits]);

  useEffect(() => {
    const persisted = readBrowserSettings(FORECAST_SETTINGS_KEY, isForecastBrowserSettings);
    const cached = readResultCache(FORECAST_RESULT_CACHE_KEY, isCachedForecast);
    const timer = window.setTimeout(() => {
      if (cached) {
        const run = cached.value.submittedRun;
        setHorizon(run.horizon as ForecastHorizon);
        setMode(run.mode);
        setPlan(run.plan);
        setCalories(run.calories ?? EMPTY_CALORIE_SCHEDULE);
        setPlanSource(cached.value.planSource);
        setOutcome(cached.value.outcome);
        setContext(cached.value.context);
        setSubmittedRun(run);
        setCachedAt(cached.savedAt);
        void loadRecentHabits();
      } else {
        const initialMode = persisted?.mode ?? "recent-behavior";
        if (persisted) {
          setHorizon(persisted.horizon);
          setMode(initialMode);
          setPlan(persisted.plan);
          setCalories(persisted.calories ?? EMPTY_CALORIE_SCHEDULE);
        }
        if (initialMode === "recent-behavior") void applyRecentHabits();
        else void loadRecentHabits();
      }
      setSettingsReady(true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controllerRef.current?.abort();
    };
  // Intentional: restore once on mount. Nothing here builds a forecast.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!settingsReady) return;
    if (skipSettingsWrite.current) { skipSettingsWrite.current = false; return; }
    // While the form mirrors the recent days it is derived data: keep only the horizon.
    const derived = mode === "recent-behavior" && planSource === "recent";
    const hasCalories = calories.weekendCaloriesKcal !== null || calories.periods.length > 0;
    if (derived && horizon === 30 && !hasCalories) { resetBrowserSettings(FORECAST_SETTINGS_KEY); return; }
    const settings = { horizon, mode, plan: derived ? { ...DEFAULT_PLAN } : plan, ...(hasCalories ? { calories } : {}) };
    if (isForecastBrowserSettings(settings)) writeBrowserSettings(FORECAST_SETTINGS_KEY, settings);
  }, [calories, horizon, mode, plan, planSource, settingsReady]);

  function invalidateDisplayedForecast() {
    controllerRef.current?.abort();
    beginForecastRequest(requestRef.current);
    setLoading(false);
    setError(null);
    setErrorCode(null);
    setSettingsDirty(true);
  }
  function selectHorizon(next: ForecastHorizon) {
    setHorizon(next);
    invalidateDisplayedForecast();
  }
  function selectMode(next: ScenarioMode) {
    setMode(next);
    invalidateDisplayedForecast();
    // Every return to "As lately" recalculates from the latest days and overwrites manual edits.
    if (next === "recent-behavior") void applyRecentHabits();
  }
  function updatePlan<K extends keyof PlanValues>(key: K, value: PlanValues[K]) {
    setPlan({ ...plan, [key]: value });
    setPlanSource("manual");
    invalidateDisplayedForecast();
  }
  function updateCalories(next: CalorieSchedule) {
    setCalories(next);
    invalidateDisplayedForecast();
  }
  function resetSettings() {
    if (calories.periods.length > 0 && !window.confirm(uk ? "Скинути налаштування разом із періодами калорій?" : "Reset the settings and the calorie periods?")) return;
    setCalories(EMPTY_CALORIE_SCHEDULE);
    resetBrowserSettings(FORECAST_SETTINGS_KEY);
    skipSettingsWrite.current = true;
    setHorizon(30);
    setMode("recent-behavior");
    setPlan({ ...DEFAULT_PLAN });
    invalidateDisplayedForecast();
    void applyRecentHabits();
  }
  async function runAction(action: ForecastAction) {
    if (actionRef.current) return;
    actionRef.current = true;
    setActionLoading(action);
    setActionComplete(null);
    setError(null);
    setErrorCode(null);
    try {
      const response = await fetch("/api/forecast/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) {
        const issue = await forecastError(response, locale);
        setError(issue.message);
        setErrorCode(issue.code);
        setPrerequisites(issue.prerequisites ?? null);
        return;
      }
      const forecastUpdated = await runForecast();
      if (forecastUpdated !== null) setActionComplete(forecastUpdated ? "available" : "unavailable");
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : uk ? "Не вдалося перерахувати модель." : "Could not recalculate the model.");
    } finally {
      actionRef.current = false;
      setActionLoading(null);
    }
  }

  const result = outcome?.status === "ok" || outcome?.status === "degraded" || outcome?.status === "insufficient-scenario-evidence" ? outcome : null;
  // Freshness is informational: a behind model is never a blocker, and the note never implies a replay.
  const freshnessNote = outcome?.modelFreshness && (outcome.modelFreshness.band === "soft-stale" || outcome.modelFreshness.band === "stale")
    ? outcome.modelFreshness
    : null;
  const blockedOutcome = outcome?.status === "initial-state-unreliable" || outcome?.status === "initial-state-unavailable" ? outcome : null;
  const blockedCopy = blockedOutcome ? blockedPresentation(blockedOutcome, locale) : null;
  const endpoint = result ? summarizeEndpoint(result, metric) : null;
  const energy = result ? summarizeEnergyOverPeriod(result) : null;
  const observedStartWeight = context?.observedWeights?.at(-1)?.weightKg ?? null;
  const startWeight = result?.experimentalCurrent?.modeledWeightKg
    ?? observedStartWeight
    ?? context?.status.currentFilteredWeightKg
    ?? context?.status.currentPredictedWeightKg
    ?? null;
  const metricLabel = metrics.find((item) => item.key === metric)?.label ?? "Estimate";
  const chartLabels = forecastChartLabels(locale, metric, result?.forecastVersion === "experimental-forecast-v1");
  const showStartModel = errorCode === "no_active_episode" || errorCode === "initialization_failed";
  const busy = loading || actionLoading !== null;
  const planned = mode !== "recent-behavior";
  const caloriesIncomplete = planned && !calories.periods.every(isCaloriePeriodComplete);
  const needsRecalculation = modelNeedsRecalculation(context?.status ?? null);
  const hasForecastResult = Boolean(result);
  const showPreviousForecastNotice = Boolean(result && (
    settingsDirty
    || (submittedRun !== null && submittedRun.mode !== mode)
    || result.horizonDays !== horizon
  ));
  // The forecast surface remains usable even when the persisted production
  // episode is missing or initialization is incomplete. In that case the
  // bootstrap/previous result and all controls stay visible; the error is only
  // an informational notice rather than a blocking empty state.
  const showRecalculate = true;

  return (
    <main className={styles.page}>
      <div className={styles.topbar}><Link className={styles.brand} href="/dashboard">BodyCast<span>{uk ? "Прогноз фізіології" : "Physiology forecast"}</span></Link><AppNav active="forecast" /></div>
      <header className={styles.hero}>
        <div><h1>{uk ? "Прогноз ваги й складу тіла" : "Weight and body-composition forecast"}</h1></div>
        <div className={styles.readiness} role="status" aria-live="polite" aria-busy={busy}><span className={result ? styles.readyDot : styles.waitingDot} />{busy ? (actionLoading === "initialize" ? noActiveModelCopy.loadingAction : (uk ? "Рахуємо…" : "Calculating…")) : cachedAt ? (uk ? `Розраховано раніше · ${formatDateTime(cachedAt, locale)}` : `Calculated earlier · ${formatDateTime(cachedAt, locale)}`) : result ? (uk ? "Прогноз готовий" : "Forecast ready") : (uk ? "Очікує запуску" : "Waiting to run")}</div>
      </header>

      <div className={styles.forecastLayout}>
      <section className={styles.controlPanel} aria-label={uk ? "Налаштування сценарію" : "Scenario settings"}>
        <div className={styles.stepHeading}><span aria-hidden="true">↺</span> <button className={styles.resetButton} type="button" disabled={busy} onClick={resetSettings}>{uk ? "Скинути налаштування" : "Reset settings"}</button></div>
        <section className={styles.controlStep} aria-labelledby="forecast-horizon-heading"><div className={styles.stepHeading}><span>01</span><div><h2 id="forecast-horizon-heading">{uk ? "Період прогнозу" : "Forecast horizon"}</h2></div></div><div className={styles.segmented} aria-label={uk ? "Кількість днів" : "Number of days"}>{FORECAST_HORIZONS.map((days) => <button type="button" key={days} aria-pressed={horizon === days} onClick={() => selectHorizon(days)}>{days < 365 ? `${days}${uk ? "д" : "d"}` : (uk ? "1р" : "1y")}</button>)}</div></section>
        <section className={styles.controlStep} aria-labelledby="forecast-mode-heading"><div className={styles.stepHeading}><span>02</span><div><h2 id="forecast-mode-heading">{uk ? "Що відбуватиметься далі?" : "What happens next?"}</h2></div></div><div className={styles.scenarioGrid}>{scenarios.map((scenario) => <button type="button" key={scenario.mode} aria-pressed={mode === scenario.mode} onClick={() => selectMode(scenario.mode)}><strong>{scenario.label}</strong></button>)}</div></section>

        {mode === "recent-behavior" && <p className={styles.recentNotice} role="status">{habitsLoading ? (uk ? "Рахуємо значення за останні дні…" : "Reading your recent days…") : habits?.status === "ok" ? (planSource === "recent" ? (uk ? `Значення з ваших останніх днів (повних днів: ${habits.eligibleDays} з ${habits.windowDays}).${habits.activityDays ? ` Рух, тренування й робота: за ${habits.activityDays} повних днів.` : ""}` : `Values from your recent days (${habits.eligibleDays} complete of ${habits.windowDays}).${habits.activityDays ? ` Movement, training and work: ${habits.activityDays} complete days.` : ""}`) : (uk ? "Значення змінено вручну." : "Values edited by hand.")) : habits?.status === "insufficient" ? (uk ? `Замало повних днів (${habits.eligibleDays} з ${habits.windowDays}): введіть значення вручну.` : `Not enough complete days (${habits.eligibleDays} of ${habits.windowDays}): enter the values by hand.`) : (uk ? "Не вдалося прочитати останні дні: введіть значення вручну." : "Could not read your recent days: enter the values by hand.")}{planSource === "manual" && <> <button type="button" className={styles.resetButton} disabled={busy || habitsLoading} onClick={() => void applyRecentHabits()}>{uk ? "Скинути до останніх днів" : "Reset to recent days"}</button></>}</p>}
        <form className={styles.planForm} onSubmit={(event: FormEvent) => { event.preventDefault(); void runForecast(); }}>
          <fieldset className={styles.controlStep}><legend className={styles.visuallyHidden}>{uk ? "03 Щоденне харчування" : "03 Daily nutrition"}</legend><div className={styles.stepHeading}><span>03</span><div><h2>{uk ? "Заплановане харчування" : "Planned nutrition"}</h2></div></div><div className={styles.formGrid}>
            <NumberField label={uk ? "Енергія" : "Energy"} unit={uk ? "ккал" : "kcal"} help={uk ? "Заплановані середні калорії на один день. Візьміть значення з вашого харчового трекера; макроси нижче мають належати цьому самому дню." : "Planned average calories per day. Use your food tracker; the macros below should describe that same day."} value={plan.caloriesKcal} max={20000} onChange={(value) => updatePlan("caloriesKcal", value)} />
            <NumberField label={uk ? "Білки" : "Protein"} unit={uk ? "г" : "g"} value={plan.proteinG} max={1000} onChange={(value) => updatePlan("proteinG", value)} />
            <NumberField label={uk ? "Жири" : "Fat"} unit={uk ? "г" : "g"} value={plan.fatG} max={1000} onChange={(value) => updatePlan("fatG", value)} />
            <NumberField label={uk ? "Вуглеводи" : "Carbs"} unit={uk ? "г" : "g"} value={plan.carbsG} max={2000} onChange={(value) => updatePlan("carbsG", value)} />
          </div>
          {planned
            ? <CaloriePeriods plan={plan} schedule={calories} intake={habits?.status === "ok" ? habits.intake ?? null : null} today={localCalendarDate()} horizonDays={horizon} locale={locale} onChange={updateCalories} />
            : <p className={styles.runHelp}>{uk ? "Різні калорії по періодах і у вихідні можна задати в режимах «за планом»." : "Calorie periods and weekend calories are available in the plan modes."}</p>}
          </fieldset>
          <fieldset className={styles.controlStep}><legend className={styles.visuallyHidden}>{uk ? "04 Майбутня активність" : "04 Future activity"}</legend><div className={styles.stepHeading}><span>04</span><div><h2>{uk ? "Майбутня активність" : "Future activity"}</h2></div></div><div className={styles.formGrid}>
            <NumberField label={uk ? "Середні кроки" : "Average steps"} unit={uk ? "на день" : "per day"} help={uk ? "Кроки перетворюються на приблизну активність усередині розрахунку." : "Steps are converted to approximate activity inside the calculation."} value={plan.averageStepsPerDay} max={100000} step={100} onChange={(value) => updatePlan("averageStepsPerDay", value)} />
            <NumberField label={uk ? "Силових тренувань" : "Strength sessions"} unit={uk ? "на тиждень" : "per week"} value={plan.strengthDaysPerWeek} max={7} onChange={(value) => updatePlan("strengthDaysPerWeek", value)} />
            <NumberField label={uk ? "Силове заняття" : "Strength session"} unit={uk ? "хв" : "min"} value={plan.strengthTrainingMinutes} max={600} onChange={(value) => updatePlan("strengthTrainingMinutes", value)} />
            <NumberField label={uk ? "Інші тренування" : "Other sessions"} unit={uk ? "на тиждень" : "per week"} value={plan.otherTrainingDaysPerWeek} max={7} onChange={(value) => updatePlan("otherTrainingDaysPerWeek", value)} />
            <NumberField label={uk ? "Інше тренування" : "Other session"} unit={uk ? "хв" : "min"} value={plan.otherTrainingMinutes} max={600} onChange={(value) => updatePlan("otherTrainingMinutes", value)} />
          </div></fieldset>
          <fieldset className={styles.controlStep}><legend className={styles.visuallyHidden}>{uk ? "05 Робочий графік" : "05 Work schedule"}</legend><div className={styles.stepHeading}><span>05</span><div><h2>{uk ? "Робочий графік" : "Work schedule"}</h2></div></div><label className={styles.toggle}><input type="checkbox" checked={plan.plannedWork} onChange={(event) => updatePlan("plannedWork", event.currentTarget.checked)} /><span>{uk ? "Враховувати робочі дні" : "Include work days"}</span></label>
            {plan.plannedWork && <div className={styles.formGrid}>
              <NumberField label={uk ? "Робочих днів" : "Work days"} unit={uk ? "на тиждень" : "per week"} value={plan.workDaysPerWeek} min={1} max={7} onChange={(value) => updatePlan("workDaysPerWeek", value)} />
              <label className={styles.field}><span>{uk ? "Інтенсивність роботи" : "Work intensity"}</span><select value={plan.workCategory} onChange={(event) => updatePlan("workCategory", event.currentTarget.value as PlanValues["workCategory"])}><option value="standingLight">{uk ? "Дуже легка / переважно очікування" : "Very light / mostly waiting"}</option><option value="manualLight">{uk ? "Легке переміщення / пакування" : "Light handling / packing"}</option><option value="standingLightModerate">{uk ? "Активна легка ручна робота" : "Active light manual work"}</option><option value="manualModerate">{uk ? "Помірна ручна робота" : "Moderate handling"}</option></select></label>
              <NumberField label={uk ? "Зміна" : "Shift"} unit={uk ? "год" : "hours"} value={plan.shiftHours} min={0.1} max={24} step={0.25} onChange={(value) => updatePlan("shiftHours", value)} />
              <NumberField label={uk ? "Перерви" : "Breaks"} unit={uk ? "год" : "hours"} value={plan.breakHours} max={plan.shiftHours} step={0.25} onChange={(value) => updatePlan("breakHours", value)} />
            </div>}
          </fieldset>
        </form>
        <div className={styles.actionPanel}>
        <div className={styles.runRow}>
          <button className={styles.runButton} type="button" aria-busy={busy} disabled={busy || caloriesIncomplete} onClick={() => void runForecast()}>{loading ? (uk ? "Запустити оновлений прогноз" : "Run updated forecast") : (uk ? "Побудувати прогноз" : "Run forecast")}</button>
          {showRecalculate && <button className={needsRecalculation ? styles.recalculateButtonPrimary : styles.recalculateButton} type="button" aria-busy={actionLoading === "recalculate"} disabled={actionLoading !== null} onClick={() => void runAction("recalculate")}>{actionLoading === "recalculate" ? recalculateCopy.loadingAction : recalculateCopy.action}</button>}
        </div>
        {settingsDirty && result && <p className={styles.runHelp}>{uk ? "Параметри змінено: натисніть «Побудувати прогноз»." : "Settings changed: press “Run forecast”."}</p>}
          {actionComplete && <p className={styles.actionComplete} role="status" aria-live="polite">{actionComplete === "available"
            ? (uk ? "Модель перераховано, прогноз оновлено." : "Model recalculated and forecast updated.")
            : (uk ? "Модель перераховано, але прогноз поки недоступний." : "Model recalculated, but the forecast is still unavailable.")}</p>}
        </div>
      </section>
      {result && endpoint && <section className={styles.chartPanel}>
          <div className={styles.chartHeader}><div><h2>{uk ? "Як може змінюватись тіло" : "How the body may change"} <HelpTip label={uk ? "Пояснення оцінки й прогнозу" : "About model estimate and forecast"}>{uk ? "Історична оцінка моделі враховує вимірювання, доступні на той час, тому може бути близькою до ваги з вагів. Це не прогноз, зроблений до вимірювання. Прогноз стартує від вашої згладженої ранкової ваги: одне випадкове показання терезів його не зсуває. Дата прогнозу означає кінець дня, тому порівнюйте її з вагою наступного ранку. Смуга враховує похибку терезів і можливу помилку витрати." : "The historical model estimate uses measurements available at that time, so it may be close to scale weight. It is not a forecast made before the measurement. The forecast starts from your smoothed morning weight, so one odd reading does not shift it. A forecast date means the end of that day: compare it with the next morning's weight. The range includes scale error and a possible error in your burn."}</HelpTip></h2></div><div className={styles.chartTools}><div className={styles.historyRange} role="group" aria-label={uk ? "Вікно історії на графіку" : "Chart history window"}><button type="button" aria-pressed={chartHistoryRange === "recent"} onClick={() => setChartHistoryRange("recent")}>{uk ? "Остання історія" : "Recent history"}</button><button type="button" aria-pressed={chartHistoryRange === "full"} onClick={() => setChartHistoryRange("full")}>{uk ? "Повна історія" : "Full history"}</button></div><div className={styles.metricTabs}>{metrics.map((item) => <button type="button" key={item.key} aria-pressed={metric === item.key} onClick={() => setMetric(item.key)}>{item.label}</button>)}</div></div></div>
          <div className={styles.legend} aria-label={uk ? "Легенда графіка" : "Chart legend"}>
            {metric === "physiologicalBodyWeightKg" ? <>
              <span><i className={styles.observedKey} />{chartLabels.measuredWeight}</span>
              <span><i className={styles.historyKey} />{chartLabels.modelEstimate}</span>
            </> : metric === "fatMassKg" ? <>
              <span><i className={styles.observedKey} />{chartLabels.measuredFatMass}</span>
              <span><i className={styles.historyKey} />{chartLabels.historicalEstimate}</span>
            </> : <span><i className={styles.historyKey} />{chartLabels.historicalEstimate}</span>}
            <span><i className={styles.medianKey} />{uk ? "Майбутній прогноз" : "Future forecast"}</span>
            {result.forecastVersion === "experimental-forecast-v1"
              ? <span><i className={styles.outerKey} />{chartLabels.engineeringRange}</span>
              : <>
                <span><i className={styles.innerKey} />{uk ? "25–75% прогнозу" : "25–75% forecast interval"}</span>
                <span><i className={styles.outerKey} />{uk ? "5–95% прогнозу" : "5–95% forecast interval"}</span>
              </>}
          </div>
          <ForecastChart result={result} metric={metric} history={context?.history ?? []} observedWeights={context?.observedWeights ?? []} locale={locale} historyWindowDays={chartHistoryRange === "recent" ? 21 : null} />
        </section>}
      <div className={styles.outcomeColumn}>

      {result && showPreviousForecastNotice && <section className={styles.notice} role="status">
        <strong>{uk ? "Поки показано попередній розрахунок." : "The previous forecast is still shown."}</strong>
        <span>{uk
          ? `Він побудований у режимі «${scenarioLabel(result.scenarioProvenance.mode)}», на ${result.horizonDays} днів. Зараз вибрано «${scenarioLabel(mode)}», на ${horizon} днів. Результат і припущення нижче належать попередньому розрахунку.`
          : `It used “${scenarioLabel(result.scenarioProvenance.mode)}” for ${result.horizonDays} days. The current selection is “${scenarioLabel(mode)}” for ${horizon} days. The result and assumptions below belong to the previous run.`}</span>
      </section>}


      {error && showStartModel && !hasForecastResult && <section className={styles.blocked} role="alert">
        <p className={styles.eyebrow}>{noActiveModelCopy.eyebrow}</p>
        <h2>{noActiveModelCopy.title}</h2>
        {hasMissingModelPrerequisites(prerequisites)
          ? <ModelPrerequisitesNotice prerequisites={prerequisites} uk={uk} classNames={{ list: styles.needsList }} />
          : <p>{error}</p>}
        <div className={styles.actions}>
          <button type="button" disabled={actionLoading !== null} aria-busy={actionLoading === "initialize"} onClick={() => void runAction("initialize")}>
            {actionLoading === "initialize" ? noActiveModelCopy.loadingAction : noActiveModelCopy.primaryAction}
          </button>
          <Link href="/history">{noActiveModelCopy.addObservations}</Link>
        </div>
      </section>}

      {error && !showStartModel && !hasForecastResult && <section className={styles.blocked} role="alert"><p className={styles.eyebrow}>{uk ? "Прогноз недоступний" : "Forecast unavailable"}</p><h2>{uk ? "Цей варіант поки неможливо порахувати." : "We can’t calculate this option yet."}</h2>{errorCode === "forecast_unavailable" && hasMissingModelPrerequisites(prerequisites)
        ? <ModelPrerequisitesNotice prerequisites={prerequisites} uk={uk} classNames={{ list: styles.needsList }} />
        : <p>{error}</p>}<div className={styles.actions}>{mode === "recent-behavior" && <button type="button" onClick={() => selectMode("target-centered")}>{uk ? "Спробувати план з відхиленнями" : "Try a plan with drift"}</button>}<Link href="/history">{uk ? "Додати дані" : "Add data"}</Link></div></section>}
      {error && hasForecastResult && <section className={styles.notice} role="status">
        <strong>{uk ? "Показано доступний прогноз" : "Showing the available forecast"}</strong>
        <span>{error}</span>
        {showStartModel && <div className={styles.actions}>
          <button type="button" disabled={actionLoading !== null} aria-busy={actionLoading === "initialize"} onClick={() => void runAction("initialize")}>
            {actionLoading === "initialize" ? noActiveModelCopy.loadingAction : noActiveModelCopy.primaryAction}
          </button>
          <Link href="/history">{noActiveModelCopy.addObservations}</Link>
        </div>}
      </section>}

      {!error && blockedOutcome && blockedCopy && <section className={styles.blocked}><p className={styles.eyebrow}>{uk ? "Потрібна поточна вага моделі" : "Current model weight needed"}</p><h2>{blockedCopy.title}</h2><p>{blockedCopy.detail}</p><div className={styles.actions}><button type="button" disabled={busy} onClick={() => void runAction("recalculate")}>{recalculateCopy.action}</button><Link href="/history">{uk ? "Переглянути історію" : "Review history"}</Link></div></section>}

      {loading && !outcome && !error && <section className={styles.loadingCard} aria-live="polite"><div className={styles.spinner} /><strong>{uk ? "Рахуємо можливі варіанти ваги" : "Calculating possible weight paths"}</strong><span>{uk ? "Кожен варіант стартує від вашої останньої зрозумілої ваги." : "Each path starts from your latest understood weight."}</span></section>}
      {loading && outcome && <div className={styles.updateOverlay} role="status">{uk ? "Оновлюємо прогноз…" : "Updating forecast…"}</div>}
      {!loading && !outcome && !error && <section className={styles.pendingCard}><strong>{uk ? "Прогноз ще не побудовано" : "No forecast yet"}</strong><span>{uk ? "Налаштуйте параметри й натисніть «Побудувати прогноз»." : "Set the parameters and press “Run forecast”."}</span></section>}

      {result && endpoint && <>
        {outcome?.modelRefreshFailure && <section className={`${styles.freshnessNote} ${styles.freshnessStale}`} role="alert" data-refresh-failure="retry-wait">
          <strong>{locale === "uk" ? "Перерахунок моделі не завершився" : "Model recalculation did not finish"}</strong>
          <span>{locale === "uk"
            ? "Прогноз іде від попередньої збереженої моделі. Наступна спроба буде пізніше за розкладом."
            : "The forecast uses the previous saved model. The next attempt runs later on schedule."}</span>
        </section>}
        {freshnessNote && freshnessNote.latestModeledDate && <section className={`${styles.freshnessNote} ${freshnessNote.band === "stale" ? styles.freshnessStale : ""}`} data-freshness={freshnessNote.band}>
          <strong>{freshnessNote.band === "stale"
            ? (uk ? "Модель давно не оновлювалась" : "The model has not been refreshed for a while")
            : (uk ? "Модель відстає від сьогодні" : "The model is a few days behind")}</strong>
          <span>{freshnessNote.band === "stale"
            ? (uk
              ? `Збережено до ${formatDate(freshnessNote.latestModeledDate, undefined, locale)}, понад ${MODEL_SOFT_STALE_MAX_DAYS} днів тому. Прогноз іде від останнього збереженого стану й може бути менш точним.`
              : `Saved through ${formatDate(freshnessNote.latestModeledDate, undefined, locale)}, over ${MODEL_SOFT_STALE_MAX_DAYS} days ago. The forecast starts from the last saved state and may be less accurate.`)
            : (uk
              ? `Збережено до ${formatDate(freshnessNote.latestModeledDate, undefined, locale)}, відставання ${freshnessNote.daysBehind} дн. Прогноз іде від останнього збереженого стану.`
              : `Saved through ${formatDate(freshnessNote.latestModeledDate, undefined, locale)}, ${freshnessNote.daysBehind} days behind. The forecast starts from the last saved state.`)}</span>
        </section>}
        <section className={styles.summaryGrid}>
          <article><span>{uk ? `Очікувана метрика «${metricLabel.toLowerCase()}» на ${formatDate(result.dates.at(-1)!.date, undefined, locale)}` : `Expected ${metricLabel.toLowerCase()} on ${formatDate(result.dates.at(-1)!.date, undefined, locale)}`}</span><strong>{formatValue(endpoint.median, "kg", locale)}</strong><small>{uk ? "Медіанна оцінка" : "Median estimate"}</small></article>
          <article><span>{result.forecastVersion === "experimental-forecast-v1" ? (uk ? "Інженерний діапазон" : "Engineering range") : (uk ? "Імовірний діапазон" : "Likely range")}<HelpTip>{result.forecastVersion === "experimental-forecast-v1" ? (uk ? "Детерміновані межі моделі, не статистичний confidence interval." : "Deterministic model bounds, not a statistical confidence interval.") : (uk ? "Межі 25–75%: половина змодельованих траєкторій опинилася всередині. Це не гарантія і не весь можливий діапазон." : "The 25th–75th percentile range: half of modeled paths landed inside. It is not a guarantee or the full possible range.")}</HelpTip></span><strong>{formatValue(endpoint.p25, "kg", locale)}–{formatValue(endpoint.p75, "kg", locale)}</strong><small>{result.forecastVersion === "experimental-forecast-v1" ? (uk ? "Інженерні межі" : "Engineering bounds") : (uk ? "Середня половина варіантів" : "Middle half of the options")}</small></article>
          <article><span>{result.forecastVersion === "experimental-forecast-v1" ? (uk ? "Широкий інженерний діапазон" : "Wide engineering range") : (uk ? "Ширший можливий діапазон" : "Wider possible range")}</span><strong>{formatValue(endpoint.p05, "kg", locale)}–{formatValue(endpoint.p95, "kg", locale)}</strong><small>{result.forecastVersion === "experimental-forecast-v1" ? (uk ? "Не confidence interval" : "Not a confidence interval") : (uk ? "Більшість варіантів (близько 9 з 10)" : "Most options (about 9 in 10)")}</small></article>
          <article><span>{uk ? "Очікувана зміна ваги" : "Expected weight change"}</span><strong>{metric === "physiologicalBodyWeightKg" && startWeight !== null ? `${endpoint.median - startWeight >= 0 ? "+" : ""}${new Intl.NumberFormat(uk ? "uk-UA" : "en-US", { maximumFractionDigits: 1 }).format(endpoint.median - startWeight)} kg` : "—"}</strong><small>{metric === "physiologicalBodyWeightKg" ? (uk ? "Від поточної оцінки моделі" : "From the current model estimate") : (uk ? "Показується в режимі ваги" : "Shown for weight view")}</small></article>
        </section>
      </>}
      </div>
      </div>
      {result && endpoint && energy && <section className={styles.detailGrid} aria-label={uk ? "Енергія за період" : "Energy over the period"}>
        <article><h2>{uk ? "Енергія за період (середнє на день)" : "Energy over the period (daily average)"}</h2><dl>
          {([
            [uk ? "Скільки з’їли (очікувано)" : "Expected intake", energy.intake],
            [uk ? "Скільки витратили за день" : "Daily burn", energy.tdee],
            [uk ? "Базовий обмін у спокої" : "Resting burn", energy.restingBurn],
            [uk ? "Витрати на рух" : "Movement burn", energy.movementBurn],
          ] as const).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{formatValue(value.median, "kcal", locale)}<small>{formatValue(value.p25, "kcal", locale)}–{formatValue(value.p75, "kcal", locale)}</small></dd></div>)}
        </dl></article>
      </section>}
    </main>
  );
}

/**
 * With phone sync off the full forecast needs data that is not there, so the page
 * shows the simple weight forecast instead. With sync on it is the full forecast.
 */
export function ForecastClient() {
  const { locale } = useI18n();
  const { preferences, loaded } = useHealthSyncPreferences();
  if (!loaded) return <main className={styles.page} aria-busy="true" />;
  if (!preferences.healthSyncEnabled) return <SimpleForecastPanel locale={locale} />;
  return <FullForecastClient />;
}
