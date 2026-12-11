"use client";

import { fetchCurrentModelRead, ModelRefreshPendingError } from "@/lib/model-refresh-read";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppNav } from "@/components/app-nav";
import { HelpTip } from "@/components/help-tip";
import { ModelStateSource } from "@/components/model-state-source";
import { useI18n, type Locale } from "@/i18n/i18n-provider";
import { ForecastChart } from "@/app/forecast/forecast-chart";
import { attachObservedBodyFatPercent } from "@/app/forecast/forecast-chart-measurements";
import { beginForecastRequest, formatDate, formatValue, forecastAccuracyEvidence, isCurrentForecastRequest, type PlanValues } from "@/modules/model-forecast/forecast-ui";
import { forecastChartLabels } from "@/modules/model-forecast/forecast-chart-data";
import type { ModelStatusDto } from "@/modules/model-episodes/model-episode.types";
import type { ProfileDto } from "@/modules/profile/profile.types";
import {
  buildGoalPlanningRequest,
  canOpenGoalPlanner,
  defaultGoalForm,
  initialGoalFormWithRecommendation,
  recommendGoalFormNutrition,
  recommendGoalNutritionAtCalories,
  goalStatusPresentation,
  goalScenarioModeLabel,
  goalWarningLabel,
  probabilityDefinition,
  type GoalFormErrors,
  type GoalFormValues,
} from "@/modules/model-goal-planning/goal-planning-ui";
import type { GoalPlanningResponse } from "@/modules/model-goal-planning/goal-planning.types";
import { minimumGoalDate } from "@/modules/model-target-solver/goal-date";
import styles from "./goal.module.css";
import { goalSettingsFromForm, isGoalBrowserSettings } from "@/modules/browser-settings/planning-settings";
import { GOAL_SETTINGS_KEY, readBrowserSettings, resetBrowserSettings, writeBrowserSettings } from "@/modules/browser-settings/versioned-settings";
import { clearResultCache, GOAL_RESULT_CACHE_KEY, readResultCache, writeResultCache } from "@/modules/browser-settings/result-cache";
import { OCCUPATIONAL_CATEGORIES, type OccupationalCategory } from "@/model/occupational-activity";
import { OccupationalCategoryDescriptions, WorkCategoryHelper } from "@/components/work-category-helper";
import { occupationalCategoryCopy } from "@/modules/work-intervals/occupational-category-copy";

type HistoricalDay = { date: string; modeledWeightKg: number | null; filteredWeightKg: number | null; fatMassKg: number | null; leanTissueKg: number | null; glycogenAssociatedMassKg: number | null; dataQuality: string };
type ObservedWeight = { date: string; weightKg: number; bodyFatPercent?: number | null };
type GoalProfileAttributes = Pick<ProfileDto, "sex" | "dateOfBirth" | "heightCm">;
type Context = { status: ModelStatusDto; latestCompletedLocalDate: string; history: HistoricalDay[]; observedWeights?: ObservedWeight[]; profile?: GoalProfileAttributes | null };

async function responseError(response: Response, locale: Locale): Promise<string> {
  const uk = locale === "uk";
  try {
    const body = await response.json() as { error?: string; message?: string; details?: Array<{ path?: Array<string | number>; message?: string }> };
    if (body.error === "no_active_episode") return uk ? "Немає активної моделі. Спочатку додайте історичні дані й розрахуйте модель." : "There is no active model. Add history and calculate the model first.";
    if (body.error === "invalid_goal_date") return uk ? "Дата цілі має бути пізнішою за останній завершений день у часовому поясі моделі." : "The goal date must be after the latest completed day in the model timezone.";
    if (body.error === "validation_error") return body.details?.map((issue) => `${issue.path?.join(".") || "request"}: ${issue.message}`).join("; ") || (uk ? "Перевірте введені значення." : "Check the submitted values.");
    return body.message ?? (uk ? "Не вдалося розрахувати сценарій цілі." : "Could not calculate the goal scenario.");
  } catch {
    return uk ? `Запит завершився помилкою (${response.status}).` : `Request failed (${response.status}).`;
  }
}

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? <small id={id} className={styles.fieldError}>{message}</small> : null;
}

function MetricExplanation({ children, locale }: { children: ReactNode; locale: Locale }) {
  return <details className={styles.metricExplanation}>
    <summary>{locale === "uk" ? "Як читати" : "How to read"}</summary>
    <p>{children}</p>
  </details>;
}

function TextNumberField({ id, label, value, onChange, error, unit, min, max, step = "any", optional = false, help, helpLabel }: {
  id: string; label: string; value: string; onChange: (value: string) => void; error?: string; unit?: string;
  min?: number; max?: number; step?: number | "any"; optional?: boolean; help?: string; helpLabel?: string;
}) {
  const errorId = `${id}-error`;
  return <label className={styles.field} htmlFor={id}><span>{label}{unit ? ` (${unit})` : ""}{optional ? " · optional" : ""}{help && <HelpTip label={helpLabel}>{help}</HelpTip>}</span><input id={id} name={id} type="number" inputMode="decimal" value={value} min={min} max={max} step={step} required={!optional} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} onChange={(event) => onChange(event.currentTarget.value)} /><FieldError id={errorId} message={error} /></label>;
}

function PlanNumberField({ id, label, value, onChange, unit, min = 0, max, step = 1, help, helpLabel }: {
  id: string; label: string; value: number; onChange: (value: number) => void; unit?: string; min?: number; max?: number; step?: number; help?: string; helpLabel?: string;
}) {
  return <label className={styles.field} htmlFor={id}><span>{label}{unit ? ` (${unit})` : ""}{help && <HelpTip label={helpLabel}>{help}</HelpTip>}</span><input id={id} type="number" inputMode="decimal" value={Number.isNaN(value) ? "" : value} min={min} max={max} step={step} required onChange={(event) => onChange(event.currentTarget.valueAsNumber)} /></label>;
}

function percent(value: number, locale: Locale) {
  return new Intl.NumberFormat(locale === "uk" ? "uk-UA" : "en-US", { style: "percent", maximumFractionDigits: 0 }).format(value);
}

function displayPlanValue(value: number, locale: Locale) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat(locale === "uk" ? "uk-UA" : "en-US", { maximumFractionDigits: 1 }).format(value)
    : "—";
}

function nutritionLimitationText(code: string, uk: boolean): string {
  const text: Record<string, { uk: string; en: string }> = {
    "current-weight-unavailable": { uk: "Поточна вага недоступна, тому білкова оцінка не персоналізована за масою тіла.", en: "Current weight is unavailable, so protein is not personalized to body mass." },
    "target-date-or-weight-incomplete": { uk: "Темп зміни ваги не вдалося оцінити за цими даними.", en: "The requested rate of weight change could not be reviewed from these inputs." },
    "target-date-invalid": { uk: "Дату цілі не вдалося використати для перевірки темпу.", en: "The goal date could not be used to review the requested pace." },
    "target-rate-review": { uk: "Заданий темп перевищує довідковий орієнтир продукту; це не медична межа й не блокує сценарій.", en: "The requested pace exceeds a product review guideline; this is not a medical limit and does not block the scenario." },
    "adult-guidance-only": { uk: "Загальна макрорекомендація не адаптована для віку до 18 років.", en: "This general macro guidance is not tailored for people under 18." },
    "older-adult-guidance-not-modeled": { uk: "Спеціальні рекомендації для людей 65+ не моделюються.", en: "Specific guidance for people 65+ is not modeled." },
    "body-composition-and-clinical-context-not-modeled": { uk: "Рекомендація не враховує склад тіла або клінічний контекст.", en: "The recommendation does not account for body composition or clinical context." },
    "protein-energy-bound": { uk: "Білок обмежено діапазоном 10–35% енергії; персональна ціль у грамах вийшла за нього.", en: "Protein was kept within 10–35% of energy; the weight-based target in grams fell outside that range." },
    "invalid-input": { uk: "Частина профільних даних невалідна, тому рекомендація має обмеження.", en: "Some profile inputs are invalid, which limits this recommendation." },
  };
  const value = text[code];
  return value ? (uk ? value.uk : value.en) : code;
}

type CachedGoal = { result: GoalPlanningResponse; form: GoalFormValues };

function isCachedGoal(value: unknown): value is CachedGoal {
  if (!value || typeof value !== "object") return false;
  const { result, form } = value as Partial<CachedGoal>;
  return Boolean(result && typeof result === "object" && typeof (result as { status?: unknown }).status === "string"
    && (result as { goal?: unknown }).goal && typeof (result as { goal?: unknown }).goal === "object"
    && form && typeof form === "object" && (form as { plan?: unknown }).plan && typeof (form as { plan?: unknown }).plan === "object");
}

function formatCachedAt(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}

export function GoalClient() {
  const { locale } = useI18n();
  const uk = locale === "uk";
  const [context, setContext] = useState<Context | null>(null);
  const [form, setForm] = useState<GoalFormValues>(() => defaultGoalForm());
  const [initialized, setInitialized] = useState(false);
  const [formErrors, setFormErrors] = useState<GoalFormErrors>({});
  const [result, setResult] = useState<GoalPlanningResponse | null>(null);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [chartHistoryRange, setChartHistoryRange] = useState<"recent" | "full">("recent");
  const [chartMetric, setChartMetric] = useState<"physiologicalBodyWeightKg" | "fatMassKg">("physiologicalBodyWeightKg");
  const [contextLoad, setContextLoad] = useState<{
    key: symbol;
    status: "ready" | "no-active-episode" | "error";
    error?: string;
  } | null>(null);
  const [contextLoadAttempt, setContextLoadAttempt] = useState(0);
  const [refreshPending, setRefreshPending] = useState(false);
  const [solving, setSolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const requestRef = useRef({ current: 0 });
  const solvingRef = useRef(false);
  const calculationSubmittedRef = useRef(false);
  const inputRevisionRef = useRef(0);
  const skipSettingsWrite = useRef(false);
  const contextLoadKey = useMemo(() => Symbol(`goal-context-request:${locale}:${contextLoadAttempt}`), [locale, contextLoadAttempt]);
  const currentContextLoad = contextLoad?.key === contextLoadKey ? contextLoad : null;
  const loadingContext = currentContextLoad === null;
  const contextReady = currentContextLoad?.status === "ready";
  const contextLoadError = currentContextLoad?.status === "error" ? currentContextLoad.error ?? null : null;
  const noActiveEpisode = currentContextLoad?.status === "no-active-episode";

  useEffect(() => {
    const controller = new AbortController();
    const requestKey = contextLoadKey;
    void fetchCurrentModelRead("/api/forecast/context", {
      signal: controller.signal, onPending: () => setRefreshPending(true),
    }).then(async (response) => {
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (response.status === 404) {
          const body = await response.clone().json().catch(() => null) as { error?: string } | null;
          if (controller.signal.aborted) return;
          if (body?.error === "no_active_episode") {
            setContextLoad({ key: requestKey, status: "no-active-episode" });
            return;
          }
        }
        throw new Error(uk
          ? "Не вдалося завантажити стан моделі. Перевірте з’єднання та спробуйте ще раз."
          : "Could not load model state. Check your connection and try again.");
      }
      const contextResponse = await response.json() as Context;
      if (controller.signal.aborted) return;
      setRefreshPending(false);
      const initializedInputRevision = inputRevisionRef.current;
      calculationSubmittedRef.current = false;
      const next: Context = {
        ...contextResponse,
        observedWeights: contextResponse.observedWeights ?? [],
        profile: null,
      };
      setContext(next);
      const initial = initialGoalFormWithRecommendation(next.status.latestModeledDate, next.status, next.latestCompletedLocalDate, null);
      const persisted = readBrowserSettings(GOAL_SETTINGS_KEY, isGoalBrowserSettings);
      if (persisted) {
        const restored: GoalFormValues = {
          ...initial.form,
          ...persisted.form,
          plan: { ...initial.form.plan, ...persisted.form.plan },
        };
        const refreshedRecommendation = recommendGoalFormNutrition(restored, next.status.latestModeledDate, next.status, null);
        restored.plan = {
          ...restored.plan,
          ...refreshedRecommendation.nutrition,
        };
        setForm(restored);
      } else {
        setForm(initial.form);
      }
      // The last calculated plan survives leaving the page; edits clear it.
      const cached = readResultCache(GOAL_RESULT_CACHE_KEY, isCachedGoal);
      if (cached) {
        setForm(cached.value.form);
        setResult(cached.value.result);
        setCachedAt(cached.savedAt);
        calculationSubmittedRef.current = true;
      } else {
        setResult(null);
      }
      setError(null);
      setFormErrors({});
      setInitialized(true);
      setContextLoad({ key: requestKey, status: "ready" });
      void fetch("/api/v1/profile", { cache: "no-store", signal: controller.signal })
        .then(async (profileResponse) => profileResponse.ok
          ? await profileResponse.json() as { profile?: GoalProfileAttributes | null }
          : { profile: null })
        .then((profileResult) => {
          if (controller.signal.aborted || !profileResult.profile) return;
          // Keep a submitted scenario bound to the inputs used for its request.
          // Optional profile enrichment must not rewrite the form under a result.
          if (calculationSubmittedRef.current) return;
          const profile = {
            sex: profileResult.profile.sex,
            dateOfBirth: profileResult.profile.dateOfBirth,
            heightCm: profileResult.profile.heightCm,
          };
          setContext((current) => current ? { ...current, profile } : current);
          if (inputRevisionRef.current === initializedInputRevision && !solvingRef.current) {
            const personalizedInitial = initialGoalFormWithRecommendation(next.status.latestModeledDate, next.status, next.latestCompletedLocalDate, profile);
            const persisted = readBrowserSettings(GOAL_SETTINGS_KEY, isGoalBrowserSettings);
            if (persisted) {
              const restored: GoalFormValues = {
                ...personalizedInitial.form,
                ...persisted.form,
                plan: { ...personalizedInitial.form.plan, ...persisted.form.plan },
              };
              restored.plan = {
                ...restored.plan,
                ...recommendGoalFormNutrition(restored, next.status.latestModeledDate, next.status, profile).nutrition,
              };
              setForm(restored);
            } else {
              setForm(personalizedInitial.form);
            }
          }
        })
        .catch(() => undefined);
      void attachObservedBodyFatPercent(next.observedWeights ?? [], controller.signal)
        .then((observedWeights) => {
          if (!controller.signal.aborted) {
            setContext((current) => current ? { ...current, observedWeights } : current);
          }
        })
        .catch(() => undefined);
    }).catch((reason) => {
      if (!controller.signal.aborted) setContextLoad({
        key: requestKey,
        status: "error",
        error: reason instanceof ModelRefreshPendingError
          ? (uk ? "Розрахунок ще триває. Можна повторити перевірку." : "The calculation is still updating. You can check again.")
          : reason instanceof Error ? reason.message : uk ? "Не вдалося завантажити модель." : "Could not load the model.",
      });
    });
    return () => { controller.abort(); controllerRef.current?.abort(); };
  }, [locale, uk, contextLoadAttempt, contextLoadKey]);

  useEffect(() => {
    if (!initialized) return;
    if (skipSettingsWrite.current) { skipSettingsWrite.current = false; return; }
    const settings = goalSettingsFromForm(form, null);
    if (isGoalBrowserSettings(settings)) writeBrowserSettings(GOAL_SETTINGS_KEY, settings);
  }, [form, initialized]);

  function updateForm<K extends keyof GoalFormValues>(key: K, value: GoalFormValues[K]) {
    inputRevisionRef.current += 1;
    setForm((current) => ({ ...current, [key]: value }));
    clearResultCache(GOAL_RESULT_CACHE_KEY); setCachedAt(null);
    setResult(null); setError(null); setFormErrors({});
  }
  function updatePlan<K extends keyof PlanValues>(key: K, value: PlanValues[K]) {
    inputRevisionRef.current += 1;
    setForm((current) => ({ ...current, plan: { ...current.plan, [key]: value } }));
    clearResultCache(GOAL_RESULT_CACHE_KEY); setCachedAt(null);
    setResult(null); setError(null); setFormErrors({});
  }

  function resetSettings() {
    if (!context) return;
    inputRevisionRef.current += 1;
    resetBrowserSettings(GOAL_SETTINGS_KEY);
    const initial = initialGoalFormWithRecommendation(context.status.latestModeledDate, context.status, context.latestCompletedLocalDate, context.profile ?? null);
    skipSettingsWrite.current = true;
    setForm(initial.form);
    clearResultCache(GOAL_RESULT_CACHE_KEY); setCachedAt(null);
    setResult(null); setError(null); setFormErrors({});
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (solvingRef.current) return;
    if (!context?.status.latestModeledDate || !context.latestCompletedLocalDate) { setError(uk ? "Останній змодельований стан недоступний." : "The latest modeled state is unavailable."); return; }
    const referenceNutrition = recommendGoalFormNutrition(
      form,
      context.status.latestModeledDate,
      context.status,
      context.profile ?? null,
    ).nutrition;
    const built = buildGoalPlanningRequest({
      ...form,
      plan: { ...form.plan, ...referenceNutrition },
    }, context.status.latestModeledDate, context.latestCompletedLocalDate);
    setFormErrors(built.errors);
    if (!built.request) { setError(uk ? "Перевірте виділені поля." : "Check the highlighted fields."); return; }
    const controller = new AbortController();
    controllerRef.current = controller;
    const requestId = beginForecastRequest(requestRef.current);
    calculationSubmittedRef.current = true;
    solvingRef.current = true;
    setSolving(true); setError(null); setResult(null);
    try {
      const response = await fetch("/api/goal", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(built.request), signal: controller.signal });
      if (!response.ok) throw new Error(await responseError(response, locale));
      const next = await response.json() as GoalPlanningResponse;
      if (isCurrentForecastRequest(requestRef.current, requestId)) {
        setResult(next);
        setCachedAt(null);
        writeResultCache(GOAL_RESULT_CACHE_KEY, { result: next, form: { ...form, plan: { ...form.plan, ...referenceNutrition } } });
      }
    } catch (reason) {
      if (!controller.signal.aborted && isCurrentForecastRequest(requestRef.current, requestId)) setError(reason instanceof Error ? reason.message : uk ? "Не вдалося розрахувати ціль." : "Could not calculate the goal.");
    } finally {
      if (isCurrentForecastRequest(requestRef.current, requestId)) setSolving(false);
      solvingRef.current = false;
    }
  }

  const statusCopy = result ? goalStatusPresentation(result.status, locale) : null;
  const accuracyEvidence = forecastAccuracyEvidence(locale);
  const displayCalories = typeof result?.control.solvedCaloriesKcal === "number"
    && Number.isFinite(result.control.solvedCaloriesKcal) && result.control.solvedCaloriesKcal > 0
    ? result.control.solvedCaloriesKcal : null;
  const showPlanCenter = Boolean(result && ["solved", "solved-at-boundary", "numerically-limited"].includes(result.status) && displayCalories !== null);
  const probabilityCopy = result ? probabilityDefinition(result, locale) : null;
  const interval = result?.terminal?.attainment.probabilityMonteCarloInterval;
  const latestModeledDate = context?.status.latestModeledDate ?? null;
  const canPlan = canOpenGoalPlanner(latestModeledDate);
  const nutritionRecommendation = context && displayCalories !== null && showPlanCenter
    ? recommendGoalNutritionAtCalories(form, displayCalories, latestModeledDate, context.status, context.profile ?? null)
    : null;
  const nutritionLimitations = nutritionRecommendation?.limitations ?? [];
  const chartLabels = result?.forecast
    ? forecastChartLabels(locale, chartMetric, result.forecast.forecastVersion === "experimental-forecast-v1")
    : null;

  return <main className={styles.page}>
    <div className={styles.topbar}><Link className={styles.brand} href="/dashboard">BodyCast<span>{uk ? "Планувальник цілі" : "Goal planner"}</span></Link><AppNav active="goal" /></div>
    <header className={styles.hero}><div><p className={styles.eyebrow}>{uk ? "Сценарій · не припис" : "Scenario · not a prescription"}</p><h1>{uk ? "Перевірте шлях до цілі" : "Explore a path to your goal"}</h1><p>{uk ? "Порівняйте бажану вагу з розрахованою траєкторією, імовірністю та межами прогнозу." : "Compare your target weight with the modeled trajectory, attainment estimate, and forecast limits."}</p></div><div className={styles.statePill}><span className={solving ? styles.pulse : undefined} />{solving ? (uk ? "Розраховуємо…" : "Solving…") : (uk ? "Гіпотетичний план" : "Hypothetical plan")}</div></header>

    {loadingContext && <section className={styles.loadingCard} aria-live="polite"><div className={styles.spinner} /><strong>{refreshPending ? (uk ? "Модель оновлюється. Перевіряємо готовність…" : "Model updating. Checking readiness…") : (uk ? "Завантажуємо поточний стан моделі" : "Loading current model state")}</strong></section>}
    {!loadingContext && noActiveEpisode && <section className={styles.errorCard} role="status"><strong>{uk ? "Активної моделі ще немає" : "No active model yet"}</strong><p>{uk ? "Щоб побудувати ціль, спочатку додайте історичні дані та розрахуйте модель." : "Add history and calculate a model before planning a goal."}</p><p><Link href="/history">{uk ? "Відкрити історію" : "Open History"}</Link> · <Link href="/forecast">{uk ? "Відкрити Forecast і розрахувати модель" : "Open Forecast and calculate a model"}</Link></p></section>}
    {!loadingContext && contextLoadError && <section className={styles.errorCard} role={refreshPending ? "status" : "alert"}><strong>{refreshPending ? (uk ? "Модель оновлюється" : "Model updating") : (uk ? "Стан моделі не завантажено" : "Model state did not load")}</strong><p>{contextLoadError}</p><button type="button" onClick={() => setContextLoadAttempt((attempt) => attempt + 1)}>{uk ? "Спробувати ще раз" : "Try again"}</button></section>}
    {!loadingContext && contextReady && initialized && !canPlan && <section className={styles.errorCard} role="status"><strong>{uk ? "Немає змодельованого стану" : "No modeled state yet"}</strong><p>{uk ? "Активна модель є, але останній змодельований день ще недоступний. Додайте історію й розрахуйте модель, перш ніж будувати ціль." : "There is an active model, but the latest modeled day is not available yet. Add history and calculate the model before planning a goal."}</p><p><Link href="/forecast">{uk ? "Перейти до прогнозу / запуску моделі" : "Go to forecast / start model"}</Link> · <Link href="/history">{uk ? "Історія" : "History"}</Link></p></section>}
    {!loadingContext && contextReady && initialized && canPlan && latestModeledDate && <div className={`${styles.workspace} ${result ? styles.hasResult : ""}`}>
      <section className={styles.formColumn} aria-labelledby="goal-plan-heading">
        <div className={styles.formIntro}><div><p className={styles.eyebrow}>{uk ? "Умови розрахунку" : "Calculation inputs"}</p><h2 id="goal-plan-heading">{uk ? "Ваш сценарій" : "Your scenario"}</h2></div></div>
    {!loadingContext && contextReady && initialized && canPlan && latestModeledDate && <form className={styles.planner} onSubmit={(event) => void submit(event)} noValidate>
      <div className={styles.formUtilityRow}><span>{uk ? "Параметри сценарію" : "Scenario inputs"}</span><button className={styles.resetButton} type="button" disabled={solving} onClick={resetSettings}>{uk ? "Скинути налаштування" : "Reset settings"}</button></div>
      <section className={styles.formSection}><div className={styles.sectionHeading}><div><span>01</span><h2>{uk ? "Ціль і дата" : "Target and date"}</h2></div><p>{uk ? `Останній змодельований день: ${formatDate(latestModeledDate, { year: "numeric" }, locale)}` : `Latest modeled day: ${formatDate(latestModeledDate, { year: "numeric" }, locale)}`}</p></div><div className={styles.formGrid}>
        <TextNumberField id="targetWeightKg" label={uk ? "Цільова вага" : "Target weight"} unit={uk ? "кг" : "kg"} helpLabel={uk ? "Пояснення цільової ваги" : "Explain target weight"} help={uk ? "Вага, до якої solver підбирає сценарій у заданих межах планування." : "The weight the solver uses to search for a scenario within your planning bounds."} value={form.targetWeightKg} min={0.1} max={1000} step={0.1} error={formErrors.targetWeightKg} onChange={(value) => updateForm("targetWeightKg", value)} />
        <label className={styles.field} htmlFor="goalDate"><span>{uk ? "Дата цілі" : "Goal date"}<HelpTip label={uk ? "Пояснення дати цілі" : "Explain goal date"}>{uk ? "Дата задає горизонт планувальника, але не гарантує, що ціль фізіологічно досяжна." : "The date sets the planner horizon; it does not guarantee the goal is physiologically reachable."}</HelpTip></span><input id="goalDate" name="goalDate" type="date" min={context?.latestCompletedLocalDate ? minimumGoalDate(context.latestCompletedLocalDate) : undefined} value={form.goalDate} required aria-invalid={Boolean(formErrors.goalDate)} aria-describedby={formErrors.goalDate ? "goalDate-error" : undefined} onChange={(event) => updateForm("goalDate", event.currentTarget.value)} /><FieldError id="goalDate-error" message={formErrors.goalDate === "Goal date must be after the latest completed local day" ? (uk ? "Дата має бути пізнішою за останній завершений день у часовому поясі моделі." : formErrors.goalDate) : formErrors.goalDate} /></label>
      </div></section>

      <section className={styles.formSection}><div className={styles.sectionHeading}><div><span>02</span><h2>{uk ? "Межі планування" : "Planning bounds"}<HelpTip label={uk ? "Пояснення меж планування" : "Explain planning bounds"}>{uk ? "Це діапазон, у якому планувальник шукає рішення. Мінімум і максимум — не рекомендація з’їдати саме стільки." : "This is the range the planner searches. The minimum and maximum are not recommendations to eat those amounts."}</HelpTip></h2></div><p>{uk ? "Умови пошуку, не фізіологічні чи медичні межі." : "Search settings, not physiological or medical limits."}</p></div><div className={styles.formGrid}>
        <TextNumberField id="minCaloriesKcal" label={uk ? "Мінімум енергії" : "Minimum calories"} unit={uk ? "ккал" : "kcal"} helpLabel={uk ? "Пояснення мінімуму калорій" : "Explain minimum calories"} help={uk ? "Нижня межа, нижче якої solver не шукатиме. Це не рекомендація з’їдати цей мінімум." : "The lower bound for the solver search. It is not a recommendation to eat this minimum."} value={form.minCaloriesKcal} min={0.1} error={formErrors.minCaloriesKcal} onChange={(value) => updateForm("minCaloriesKcal", value)} />
        <TextNumberField id="maxCaloriesKcal" label={uk ? "Максимум енергії" : "Maximum energy"} unit={uk ? "ккал" : "kcal"} help={uk ? "Верхня межа пошуку. Якщо ціль недосяжна всередині цих меж, результат покаже найближчий край, а не вигадане значення." : "Upper search bound. If the target is unreachable within the bounds, the result shows the nearest edge instead of inventing a value."} value={form.maxCaloriesKcal} min={0.1} error={formErrors.maxCaloriesKcal} onChange={(value) => updateForm("maxCaloriesKcal", value)} />
      </div><details className={styles.optional}><summary>{uk ? "Додаткові межі макронутрієнтів" : "Optional macronutrient bounds"}</summary><p>{uk ? "Порожнє поле означає «межу не задано». Явний нуль залишається нулем." : "Blank means no bound was supplied. An explicit zero remains zero."}</p><div className={styles.formGrid}>
        {(["Protein", "Fat", "Carbs"] as const).flatMap((macro) => {
          const prefix = macro === "Carbs" ? "Carbs" : macro;
          const minKey = `min${prefix}G` as keyof Pick<GoalFormValues, "minProteinG" | "minFatG" | "minCarbsG">;
          const maxKey = `max${prefix}G` as keyof Pick<GoalFormValues, "maxProteinG" | "maxFatG" | "maxCarbsG">;
          const label = macro === "Carbs" ? (uk ? "вуглеводів" : "carbohydrate") : macro === "Protein" ? (uk ? "білків" : "protein") : (uk ? "жирів" : "fat");
          return [<TextNumberField key={minKey} id={minKey} label={`${uk ? "Мінімум" : "Minimum"} ${label}`} unit={uk ? "г" : "g"} value={form[minKey]} min={0} optional error={formErrors[minKey]} onChange={(value) => updateForm(minKey, value)} />, <TextNumberField key={maxKey} id={maxKey} label={`${uk ? "Максимум" : "Maximum"} ${label}`} unit={uk ? "г" : "g"} value={form[maxKey]} min={0} optional error={formErrors[maxKey]} onChange={(value) => updateForm(maxKey, value)} />];
        })}
      </div></details></section>

      <section className={styles.formSection}><div className={styles.sectionHeading}><div><span>03</span><h2>{uk ? "Майбутня активність" : "Future activity"}</h2></div><p>{uk ? "Активність задається сценарієм і не оптимізується разом із калоріями." : "Activity is set by your scenario and is not optimized with calories."}</p></div><div className={styles.modeGrid}><button type="button" aria-pressed={form.mode === "target-centered"} onClick={() => updateForm("mode", "target-centered")}><strong>{uk ? "Гнучкий сценарій" : "Flexible scenario"}</strong><span>{uk ? "Поведінка змінюється навколо плану." : "Behavior varies around the plan."}</span></button><button type="button" aria-pressed={form.mode === "fixed"} onClick={() => updateForm("mode", "fixed")}><strong>{uk ? "Точний сценарій" : "Exact scenario"}</strong><span>{uk ? "План повторюється без відхилень." : "The plan repeats without variation."}</span></button></div><div className={styles.formGrid}>
        <PlanNumberField id="averageSteps" label={uk ? "Середні кроки" : "Average steps"} unit={uk ? "на день" : "per day"} helpLabel={uk ? "Пояснення кроків" : "Explain steps"} help={uk ? "Середнє очікуване значення за день." : "Your expected average number of steps per day."} value={form.plan.averageStepsPerDay} max={100000} step={100} onChange={(value) => updatePlan("averageStepsPerDay", value)} />
        <PlanNumberField id="strengthDays" label={uk ? "Силові тренування" : "Strength sessions"} unit={uk ? "на тиждень" : "per week"} helpLabel={uk ? "Пояснення силових тренувань" : "Explain strength sessions"} help={uk ? "Тренування з обтяженнями або іншою силовою роботою." : "Resistance training or other strength-focused sessions."} value={form.plan.strengthDaysPerWeek} max={7} onChange={(value) => updatePlan("strengthDaysPerWeek", value)} />
        <PlanNumberField id="strengthMinutes" label={uk ? "Тривалість силового" : "Strength duration"} unit={uk ? "хв" : "min"} value={form.plan.strengthTrainingMinutes} max={600} onChange={(value) => updatePlan("strengthTrainingMinutes", value)} />
        <PlanNumberField id="otherTrainingDays" label={uk ? "Інші тренування" : "Other training"} unit={uk ? "на тиждень" : "per week"} helpLabel={uk ? "Пояснення інших тренувань" : "Explain other training"} help={uk ? "Структуровані тренування, які не враховані як силові." : "Structured sessions that are not counted as strength training."} value={form.plan.otherTrainingDaysPerWeek} max={7} onChange={(value) => updatePlan("otherTrainingDaysPerWeek", value)} />
        <PlanNumberField id="otherTrainingMinutes" label={uk ? "Тривалість іншого тренування" : "Other training duration"} unit={uk ? "хв" : "min"} value={form.plan.otherTrainingMinutes} max={600} onChange={(value) => updatePlan("otherTrainingMinutes", value)} />
      </div></section>

      <section className={styles.formSection}><div className={styles.sectionHeading}><div><span>04</span><h2>{uk ? "Робоча активність" : "Work activity"}</h2><HelpTip label={uk ? "Пояснення робочої активності" : "Explain work activity"}>{uk ? "Додавайте робочі дні лише якщо робота помітно впливає на ваш рух. Розрахунок використовує одну з наявних категорій роботи." : "Include work days when your job meaningfully affects your movement. The calculation uses one of its existing work categories."}</HelpTip></div><p>{uk ? "Окремо від кроків і тренувань." : "Separate from steps and training."}</p></div>
        <label className={styles.toggle}><input type="checkbox" checked={form.plan.plannedWork} onChange={(event) => updatePlan("plannedWork", event.currentTarget.checked)} /><span>{uk ? "У мене є робочі дні" : "I have work days"}</span></label>
        {form.plan.plannedWork && <div className={styles.workPlanGrid}>
          <PlanNumberField id="workDaysPerWeek" label={uk ? "Робочих днів" : "Work days"} unit={uk ? "на тиждень" : "per week"} value={form.plan.workDaysPerWeek} min={1} max={7} onChange={(value) => updatePlan("workDaysPerWeek", value)} />
          <div className={styles.workCategoryField}>
            <label className={styles.field} htmlFor="workCategory">
              <span>{uk ? "Характер роботи" : "Work type"}</span>
              <select id="workCategory" value={form.plan.workCategory} onChange={(event) => updatePlan("workCategory", event.currentTarget.value as OccupationalCategory)}>
                {(Object.keys(OCCUPATIONAL_CATEGORIES) as OccupationalCategory[]).map((category) => (
                  <option key={category} value={category}>{occupationalCategoryCopy(category, uk ? "uk" : "en").label}</option>
                ))}
              </select>
              <small>{occupationalCategoryCopy(form.plan.workCategory, uk ? "uk" : "en").description}</small>
            </label>
            <WorkCategoryHelper onRecommend={(category) => updatePlan("workCategory", category)} />
            <OccupationalCategoryDescriptions />
          </div>
          <PlanNumberField id="shiftHours" label={uk ? "Тривалість зміни" : "Shift duration"} unit={uk ? "год" : "hours"} value={form.plan.shiftHours} min={0.1} max={24} step={0.25} onChange={(value) => updatePlan("shiftHours", value)} />
          <PlanNumberField id="breakHours" label={uk ? "Перерви за зміну" : "Breaks per shift"} unit={uk ? "год" : "hours"} value={form.plan.breakHours} max={form.plan.shiftHours} step={0.25} onChange={(value) => updatePlan("breakHours", value)} />
          <p className={styles.workScheduleNote}>{uk
            ? "Кількість робочих днів, години зміни й перерви задаються окремо від рекомендованого рівня роботи."
            : "Work days, shift hours, and breaks are separate from the recommended work level."}</p>
        </div>}
        <FieldError id="plan-error" message={formErrors.plan} />
      </section>

      <div className={styles.submitRow}><div><strong>{uk ? "Розрахунок може тривати кілька секунд." : "The solve may take several seconds."}</strong><span>{uk ? "Поки обчислення триває, дочекайтеся результату перед новим запуском." : "Wait for this calculation to finish before starting another."}</span></div><button type="submit" aria-busy={solving} disabled={solving}>{solving ? (uk ? "Рахуємо сценарій…" : "Calculating scenario…") : (uk ? "Розрахувати сценарій" : "Calculate scenario")}</button></div>
    </form>}
    {error && <section className={styles.errorCard} role="alert"><strong>{uk ? "План не розраховано" : "Plan was not calculated"}</strong><p>{error}</p></section>}
    {solving && <section className={styles.loadingCard} aria-live="polite"><div className={styles.spinner} /><strong>{uk ? "Перевіряємо межі, траєкторії та фінальну числову якість" : "Checking bounds, trajectories, and final numerical quality"}</strong><span>{uk ? "Ми не послаблюємо 128/512 траєкторій заради швидшого інтерфейсу." : "The 128/512 path verification is not weakened for UI speed."}</span></section>}
      </section>
      <section className={styles.resultColumn} aria-label={uk ? "Результат цілі" : "Goal result"}>
        {!result && !solving && <section className={styles.emptyResult}><span>{uk ? "Що покаже розрахунок" : "What the result shows"}</span><strong>{uk ? "Ціль, траєкторія та ймовірність" : "Target, trajectory, and attainment"}</strong><p>{uk ? "Після розрахунку тут з’являться медіанний результат, інтервали невизначеності та графік із цільовою датою." : "After calculation, the median outcome, uncertainty ranges, and target-date chart appear here."}</p></section>}
    {result && cachedAt && <p className={styles.cachedNote} role="status">{uk ? `Розраховано раніше · ${formatCachedAt(cachedAt, locale)}` : `Calculated earlier · ${formatCachedAt(cachedAt, locale)}`}</p>}
    {result && statusCopy && <section className={`${styles.statusCard} ${styles[statusCopy.tone]}`}><p className={styles.eyebrow}>{uk ? "Результат планування" : "Planning result"}</p><h2>{statusCopy.title}</h2><p>{statusCopy.detail}</p></section>}
    {result && <section className={`${styles.statusCard} ${styles.warning}`} role="note"><p className={styles.eyebrow}>{uk ? "Перевірка прогнозу" : "Forecast evidence"}</p><h2>{accuracyEvidence.title}</h2><p>{accuracyEvidence.detail}</p></section>}
    {result && <>
      <section className={styles.summaryGrid} aria-label={uk ? "Основний результат" : "Goal result summary"}>
        <article className={styles.attainmentMetric}>
          <span>{uk ? "Досягнення цілі" : "Target attainment"}</span>
          <strong>{result.terminal ? percent(result.terminal.attainment.probability, locale) : "—"}</strong>
          <small>{probabilityCopy ?? (uk ? "Частка фінальних симуляцій, що відповідають вашій цілі." : "Share of final simulations that meet your target.")}</small>
          <MetricExplanation locale={locale}>{uk
            ? "Це частка змодельованих фінальних результатів, які відповідають напрямку цілі: для зниження ваги — ціль або нижче, для набору — ціль або вище, для підтримки — у межах заданого допуску. Це результат сценарію, а не гарантія і не шанс того, що сама модель правильна."
            : "This is the share of modeled final outcomes that meet the target direction: for weight loss, at or below the target; for gain, at or above it; for maintenance, within the set tolerance. It describes this scenario, not a guarantee or the probability that the model itself is correct."}</MetricExplanation>
        </article>
        <article className={styles.medianMetric}>
          <span>{uk ? `Медіана на ${formatDate(result.goal.goalDate, { year: "numeric" }, locale)}` : `Median on ${formatDate(result.goal.goalDate, { year: "numeric" }, locale)}`}</span>
          <strong>{result.terminal ? formatValue(result.terminal.median, "kg", locale) : "—"}</strong>
          <small>{result.terminal ? `${uk ? "Відхилення" : "Residual"}: ${result.terminal.targetErrorKg >= 0 ? "+" : ""}${result.terminal.targetErrorKg.toFixed(2)} kg` : (uk ? "Фінальний Forecast недоступний" : "Final Forecast unavailable")}</small>
          <MetricExplanation locale={locale}>{uk
            ? "Медіана — середина змодельованих результатів на дату цілі: приблизно половина симуляцій дала нижче значення, половина — вище. Це не середнє арифметичне, не обіцянка точного ранкового зважування і не окрема виміряна вага."
            : "The median is the midpoint of modeled outcomes on the goal date: about half of the simulations are lower and half are higher. It is not the arithmetic average, a promise about a morning weigh-in, or a measured weight."}</MetricExplanation>
        </article>
        <article className={styles.rangeMetric}>
          <span>{uk ? "Прогнозний діапазон 5–95%" : "Predictive 5–95% range"}</span>
          <strong>{result.terminal ? `${formatValue(result.terminal.p05, "kg", locale)}–${formatValue(result.terminal.p95, "kg", locale)}` : "—"}</strong>
          <small>{uk ? "Центральні 90% змодельованих результатів." : "Central 90% of modeled outcomes."}</small>
          <MetricExplanation locale={locale}>{uk
            ? "Межі 5-го і 95-го перцентилів показують розкид центральної частини змодельованих фінальних значень. Це не гарантійний коридор: частина симуляцій може бути за його межами. Діапазон не враховує всі можливі похибки моделі чи звичайний шум вагів."
            : "The 5th and 95th percentile bounds show the spread of the central part of modeled final values. This is not a guaranteed corridor; some simulations can fall outside it. The range does not capture every possible model error or ordinary scale noise."}</MetricExplanation>
        </article>
        <article className={styles.caloriesMetric}>
          <span>{uk ? "Калорійність, яку обрав solver" : "Calories selected by the solver"}</span>
          <strong>{showPlanCenter ? `${displayPlanValue(displayCalories!, locale)} ${uk ? "ккал/день" : "kcal/day"}` : "—"}</strong>
          <small>{showPlanCenter ? (uk ? `Центр у заданих межах · крок пошуку ≈${result.numerical.practicalResolutionKcal} ккал` : `Center within your bounds · search step ≈${result.numerical.practicalResolutionKcal} kcal`) : (uk ? "Центр не підтримується цим статусом" : "A plan center is not available for this status")}</small>
          <MetricExplanation locale={locale}>{uk
            ? "Це підібране добове значення енергії, за якого медіанна траєкторія наближається до цілі в заданих вами умовах. Пошук має практичний крок, показаний під значенням, а межі задаєте ви. Це не медичний припис і не гарантія результату. Окрема рекомендація білків, жирів і вуглеводів нижче використовує цей центр."
            : "This is the selected daily energy value at which the median trajectory approaches the target under your assumptions. The search has the practical step shown below, and you set its bounds. This is not medical advice or a guarantee. The separate protein, fat, and carbohydrate recommendation below uses this center."}</MetricExplanation>
        </article>
      </section>
      {result.terminal && interval && <section className={styles.uncertaintyCard} aria-labelledby="goal-probability-uncertainty-heading">
        <div className={styles.uncertaintyMain}>
          <p className={styles.eyebrow}>{uk ? "Точність оцінки" : "Estimate precision"}</p>
          <strong id="goal-probability-uncertainty-heading">{uk ? "Скільки симуляцій досягли цілі" : "How many simulations met the target"}</strong>
          <span className={styles.simulationCount}>{uk
            ? `${result.terminal.attainment.successes} із ${result.terminal.attainment.sampleCount} симуляцій · ${percent(result.terminal.attainment.probability, locale)}`
            : `${result.terminal.attainment.successes} of ${result.terminal.attainment.sampleCount} simulations · ${percent(result.terminal.attainment.probability, locale)}`}</span>
        </div>
        <div className={styles.uncertaintyDetail}>
          <p>{uk
            ? `Змодельована частка — ${percent(result.terminal.attainment.probability, locale)}. Через скінченну кількість симуляцій оцінка має 95% числовий інтервал: ${percent(interval.lower, locale)}–${percent(interval.upper, locale)}.`
            : `The modeled share is ${percent(result.terminal.attainment.probability, locale)}. Because the simulation count is finite, its 95% numerical interval is ${percent(interval.lower, locale)}–${percent(interval.upper, locale)}.`}</p>
          <details className={styles.metricExplanation}>
            <summary>{uk ? "Чому є інтервал" : "Why there is an interval"}</summary>
            <p>{uk
              ? "Якби ми знову виконали скінченну кількість симуляцій, отримана частка могла б трохи відрізнятися. Wilson Monte Carlo interval описує цю похибку оцінювання частки (а не ваги). Він не показує ймовірність правильності моделі й не охоплює всі її припущення та обмеження."
              : "If we ran a finite set of simulations again, the share could differ slightly. The Wilson Monte Carlo interval describes this sampling error in the estimated share, not weight. It is not the probability that the model is correct and does not cover all model assumptions and limitations."}</p>
          </details>
          <span className={styles.intervalValue}>{uk ? "95% інтервал Monte Carlo" : "95% Monte Carlo interval"}: {percent(interval.lower, locale)}–{percent(interval.upper, locale)}</span>
        </div>
      </section>}
      {result.forecast && chartLabels && <section className={`${styles.chartPanel} ${styles.goalChart}`} aria-labelledby="goal-trajectory-heading">
        <div className={styles.chartHeading}>
          <div><p className={styles.eyebrow}>{uk ? "Історія → сценарій → ціль" : "History → scenario → target"}</p><h2 id="goal-trajectory-heading">{chartMetric === "physiologicalBodyWeightKg" ? (uk ? "Траєкторія ваги" : "Weight trajectory") : (uk ? "Траєкторія жирової маси" : "Fat-mass trajectory")}</h2></div>
          <div className={styles.chartTools}>
            <div className={`${styles.historyRange} ${styles.chartMetricRange}`} role="group" aria-label={uk ? "Показник графіка цілі" : "Goal chart metric"}>
              <button type="button" aria-pressed={chartMetric === "physiologicalBodyWeightKg"} onClick={() => setChartMetric("physiologicalBodyWeightKg")}>{uk ? "Вага" : "Weight"}</button>
              <button type="button" aria-pressed={chartMetric === "fatMassKg"} onClick={() => setChartMetric("fatMassKg")}>{uk ? "Жирова маса" : "Fat mass"}</button>
            </div>
            <div className={styles.historyRange} role="group" aria-label={uk ? "Вікно історії на графіку" : "Chart history window"}>
              <button type="button" aria-pressed={chartHistoryRange === "recent"} onClick={() => setChartHistoryRange("recent")}>{uk ? "Остання історія" : "Recent history"}</button>
              <button type="button" aria-pressed={chartHistoryRange === "full"} onClick={() => setChartHistoryRange("full")}>{uk ? "Повна історія" : "Full history"}</button>
            </div>
            <div className={styles.legend} aria-label={uk ? "Легенда траєкторії" : "Trajectory legend"}>
              {chartMetric === "physiologicalBodyWeightKg"
                ? <><span><i className={styles.measuredKey} />{chartLabels.measuredWeight}</span><span><i className={styles.historyKey} />{chartLabels.modelEstimate}</span></>
                : <><span><i className={styles.measuredKey} />{chartLabels.measuredFatMass}</span><span><i className={styles.historyKey} />{chartLabels.historicalEstimate}</span></>}
              <span><i className={styles.medianKey} />{chartLabels.futureMedian}</span>
              {chartLabels.hasQuantileBands ? <><span><i className={styles.innerKey} />{chartLabels.innerInterval}</span><span><i className={styles.outerKey} />{chartLabels.outerInterval}</span></> : <span><i className={styles.outerKey} />{chartLabels.engineeringRange}</span>}
              {chartMetric === "physiologicalBodyWeightKg" && <span><i className={styles.targetKey} />{uk ? "Ціль" : "Target"}</span>}
            </div>
          </div>
        </div>
        <ForecastChart result={result.forecast} metric={chartMetric} history={context?.history ?? []} observedWeights={context?.observedWeights ?? []} locale={locale} historyWindowDays={chartHistoryRange === "recent" ? 21 : null} target={chartMetric === "physiologicalBodyWeightKg" ? { date: result.goal.goalDate, weightKg: result.goal.targetValueKg } : undefined} />
        <p className={styles.chartNote}>{chartMetric === "fatMassKg"
          ? (uk ? "Фактична серія жирової маси розрахована з ваги та записаного відсотка жиру; пунктир — модель від InBody, з дати кожного звіту; до першого звіту її немає. Ціль задана для ваги, тому на цьому графіку її немає." : "Observed fat mass is derived from recorded weight and body-fat percentage; the dashed line is the model from InBody, starting at each report, and there is none before the first report. The goal is defined for body weight, so it is not shown on this chart.")
          : (uk ? "Вага з вагів — вимірювання; пунктирна оцінка моделі — історична. Маркер цілі є майбутнім припущенням. Смуги показують невизначеність прогнозу." : "Scale readings are measurements; the dashed model estimate is historical. The goal marker is a future assumption. Shaded bands show forecast uncertainty.")}</p>
      </section>}
      {showPlanCenter && nutritionRecommendation && <section className={`${styles.chartPanel} ${styles.nutritionResult}`} aria-labelledby="goal-nutrition-result-heading">
        <div className={styles.chartHeading}><div><p className={styles.eyebrow}>{uk ? "Результат solver-а" : "Solver result"}</p><h2 id="goal-nutrition-result-heading">{uk ? "Рекомендоване харчування" : "Recommended nutrition"}</h2></div></div>
        <div className={styles.recommendedMacros} aria-label={uk ? "Планова калорійність і рекомендація БЖВ" : "Planned calories and macro recommendation"}>
          <article><span>{uk ? "Калорійність" : "Calories"}</span><strong>{displayPlanValue(nutritionRecommendation.nutrition.caloriesKcal, locale)}</strong><small>{uk ? "ккал/день · вибрав solver" : "kcal/day · solver-selected"}</small></article>
          <article><span>{uk ? "Білок" : "Protein"}</span><strong>{displayPlanValue(nutritionRecommendation.nutrition.proteinG, locale)}</strong><small>{uk ? "г/день" : "g/day"}</small></article>
          <article><span>{uk ? "Жири" : "Fat"}</span><strong>{displayPlanValue(nutritionRecommendation.nutrition.fatG, locale)}</strong><small>{uk ? "г/день" : "g/day"}</small></article>
          <article><span>{uk ? "Вуглеводи" : "Carbs"}</span><strong>{displayPlanValue(nutritionRecommendation.nutrition.carbsG, locale)}</strong><small>{uk ? "г/день" : "g/day"}</small></article>
        </div>
        <p className={styles.recommendationNote}>{uk
          ? "Білок розраховано за поточною вагою та типом тренувань; жири й вуглеводи розподіляють решту енергії в межах загальних дорослих орієнтирів. Додаткові межі Б/Ж/В вище обмежують пошук solver-а, але не змінюють цю окрему рекомендацію. Це не медичний припис."
          : "Protein uses current weight and planned training; fat and carbohydrate split the remaining energy within general adult reference ranges. The optional gram limits above constrain the solver search but do not change this separate recommendation. This is not a medical prescription."}</p>
        {nutritionLimitations.length > 0 && <ul className={styles.nutritionLimitations}>{nutritionLimitations.map((code) => <li key={code}>{nutritionLimitationText(code, uk)}</li>)}</ul>}
      </section>}
      <section className={styles.detailGrid}><article><h2>{uk ? "Введені припущення" : "Submitted assumptions"}</h2><dl><div><dt>{uk ? "Ціль" : "Target"}</dt><dd>{result.goal.targetValueKg} kg · {result.goal.goalDate}</dd></div><div><dt>{uk ? "Межі калорій" : "Calorie bounds"}</dt><dd>{result.assumptions.constraints.minCaloriesKcal}–{result.assumptions.constraints.maxCaloriesKcal} kcal</dd></div><div><dt>{uk ? "Сценарій" : "Scenario"}</dt><dd>{goalScenarioModeLabel(result.assumptions.scenarioMode, locale)}</dd></div><div><dt>{uk ? "Середні кроки" : "Average steps"}</dt><dd>{new Intl.NumberFormat(uk ? "uk-UA" : "en-US").format(form.plan.averageStepsPerDay)} / {uk ? "день" : "day"}</dd></div><div><dt>{uk ? "Тренування" : "Training"}</dt><dd>{form.plan.strengthDaysPerWeek} × {form.plan.strengthTrainingMinutes} {uk ? "хв силових" : "min strength"} · {form.plan.otherTrainingDaysPerWeek} × {form.plan.otherTrainingMinutes} {uk ? "хв інших" : "min other"}</dd></div><div><dt>{uk ? "Робочі дні" : "Work days"}</dt><dd>{form.plan.plannedWork ? `${form.plan.workDaysPerWeek} / ${uk ? "тиждень" : "week"}` : "—"}</dd></div></dl></article><article><h2>{uk ? "Якість і обмеження" : "Quality and limitations"}</h2><ul><li>{uk ? "Як модель отримала поточний стан" : "How the model obtained the current state"}: {result.provenance.initialStateQuality ? <ModelStateSource value={result.provenance.initialStateQuality} uk={uk} /> : "—"}</li><li>{uk ? "Якість Forecast" : "Forecast quality"}: {result.numerical.forecastQuality ?? "—"}</li><li>{uk ? "Числова похибка solver-а" : "Solver tolerance"}: {result.numerical.solverToleranceKg} kg</li><li>{uk ? "Смуга ймовірності поблизу цілі" : "Near-target probability band"}: ±{result.numerical.goalToleranceKg} kg ({uk ? "технічне налаштування" : "engineering setting"})</li><li>{uk ? "Локальна чутливість" : "Local sensitivity"}: {result.numerical.localSensitivityKgPer100Kcal === null ? "—" : `${result.numerical.localSensitivityKgPer100Kcal.toFixed(2)} kg / 100 kcal`}</li>{result.warnings.map((warning) => <li key={warning}>{goalWarningLabel(warning, locale)}</li>)}</ul></article></section>
    </>}
      </section>
    </div>}
  </main>;
}
