"use client";

import { fetchCurrentModelRead, modelReadIsPending, ModelRefreshPendingError } from "@/lib/model-refresh-read";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppNav } from "@/components/app-nav";
import { HelpTip } from "@/components/help-tip";
import { ModelStateSource } from "@/components/model-state-source";
import { useI18n } from "@/i18n/i18n-provider";
import type { DiagnosticGate, DiagnosticLevel, DiagnosticsDto } from "@/modules/model-diagnostics/model-diagnostics.types";
import {
  initializationFailureMessage,
  diagnosticsRecalculateTitle,
  modelNeedsRecalculation,
  noActiveModelPresentation,
  recalculateCompletionMessage,
  recalculateModelPresentation,
  forecastAccuracyEvidence,
  type RecalculationPublicationStatus,
} from "@/modules/model-forecast/forecast-ui";
import styles from "./diagnostics.module.css";

const EMPTY_DIAGNOSTICS: DiagnosticsDto = {
  episode: {
    id: 0,
    modelVersion: "not-created",
    timezone: "Europe/Bratislava",
    startDate: "1970-01-01",
    latestModeledDate: null,
    updatedAt: "1970-01-01T00:00:00.000Z",
  },
  currentState: {
    level: "blocked",
    status: "unavailable",
    source: null,
    predictedWeightKg: null,
    filteredWeightKg: null,
    fatMassKg: null,
    leanTissueKg: null,
    glycogenAndExtracellularFluidMassKg: null,
    dynamicRmrKcalPerDay: null,
    modeledTdeeKcalPerDay: null,
  },
  experimentalEnergySummary: null,
  energyHistory: { latestModeledDay: null, previousCompletedDays: [] },
  dataContinuity: {
    level: "blocked",
    recentWindowDays: 28,
    windowStartDate: null,
    windowEndDate: null,
    modeledDayCount: 0,
    completeDayCount: 0,
    incompleteDayCount: 0,
    nutrition: { observedDayCount: 0, imputedDayCount: 0, unresolvedDayCount: 0 },
    weightObservationCount: 0,
    fullHistory: {
      startDate: "1970-01-01", endDate: null, calendarDayCount: 0,
      modeledDayCount: 0, completeDayCount: 0, incompleteDayCount: 0,
      unmodeledCalendarDayCount: 0, observedNutritionDayCount: 0,
      imputedNutritionDayCount: 0, unresolvedNutritionDayCount: 0, weightObservationCount: 0,
    },
    unknownIntervalCount: 0,
    unresolvedDayCount: 0,
    noWorkIntervalSemantics: "zero-occupational-work-not-missing",
  },
  personalization: {
    level: "limited",
    status: "insufficient-history",
    accepted: false,
    activeParameters: [],
    calibrationDecision: { attemptEligibility: "ineligible", outcome: "not-attempted", validation: "not-run", reasons: [] },
    personalOffsetKcalPerDay: 0,
    activityCalibration: 1,
    initialization: {
      estimatedCorrectionKcalPerDay: 0,
      confidence: "not-initialized",
      appliedCorrectionKcalPerDay: 0,
      applied: false,
      explanation: "The production model has not been initialized yet.",
    },
    evidence: {
      completeDayCount: null,
      observationCount: null,
      observationSpanDays: null,
      activityStandardDeviationKcalPerDay: null,
      activityCoefficientOfVariation: null,
    },
    gates: [
      { id: "offset-observations", current: null, required: 20, unit: "observations", met: false },
      { id: "offset-span", current: null, required: 28, unit: "days", met: false },
      { id: "full-observations", current: null, required: 35, unit: "observations", met: false },
      { id: "full-span", current: null, required: 56, unit: "days", met: false },
      { id: "activity-standard-deviation", current: null, required: 75, unit: "kcal/day-sd", met: false },
      { id: "activity-coefficient-of-variation", current: null, required: 0.2, unit: "coefficient-of-variation", met: false },
    ],
    nextGate: null,
    warnings: [],
  },
  recovery: {
    level: "blocked",
    status: "awaiting-observations",
    usableForForecast: false,
    observationCount: null,
    validParticleFraction: null,
    normalizedEffectiveSampleSize: null,
    maximumWeight: null,
    algorithmVersion: null,
    qualityReasons: [],
    supportWarnings: [],
    gaps: [],
  },
  forecastReadiness: {
    level: "blocked",
    allowed: false,
    initialStateSource: null,
    reasons: ["current-state-unavailable"],
  },
  limitations: [
    { id: "latent-state-not-scale-reading", scope: "current-state" },
    { id: "future-behavior-conditional", scope: "forecast" },
    { id: "measurement-noise-not-modeled", scope: "forecast" },
    { id: "parameter-uncertainty-not-modeled", scope: "model" },
    { id: "hold-ecf", scope: "current-state" },
    { id: "long-horizon-numerical-quality", scope: "forecast" },
  ],
};

type DiagnosticsRequestError = Error & { code?: string };

const number = (value: number | null, digits = 0) => value === null ? "—" : value.toFixed(digits);

function levelLabel(level: DiagnosticLevel, uk: boolean) {
  return ({ good: uk ? "Готово" : "Ready", limited: uk ? "З обмеженнями" : "Limited", blocked: uk ? "Потрібна увага" : "Needs attention", informational: uk ? "Довідково" : "Information" })[level];
}

function gateLabel(gate: DiagnosticGate, uk: boolean) {
  const labels = uk ? {
    "offset-observations": "Скільки зважувань для простого підлаштування", "offset-span": "Скільки днів історії для простого підлаштування",
    "full-observations": "Скільки зважувань для повного підлаштування", "full-span": "Скільки днів історії для повного підлаштування",
    "activity-standard-deviation": "Наскільки різний рух день у день", "activity-coefficient-of-variation": "Наскільки відносний розкид руху",
  } : {
    "offset-observations": "Weigh-ins for simple tuning", "offset-span": "History span for simple tuning",
    "full-observations": "Weigh-ins for full tuning", "full-span": "History span for full tuning",
    "activity-standard-deviation": "How varied movement is day to day", "activity-coefficient-of-variation": "Relative movement spread",
  };
  return labels[gate.id];
}

function gateHelp(gate: DiagnosticGate, uk: boolean) {
  if (gate.id === "offset-span" || gate.id === "full-span") return uk
    ? "Це календарний проміжок між придатними зважуваннями для калібрування, а не кількість повних модельних днів. Покриття рахує змодельовані дні у своєму вікні; калібруванню потрібні окремі спостереження ваги."
    : "This is the calendar span between usable weigh-ins for calibration, not the number of complete modeled days. Coverage counts modeled days in its own window; calibration needs separate weight observations.";
  if (gate.id === "activity-standard-deviation") return uk
    ? "Показує, наскільки відрізнялися витрати на рух у різні дні. Щоб модель могла відокремити вплив активності від інших причин зміни ваги, потрібно щонайменше 75 ккал/день стандартного відхилення. «—» означає, що показник ще неможливо надійно порахувати."
    : "Shows how much movement expenditure differed between days. At least 75 kcal/day of standard deviation is needed to separate activity from other weight changes. A dash means it cannot yet be estimated reliably.";
  if (gate.id === "activity-coefficient-of-variation") return uk
    ? "Це розкид руху відносно вашого середнього рівня активності. Поріг 0,2 означає, що денна активність має змінюватися приблизно на 20% від середнього. «—» означає, що для розрахунку ще замало придатних днів."
    : "This is movement variation relative to your average activity. A 0.2 threshold means daily activity should vary by roughly 20% of the average. A dash means there are not enough usable days yet.";
  return null;
}

function formatDiagnosticDate(value: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

function modeledDayStatusLabel(status: "complete" | "incomplete" | null, uk: boolean) {
  if (status === "complete") return uk ? "розрахунок повний" : "calculation complete";
  if (status === "incomplete") return uk ? "розрахунок неповний" : "calculation incomplete";
  return uk ? "статус недоступний" : "status unavailable";
}

function recoveryStatusLabel(status: DiagnosticsDto["recovery"]["status"], uk: boolean) {
  const labels = uk ? {
    "not-required": "Критичних пропусків немає", recovered: "Стан після пропуску відновлено", degraded: "Стан відновлено наближено",
    "awaiting-observations": "Потрібні нові спостереження", degenerate: "Надійно відновити не вдалося", stale: "Оцінку потрібно оновити",
  } : {
    "not-required": "No critical gaps", recovered: "State recovered after the gap", degraded: "State recovered roughly",
    "awaiting-observations": "More observations needed", degenerate: "Reliable recovery failed", stale: "Estimate needs an update",
  };
  return labels[status];
}

function calibrationReasonLabel(reason: string, uk: boolean) {
  const labels: Record<string, string> = uk ? {
    "incomplete-simulation-day": "Неповні модельні дні не дозволили перевірити кандидата.",
    "insufficient-activity-variation": "Рух змінювався недостатньо, щоб окремо оцінити його масштаб.",
    "weak-two-parameter-identifiability": "За цією історією не вдалося надійно розділити зсув калорій і масштаб руху.",
    "parameter-at-bound": "Кандидат уперся в межу параметра; типові налаштування залишено.",
    "validation-improvement-too-small": "Кандидат недостатньо покращив відкладену перевірку.",
  } : {
    "incomplete-simulation-day": "Incomplete modeled days prevented candidate validation.",
    "insufficient-activity-variation": "Movement varied too little to estimate its scale separately.",
    "weak-two-parameter-identifiability": "The history could not reliably distinguish a calorie offset from movement scaling.",
    "parameter-at-bound": "The candidate reached a parameter bound; typical settings were kept.",
    "validation-improvement-too-small": "The candidate did not improve held-out validation enough.",
  };
  return labels[reason] ?? (uk ? "Причину цього рішення не збережено." : "The reason for this decision was not recorded.");
}

function personalizationCopy(personalization: DiagnosticsDto["personalization"], uk: boolean) {
  const status = personalization.status;
  const copy = uk ? {
    "insufficient-history": ["Ще замало історії", "Модель працює з типовими налаштуваннями; технічні критерії спроби ще не виконані."],
    "invalid-history": ["Історію важко порахувати", "Один або кілька днів не вдалося безпечно порахувати."],
    "offset-only": ["Просте підлаштування прийняте", "Загальний зсув калорій пройшов внутрішню перевірку; рух лишився типовим."],
    "fully-calibrated": ["Повне підлаштування прийняте", "Зсув калорій і масштаб руху пройшли внутрішню перевірку."],
    "defaults-retained": ["Залишили типові налаштування", "Кандидат відхилено; активні параметри не змінилися."],
  } : {
    "insufficient-history": ["More history needed", "The model uses typical settings because the technical attempt criteria are not met yet."],
    "invalid-history": ["History is hard to calculate", "One or more days could not be calculated safely."],
    "offset-only": ["Simple calibration accepted", "The overall calorie offset passed internal validation; movement scaling remains typical."],
    "fully-calibrated": ["Full calibration accepted", "The calorie offset and movement scale passed internal validation."],
    "defaults-retained": ["Typical settings kept", "The candidate was rejected; active parameters did not change."],
  };
  const eligibility = personalization.calibrationDecision.attemptEligibility;
  const outcome = personalization.calibrationDecision.outcome;
  const eligibilityCopy = uk ? {
    ineligible: "Технічні критерії спроби ще не виконані.",
    "offset-only": "Виконані критерії для спроби простого калібрування; повне калібрування ще не має всіх потрібних даних.",
    full: "Виконані технічні критерії для спроби повного калібрування; це не доводить його точність.",
  } : {
    ineligible: "Technical criteria for a calibration attempt are not met yet.",
    "offset-only": "The simple-calibration attempt criteria are met; full calibration still lacks one or more required inputs.",
    full: "Technical criteria for a full-calibration attempt are met; this does not prove accuracy.",
  };
  const outcomeCopy = uk ? {
    "not-attempted": "Результат: калібрування не запускалося.", invalid: "Результат: кандидат не перевірено через некоректні дані.",
    rejected: "Результат: кандидат відхилено; активні налаштування збережено.",
    "accepted-offset": "Результат: прийнято лише загальний зсув.", "accepted-full": "Результат: прийнято зсув і масштаб руху.",
  } : {
    "not-attempted": "Outcome: calibration was not attempted.", invalid: "Outcome: candidate was not validated because the data were invalid.",
    rejected: "Outcome: candidate rejected; active settings were retained.",
    "accepted-offset": "Outcome: only the overall offset was accepted.", "accepted-full": "Outcome: the offset and movement scale were accepted.",
  };
  return {
    title: copy[status][0],
    detail: copy[status][1],
    eligibility: eligibilityCopy[eligibility],
    outcome: outcomeCopy[outcome],
    reasons: personalization.calibrationDecision.reasons.map((reason) => calibrationReasonLabel(reason, uk)),
  };
}

function currentStateTitle(status: DiagnosticsDto["currentState"]["status"], uk: boolean) {
  if (status === "available") return uk ? "Поточна оцінка є" : "Current estimate is ready";
  if (status === "awaiting-recovery") return uk ? "Чекаємо, поки закриється пропуск" : "Waiting for a data gap to close";
  return uk ? "Поточної оцінки ще немає" : "No current estimate yet";
}

function forecastReasonLabel(reason: string, uk: boolean) {
  const labels: Record<string, string> = uk ? {
    "current-state-unavailable": "Немає поточної оцінки ваги моделі",
    "degraded-recovery": "Оцінка після пропуску даних слабка",
  } : {
    "current-state-unavailable": "No current model weight estimate",
    "degraded-recovery": "Estimate after a data gap is weak",
  };
  if (reason.startsWith("recovery-")) {
    return uk ? "Спочатку потрібно закрити пропуск у даних" : "A data gap must be closed first";
  }
  return labels[reason] ?? reason;
}

function limitationCopy(id: DiagnosticsDto["limitations"][number]["id"], uk: boolean) {
  const values = uk ? {
    "latent-state-not-scale-reading": "Поточна вага — внутрішня оцінка моделі, а не «що покажуть ваги завтра вранці».",
    "future-behavior-conditional": "Прогноз залежить від того, який режим ви обрали далі.",
    "measurement-noise-not-modeled": "Діапазон прогнозу не включає звичайну похибку вагів.",
    "parameter-uncertainty-not-modeled": "Діапазон ще не включає всі можливі помилки налаштувань моделі.",
    "hold-ecf": "Швидкі зміни рідини в тілі (наприклад від солі) модель зараз не рахує.",
    "long-horizon-numerical-quality": "Прогноз на рік перевіряється окремо й може бути грубішим.",
  } : {
    "latent-state-not-scale-reading": "Current weight is the model’s internal estimate, not “what the scale will show tomorrow morning.”",
    "future-behavior-conditional": "The forecast depends on the routine you choose next.",
    "measurement-noise-not-modeled": "Forecast ranges do not include ordinary scale noise.",
    "parameter-uncertainty-not-modeled": "Ranges do not yet include every possible model-setting error.",
    "hold-ecf": "Fast body-fluid shifts (for example from salt) are not calculated right now.",
    "long-horizon-numerical-quality": "A one-year forecast is checked per run and may be rougher.",
  };
  return values[id];
}

function refreshStageLabel(stage: string | null, uk: boolean): string | null {
  if (!stage) return null;
  const labels: Record<string, readonly [string, string]> = {
    queued: ["У черзі", "Queued"],
    claimed: ["Почато", "Started"],
    "invalidate-replay-suffix": ["Підготовка діапазону моделі", "Preparing model range"],
    "active-energy-production-convergence": ["Перерахунок Active Energy", "Recalculating Active Energy"],
    "active-energy-candidate-refresh": ["Оновлення оцінок навантаження", "Refreshing load estimates"],
    "training-glycogen-demand": ["Оновлення потреб силових тренувань", "Updating strength-training demand"],
    "stepper-glycogen-demand": ["Оновлення потреб крокового тренажера", "Updating stepper demand"],
    "glycogen-state-suffix": ["Оновлення стану глікогену", "Updating glycogen state"],
    "glycogen-state-replay": ["Перерахунок глікогену", "Replaying glycogen state"],
    "relative-muscle-suffix": ["Оновлення м'язових траєкторій", "Updating muscle trajectories"],
    "relative-muscle-suffix-published": ["Публікація м'язових траєкторій", "Publishing muscle trajectories"],
    "relative-muscle-suffix-replay": ["Перерахунок м'язових траєкторій", "Replaying muscle trajectories"],
    "ffm-hypertrophy-suffix": ["Оновлення складу тіла та гіпертрофії", "Updating body composition and hypertrophy"],
    "clear-exact-training-blocks": ["Завершення оновлення тренувань", "Finishing Training publication"],
    "model-recovery": ["Оцінка відновлення", "Estimating recovery"],
    "unified-publication": ["Публікація узгоджених результатів", "Publishing current results"],
    "unified-publication-candidate-computation": ["Підготовка результатів", "Preparing published results"],
    "acknowledge-generation": ["Завершення", "Finishing"],
    "recovered-null-due-at": ["Відновлення завдання оновлення", "Recovering the refresh request"],
    "stalled-lease-revoked": ["Безпечний повтор завдання", "Safely retrying the refresh"],
    "recovered-from-source-journal": ["Відновлення оновлення джерел", "Recovering source refresh"],
  };
  const label = labels[stage];
  return label ? label[uk ? 0 : 1] : null;
}

export function DiagnosticsClient() {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const recalculateCopy = recalculateModelPresentation(locale);
  const noActiveCopy = noActiveModelPresentation(locale);
  const [data, setData] = useState<DiagnosticsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noActiveModel, setNoActiveModel] = useState(false);
  const [recalculating, setRecalculating] = useState(false);
  const [actionComplete, setActionComplete] = useState<RecalculationPublicationStatus | null>(null);
  const actionRef = useRef(false);
  const actionControllerRef = useRef<AbortController | null>(null);
  const completionReadPendingRef = useRef(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const [refreshPending, setRefreshPending] = useState(false);
  const [refreshStage, setRefreshStage] = useState<string | null>(null);
  const [diagnosticsCurrent, setDiagnosticsCurrent] = useState(false);

  const loadDiagnostics = useCallback(async (signal?: AbortSignal) => {
    const response = await fetchCurrentModelRead("/api/diagnostics", {
      signal, onPending: () => { setDiagnosticsCurrent(false); setRefreshPending(true); },
    });
    if (!response.ok) {
      const failure = new Error(response.status === 404
        ? (uk ? "Немає активної моделі." : "No active model.")
        : (uk ? "Не вдалося завантажити діагностику." : "Could not load diagnostics."));
      if (response.status === 404) failure.name = "NoActiveModelDiagnosticsError";
      throw failure;
    }
    return response.json() as Promise<DiagnosticsDto>;
  }, [uk]);

  useEffect(() => {
    const controller = new AbortController();
    loadDiagnostics(controller.signal)
      .then((next) => { if (!controller.signal.aborted) {
        setData(next);
        setDiagnosticsCurrent(true);
        setError(null);
        setNoActiveModel(false);
        setRefreshPending(false);
        if (completionReadPendingRef.current) {
          completionReadPendingRef.current = false;
          setActionComplete("current");
        }
      } })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        completionReadPendingRef.current = false;
        if (cause instanceof ModelRefreshPendingError) setActionComplete(null);
        const failure = cause as DiagnosticsRequestError;
        if (failure.name === "NoActiveModelDiagnosticsError") {
          setData(EMPTY_DIAGNOSTICS);
          setDiagnosticsCurrent(true);
          setNoActiveModel(true);
        }
        setError(cause instanceof ModelRefreshPendingError
          ? (uk ? "Розрахунок ще триває. Можна повторити перевірку." : "The calculation is still updating. You can check again.")
          : cause instanceof Error ? cause.message : String(cause));
      });
    return () => { controller.abort(); actionControllerRef.current?.abort(); };
  }, [loadDiagnostics, readAttempt, uk]);

  useEffect(() => {
    if (!refreshPending) return;
    const controller = new AbortController();
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (controller.signal.aborted) return;
      if (Date.now() - startedAt >= 5 * 60_000) {
        setDiagnosticsCurrent(false);
        setError(uk ? "Розрахунок ще триває. Стан можна перевірити пізніше." : "The calculation is still running. Check its status again later.");
        setRefreshPending(false);
        return;
      }
      try {
        const { response, body } = await fetchRefreshStatus(controller.signal);
        if (!response.ok) throw new Error("Could not read model recalculation status");
        const status = body as { state?: string; stage?: string | null; errorType?: string | null };
        setRefreshStage(status.stage ?? null);
        if (status.state === "complete") {
          setDiagnosticsCurrent(false);
          setRefreshPending(false);
          setRefreshStage(null);
          completionReadPendingRef.current = true;
          setReadAttempt((value) => value + 1);
          return;
        }
        if (status.state === "retry-wait") {
          setDiagnosticsCurrent(false);
          setError(uk
            ? "Розрахунок тимчасово не завершився. Повторіть перерахунок пізніше."
            : "The calculation did not finish yet. Retry it later.");
          setRefreshPending(false);
          setRefreshStage(null);
          return;
        }
      } catch (cause: unknown) {
        if (!controller.signal.aborted) {
          setDiagnosticsCurrent(false);
          setError(cause instanceof Error ? cause.message : String(cause));
          setRefreshPending(false);
        }
        return;
      }
      timer = setTimeout(() => { void poll(); }, 1_500);
    };
    timer = setTimeout(() => { void poll(); }, 1_000);
    return () => { controller.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [refreshPending, uk]);

  async function fetchRefreshStatus(signal: AbortSignal): Promise<{ response: Response; body: unknown }> {
    const requestController = new AbortController();
    const forwardAbort = () => requestController.abort();
    signal.addEventListener("abort", forwardAbort, { once: true });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let removeAbortListener: () => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      removeAbortListener = () => signal.removeEventListener("abort", onAbort);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error("Model refresh status request timed out"));
        requestController.abort();
      }, 5_000);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetch("/api/forecast/action", { signal: requestController.signal });
          const body = await response.json();
          return { response, body };
        })(),
        timedOut,
        aborted,
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      signal.removeEventListener("abort", forwardAbort);
      removeAbortListener();
    }
  }

  async function submitManualRefresh(action: "initialize" | "recalculate", signal: AbortSignal): Promise<{ response: Response; body: unknown }> {
    const requestController = new AbortController();
    const forwardAbort = () => requestController.abort();
    signal.addEventListener("abort", forwardAbort, { once: true });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let removeAbortListener: () => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      removeAbortListener = () => signal.removeEventListener("abort", onAbort);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new Error("Manual model refresh request timed out"));
        requestController.abort();
      }, 5_000);
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await fetch("/api/forecast/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action }),
            signal: requestController.signal,
          });
          const body = await response.json().catch(() => null);
          return { response, body };
        })(),
        timedOut,
        aborted,
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      signal.removeEventListener("abort", forwardAbort);
      removeAbortListener();
    }
  }

  async function reconcileRefreshSubmission(signal: AbortSignal, fallbackError: string, generationBaseline: number, baselineWasRetryWait: boolean) {
    setDiagnosticsCurrent(false);
    const startedAt = Date.now();
    while (!signal.aborted && Date.now() - startedAt < 30_000) {
      let status: { state?: string; stage?: string | null; generation?: number; completedGeneration?: number; manualRecalculationGeneration?: number };
      try {
        const { response, body } = await fetchRefreshStatus(signal);
        if (!response.ok) throw new Error("Could not read model recalculation status");
        status = body as typeof status;
      } catch {
        if (signal.aborted) return;
        setRefreshPending(false);
        setRefreshStage(null);
        setError(fallbackError);
        return;
      }
      const manualGeneration = status.manualRecalculationGeneration ?? 0;
      const completedGeneration = status.completedGeneration ?? 0;
      const manualRefreshPending = manualGeneration > completedGeneration;
      const isNewManualRefreshPending = manualGeneration > generationBaseline && manualRefreshPending;
      const isRetryWaitGenerationResumed = baselineWasRetryWait
        && manualGeneration === generationBaseline && manualRefreshPending;
      const isThisManualRefreshPending = isNewManualRefreshPending || isRetryWaitGenerationResumed;
      if ((status.state === "queued" || status.state === "running") && isThisManualRefreshPending) {
        setError(null);
        setNoActiveModel(false);
        setRefreshStage(status.stage ?? "queued");
        setRefreshPending(true);
        return;
      }
      if (status.state === "retry-wait" && isNewManualRefreshPending) {
        setRefreshPending(false);
        setRefreshStage(null);
        setError(uk
          ? "Розрахунок тимчасово не завершився. Повторіть перерахунок пізніше."
          : "The calculation did not finish yet. Retry it later.");
        return;
      }
      const manualRefreshCompleted = (manualGeneration > generationBaseline || (baselineWasRetryWait && manualGeneration === generationBaseline))
        && completedGeneration >= manualGeneration;
      if (status.state === "complete" && manualRefreshCompleted) {
        setRefreshPending(false);
        setRefreshStage(null);
        setError(null);
        setNoActiveModel(false);
        completionReadPendingRef.current = true;
        setReadAttempt((value) => value + 1);
        return;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 1_000);
        const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); resolve(); };
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    if (!signal.aborted) {
      setRefreshPending(false);
      setRefreshStage(null);
      setError(fallbackError);
    }
  }

  async function runModelAction(action: "initialize" | "recalculate") {
    if (actionRef.current) return;
    actionRef.current = true;
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setRecalculating(true);
    setError(null);
    setActionComplete(null);
    let reconcileAmbiguousSubmission = false;
    let generationBaseline = 0;
    let baselineWasRetryWait = false;
    try {
      const { response: baselineResponse, body: baselineBody } = await fetchRefreshStatus(controller.signal);
      if (!baselineResponse.ok) throw new Error("Could not read model recalculation status");
      const baselineStatus = baselineBody as { state?: string; stage?: string | null; generation?: number; completedGeneration?: number; manualRecalculationGeneration?: number };
      generationBaseline = baselineStatus.manualRecalculationGeneration ?? 0;
      const baselineManualPending = generationBaseline > (baselineStatus.completedGeneration ?? 0)
        && generationBaseline <= (baselineStatus.generation ?? 0);
      baselineWasRetryWait = baselineStatus.state === "retry-wait" && baselineManualPending;
      if (baselineManualPending && (baselineStatus.state === "queued" || baselineStatus.state === "running")) {
        setDiagnosticsCurrent(false);
        setNoActiveModel(false);
        setRefreshStage(baselineStatus.stage ?? "queued");
        setRefreshPending(true);
        return;
      }
      reconcileAmbiguousSubmission = true;
      const { response, body: resultBody } = await submitManualRefresh(action, controller.signal);
      if (!response.ok) {
        const body = resultBody as { error?: string; reason?: string; message?: string } | null;
        if (modelReadIsPending(body) || body?.error === "operation_in_progress" || response.status === 429 || response.status >= 500) {
          const submissionError = uk
            ? "Не вдалося підтвердити запуск перерахунку. Перевіряємо його стан."
            : "Could not confirm whether recalculation was queued. Checking its status.";
          await reconcileRefreshSubmission(controller.signal, submissionError, generationBaseline, baselineWasRetryWait);
          return;
        }
        reconcileAmbiguousSubmission = false;
        throw new Error(action === "initialize"
          ? initializationFailureMessage(body?.reason ?? body?.message, locale)
          : (uk ? "Не вдалося перерахувати модель." : "Could not recalculate the model."));
      }
      const result = resultBody as { status?: unknown; modelPublicationStatus?: unknown } | null;
      if (result?.status === "queued") {
        setNoActiveModel(false);
        setDiagnosticsCurrent(false);
        setRefreshStage("queued");
        setRefreshPending(true);
        return;
      }
      const hasPublicationStatus = result?.modelPublicationStatus === "current"
        || result?.modelPublicationStatus === "stale";
      if (!hasPublicationStatus) {
        const submissionError = uk
          ? "Не вдалося підтвердити запуск перерахунку. Перевіряємо його стан."
          : "Could not confirm whether recalculation was queued. Checking its status.";
        await reconcileRefreshSubmission(controller.signal, submissionError, generationBaseline, baselineWasRetryWait);
        return;
      }
      reconcileAmbiguousSubmission = false;
      const publicationStatus: RecalculationPublicationStatus = result?.modelPublicationStatus === "current"
        ? "current"
        : result?.modelPublicationStatus === "stale" ? "stale" : "unknown";
      const next = await loadDiagnostics(controller.signal);
      if (controller.signal.aborted) return;
      setData(next);
      setDiagnosticsCurrent(true);
      setRefreshPending(false);
      setNoActiveModel(false);
      setActionComplete(publicationStatus);
    } catch (cause: unknown) {
      if (controller.signal.aborted) return;
      if (reconcileAmbiguousSubmission) {
        const submissionError = uk
          ? "Не вдалося підтвердити запуск перерахунку. Перевіряємо його стан."
          : "Could not confirm whether recalculation was queued. Checking its status.";
        await reconcileRefreshSubmission(controller.signal, submissionError, generationBaseline, baselineWasRetryWait);
        return;
      }
      const failure = cause as DiagnosticsRequestError;
      if (failure.name === "NoActiveModelDiagnosticsError") {
        setData(EMPTY_DIAGNOSTICS);
        setDiagnosticsCurrent(true);
        setNoActiveModel(true);
      }
      setError(cause instanceof ModelRefreshPendingError
        ? (uk ? "Розрахунок ще триває. Можна повторити перевірку." : "The calculation is still updating. You can check again.")
        : cause instanceof Error ? cause.message : String(cause));
    } finally {
      actionRef.current = false;
      setRecalculating(false);
    }
  }

  function runRecalculate() {
    return runModelAction(noActiveModel ? "initialize" : "recalculate");
  }

  const personalization = data ? personalizationCopy(data.personalization, uk) : null;
  const accuracyEvidence = forecastAccuracyEvidence(locale);
  const needsRecalculation = data
    ? modelNeedsRecalculation({
      daysModeled: data.dataContinuity.modeledDayCount,
      latestModeledDate: data.episode.latestModeledDate,
      currentPredictedWeightKg: data.currentState.predictedWeightKg,
    })
    : false;
  const actionLabel = noActiveModel ? noActiveCopy.primaryAction : recalculateCopy.action;
  const actionLoadingLabel = noActiveModel ? noActiveCopy.loadingAction : recalculateCopy.loadingAction;
  const hasCurrentDiagnostics = Boolean(data && diagnosticsCurrent && !refreshPending && !recalculating);

  return <main className={styles.page} aria-busy={refreshPending || recalculating}>
    <div className={styles.topbar}><Link className={styles.brand} href="/dashboard">BodyCast<span>{uk ? "Прозорість моделі" : "Model transparency"}</span></Link><AppNav active="diagnostics" /></div>
    <header className={styles.hero}>
      <div><p className={styles.eyebrow}>{uk ? "Діагностика · не оцінка здоров’я" : "Diagnostics · not a health score"}</p><h1>{uk ? "Що модель знає — і чого не знає." : "What the model knows—and what it does not."}</h1><p>{uk ? "Тут кілька окремих перевірок: дані, підлаштування під вас, пропуски й прогноз. Одного спільного бала немає." : "There are several separate checks: data, tuning to you, gaps, and forecast. There is no single overall score."}</p></div>
    </header>
    {hasCurrentDiagnostics && <aside className={styles.accuracyNotice} role="note"><strong>{accuracyEvidence.title}</strong><span>{accuracyEvidence.detail}</span></aside>}
    {!hasCurrentDiagnostics && !error && !refreshPending && !recalculating && <section className={styles.loading} role="status" aria-live="polite">{uk ? "Завантажуємо стан моделі…" : "Loading model status…"}</section>}
    {error && <section className={styles.error} role="status"><strong>{refreshPending ? (uk ? "Модель оновлюється" : "Model updating") : noActiveModel ? (uk ? "Модель ще не створена" : "Model not created yet") : (uk ? "Діагностика недоступна" : "Diagnostics unavailable")}</strong><span>{error}</span><div className={styles.actions}>
      {!noActiveModel && <button type="button" disabled={recalculating || refreshPending} onClick={() => { setError(null); setReadAttempt((value) => value + 1); }}>{uk ? "Повторити перевірку" : "Check again"}</button>}
      <button type="button" disabled={recalculating || refreshPending} aria-busy={recalculating} onClick={() => void runRecalculate()}>{recalculating ? actionLoadingLabel : actionLabel}</button><Link href="/dashboard">{uk ? "Перейти до огляду" : "Go to dashboard"}</Link><Link href="/history">{uk ? "Додати дані" : "Add data"}</Link></div></section>}
    {recalculating || (refreshPending && !error) ? (
      <section className={styles.actionProgress} role="status" aria-live="polite" aria-busy="true">
        <span className={styles.actionProgressMarker} aria-hidden="true" />
        <div><strong>{uk ? "Перераховуємо модель" : "Recalculating the model"}</strong><span>{uk ? "Розрахунок триває на сервері й завершиться, навіть якщо закрити цю сторінку." : "The calculation continues on the server if you leave this page."}{refreshStageLabel(refreshStage, uk) ? ` · ${refreshStageLabel(refreshStage, uk)}` : ""}</span></div>
      </section>
    ) : null}
    {hasCurrentDiagnostics && data && <>
      <section className={styles.recalculateBanner} aria-label={actionLabel}>
        <div><strong>{diagnosticsRecalculateTitle({ noActiveModel, needsRecalculation, daysModeled: data.dataContinuity.modeledDayCount }, locale)}<HelpTip>{uk ? "Кнопка бере записи з таблиці «Історія», заново рахує фізіологічну модель, зберігає результат і за потреби сама оцінює стан після пропуску для Діагностики, Прогнозу та Цілі. Самі записи здоров’я вона не змінює." : "This reads Health History, recalculates the physiology model, saves results, and when needed estimates state after a data gap for Diagnostics, Forecast, and Goal. It does not edit health records."}</HelpTip></strong><span>{noActiveModel ? noActiveCopy.detail : recalculateCopy.hint}</span>{error && noActiveModel && <span>{error}</span>}</div>
        <button type="button" className={needsRecalculation || noActiveModel ? styles.recalculatePrimary : styles.recalculateSecondary} disabled={recalculating || refreshPending} aria-busy={recalculating} onClick={() => void runRecalculate()}>{recalculating ? actionLoadingLabel : actionLabel}</button>
      </section>
      {actionComplete ? (
        <p className={styles.actionComplete} role="status" aria-live="polite">{recalculateCompletionMessage(actionComplete, locale)}</p>
      ) : null}

      <section className={styles.overview} aria-label={uk ? "Огляд стану моделі" : "Model status overview"}>
        <article data-kind="state" data-level={data.currentState.level}>
          <div className={styles.cardTop}><span>{uk ? "Поточна оцінка" : "Current estimate"}<HelpTip>{uk ? "Внутрішня оцінка складу тіла після останнього порахованого дня. Вона може не збігатися з ранковим показом вагів через воду, їжу та шум вимірювання." : "The internal body-state estimate after the latest calculated day. It can differ from a morning weigh-in because of water, food, and measurement noise."}</HelpTip></span><b>{levelLabel(data.currentState.level, uk)}</b></div>
          <strong>{currentStateTitle(data.currentState.status, uk)}</strong>
          <p>{uk ? "Тип стартової оцінки" : "Starting estimate type"}: {data.currentState.source ? <ModelStateSource value={data.currentState.source} uk={uk} /> : "—"}</p>
          <a className={styles.modelViewAction} href="#model-estimate-details">{uk ? "Переглянути модель" : "View model"}</a>
        </article>
        <article data-kind="coverage" data-level={data.dataContinuity.level}>
          <div className={styles.cardTop}><span>{uk ? "Покриття · вся модельна історія" : "Coverage · full model history"}<HelpTip>{uk ? "Діапазон і лічильники охоплюють поточний, придатний для читання префікс від початку епізоду моделі до останнього змодельованого дня. Календарні дні, модельні дні та зважування мають різні знаменники." : "The range and counts cover the current readable model prefix from the episode start through the latest modeled day. Calendar days, modeled days, and weigh-ins use different denominators."}</HelpTip></span><b>{levelLabel(data.dataContinuity.level, uk)}</b></div>
          <strong>{data.episode.id === 0 ? (uk ? "Історію ще не пораховано" : "History not calculated yet") : `${data.dataContinuity.fullHistory.completeDayCount}/${data.dataContinuity.fullHistory.modeledDayCount} ${uk ? "повних модельних днів" : "complete modeled days"}`}</strong>
          <p>{data.episode.id === 0 ? (uk ? "Записи здоров’я ще не стали модельними днями." : "Health records have not become modeled days yet.") : `${data.dataContinuity.fullHistory.startDate} — ${data.dataContinuity.fullHistory.endDate ?? "—"} · ${data.dataContinuity.fullHistory.calendarDayCount} ${uk ? "календарних днів" : "calendar days"}`}</p>
          <p>{data.episode.id === 0 ? "" : `${data.dataContinuity.fullHistory.incompleteDayCount} ${uk ? "неповних" : "incomplete"} · ${data.dataContinuity.fullHistory.unmodeledCalendarDayCount} ${uk ? "без модельного дня" : "without a model day"} · ${data.dataContinuity.fullHistory.weightObservationCount} ${uk ? "днів зі зважуванням" : "weigh-in days"}`}</p>
          <p>{data.episode.id === 0 ? "" : `${uk ? "Харчування" : "Nutrition"}: ${data.dataContinuity.fullHistory.observedNutritionDayCount} ${uk ? "спостережених" : "observed"} · ${data.dataContinuity.fullHistory.imputedNutritionDayCount} ${uk ? "заповнених" : "imputed"} · ${data.dataContinuity.fullHistory.unresolvedNutritionDayCount} ${uk ? "невирішених" : "unresolved"}`}</p>
        </article>
        <article data-kind="personalization" data-level={data.personalization.level}>
          <div className={styles.cardTop}><span>{uk ? "Персоналізація" : "Personalization"}<HelpTip>{uk ? "Модель порівнює прогнозовану й записану вагу. За достатньої тривалості та різноманітності історії вона може обережно скоригувати енергобаланс і реакцію на активність." : "The model compares predicted and logged weight. With enough long and varied history, it can cautiously tune energy balance and activity response."}</HelpTip></span><b>{levelLabel(data.personalization.level, uk)}</b></div>
          <strong>{personalization?.title}</strong><p>{personalization?.detail}</p>
        </article>
        <article data-kind="availability" data-level={data.forecastReadiness.level}>
          <div className={styles.cardTop}><span>{uk ? "Доступність сценарію" : "Scenario availability"}</span><b>{data.forecastReadiness.allowed ? (uk ? "Доступний" : "Available") : levelLabel(data.forecastReadiness.level, uk)}</b></div>
          <strong>{data.forecastReadiness.allowed ? (uk ? "Сценарій можна розрахувати" : "Scenario can be calculated") : (uk ? "Зараз заблоковано" : "Currently blocked")}</strong>
          <p>{data.forecastReadiness.initialStateSource ? <>{uk ? "Тип стартової оцінки" : "Starting estimate type"}: <ModelStateSource value={data.forecastReadiness.initialStateSource} uk={uk} /></> : data.forecastReadiness.reasons.map((reason) => forecastReasonLabel(reason, uk)).join(", ")}</p>
        </article>
      </section>

      <section className={styles.modelWorkspace} aria-label={uk ? "Стан і походження оцінки" : "State and estimate sources"}>
        <article id="model-estimate-details" tabIndex={-1} className={`${styles.panel} ${styles.modelPanel} ${styles.modelEstimateAnchor}`} data-kind="state">
          <p className={styles.eyebrow}>{uk ? "Оцінка моделі" : "Model estimate"}<HelpTip>{uk ? "Це розрахований внутрішній стан на кінець останнього обробленого дня, а не показ вагів. Вага моделі складається з окремо показаних компартментів." : "This is the calculated internal state at the end of the latest processed day, not a scale reading. Model weight is composed of the compartments shown below."}</HelpTip></p>
          <h2>{uk ? "Що модель оцінює зараз" : "What the model estimates now"}</h2>
          <div className={styles.currentWeight}><span>{uk ? "Розрахункова вага" : "Estimated weight"}</span><strong>{number(data.currentState.predictedWeightKg, 1)} kg</strong><small>{uk ? "Стан на останній змодельований день" : "State at latest modeled day"} · {modeledDayStatusLabel(data.energyHistory.latestModeledDay?.status ?? null, uk)}</small></div>
          <dl className={styles.metrics}>
            <div><dt>{uk ? "Жир" : "Fat mass"}</dt><dd>{number(data.currentState.fatMassKg, 1)} kg</dd></div>
            <div><dt>{uk ? "Нежирова тканина (без глікогену й ECF)" : "Lean tissue (excl. glycogen & ECF)"}<HelpTip>{uk ? "Компартмент leanTissueKg моделі Hall/Forbes — це не скелетний м’яз і не вся маса без жиру. Глікоген з водою та позаклітинна рідина показані окремо." : "Hall/Forbes leanTissueKg is not skeletal muscle and not all non-fat mass. Glycogen with water and extracellular fluid are shown separately."}</HelpTip></dt><dd>{number(data.currentState.leanTissueKg, 1)} kg</dd></div>
            <div><dt>{uk ? "Глікоген, вода й ECF" : "Glycogen, water & ECF"}<HelpTip>{uk ? "Залишок, що замикає рівняння ваги: розрахункова вага − жир − нежирова тканина." : "The residual that closes the weight equation: estimated weight − fat − lean tissue."}</HelpTip></dt><dd>{number(data.currentState.glycogenAndExtracellularFluidMassKg, 1)} kg</dd></div>
          </dl>
          <p className={styles.note}>{uk ? "Ранкове зважування може відрізнятися через воду, їжу в травній системі та звичайну похибку вагів." : "A morning weigh-in can differ because of water, food in the digestive system, and ordinary scale noise."}</p>
          {(data.experimentalEnergySummary || data.energyHistory.latestModeledDay || data.energyHistory.previousCompletedDays.length > 0) && <div className={styles.energySummary} aria-label={uk ? "Додаткові оцінки енерговитрат" : "Additional energy estimates"}>
            <p className={styles.subheading}>{uk ? "Енерговитрати" : "Energy use"}</p>
            <dl className={styles.energyMetrics}>
               <div><dt>{uk ? "Енерговитрати останнього змодельованого дня" : "Expenditure on latest modeled day"}<HelpTip>{uk ? "Оцінка моделі для конкретного останнього дня в історії. Це не вимір сьогоднішніх витрат." : "The model estimate for the exact latest day in history. It is not a measurement of today's expenditure."}</HelpTip></dt><dd>{data.energyHistory.latestModeledDay?.expenditureKcalPerDay === null || !data.energyHistory.latestModeledDay ? (uk ? "немає оцінки" : "estimate unavailable") : `${number(data.energyHistory.latestModeledDay.expenditureKcalPerDay)} kcal`}<small>{data.energyHistory.latestModeledDay?.date ? formatDiagnosticDate(data.energyHistory.latestModeledDay.date, intlLocale) : "—"}</small></dd></div>
              {data.experimentalEnergySummary && <>
                 <div><dt>{uk ? "Типова підтримка · середнє за 28 днів" : "Typical maintenance · 28-day average"}<HelpTip>{uk ? "Середнє арифметичне доступних модельних оцінок добових енерговитрат у ковзному календарному вікні на 28 днів, що закінчується останнім днем з оцінкою. Потрібно щонайменше 14 придатних модельних днів; відсутні дні не вважаються нулем. Це довгостроковий орієнтир моделі, а не точний припис калорій. Значення останнього дня може відрізнятися: це оцінка одного дня, тоді як середнє враховує придатні дні у вікні." : "The arithmetic mean of available modeled daily expenditure estimates in a rolling 28-calendar-day window ending on the latest day with an estimate. At least 14 eligible modeled days are required; missing days are not treated as zero. This is a long-term model reference, not an exact calorie prescription. The latest-day estimate can differ: it describes one day, while the average includes eligible days in the window."}</HelpTip></dt><dd>{number(data.experimentalEnergySummary.recentTypicalMaintenanceKcalPerDay)} kcal<small>{data.experimentalEnergySummary.typicalMaintenanceEligibleDays}/28 {uk ? "придатних модельних днів" : "eligible modeled days"}</small></dd></div>
                <div><dt>{uk ? "Енерговитрати у спокої · RMR" : "Resting expenditure · RMR"}<HelpTip>{uk ? "Окремий компонент витрат у спокої; не включає повні добові витрати на рух і перетравлення їжі." : "The resting component only; it does not include total daily movement and digestion expenditure."}</HelpTip></dt><dd>{number(data.experimentalEnergySummary.restingRmrKcalPerDay)} kcal</dd></div>
              </>}
            </dl>
            <section className={styles.energyHistory} aria-label={uk ? "Оцінки енерговитрат за сім календарних днів перед останнім модельним днем" : "Expenditure estimates for the seven calendar days before the latest modeled day"}>
              <h3>{uk ? "Сім календарних днів перед останнім змодельованим днем" : "Seven calendar days before the latest modeled day"}</h3>
              {data.energyHistory.previousCompletedDays.length > 0 ? <ul>{data.energyHistory.previousCompletedDays.map((day) => <li key={day.date}><time dateTime={day.date}>{formatDiagnosticDate(day.date, intlLocale)}</time><span>{uk ? "оцінка моделі" : "model estimate"}</span><strong>{day.expenditureKcalPerDay === null ? (uk ? "немає актуальної оцінки" : "no current estimate") : `${number(day.expenditureKcalPerDay)} kcal`}</strong></li>)}</ul> : <p>{uk ? "Актуальної енерговитрати за попередні дні немає." : "No current expenditure estimates are available for previous days."}</p>}
              <p className={styles.note}>{uk ? "Показано саме сім дат безпосередньо перед останнім модельним днем. Неповні, відсутні або застарілі оцінки позначені як недоступні, а не як 0 kcal." : "These are the seven dates immediately before the latest modeled day; incomplete, missing, or stale estimates are marked unavailable, never as 0 kcal."}</p>
            </section>
          </div>}
        </article>
        <article className={`${styles.panel} ${styles.coveragePanel}`} data-kind="coverage" data-level={data.dataContinuity.level}>
          <div className={styles.sectionHead}><div><p className={styles.eyebrow}>{uk ? "Окреме ковзне вікно" : "Separate rolling window"}</p><h2>{uk ? "Харчування · до 28 календарних днів" : "Nutrition · up to 28 calendar days"}</h2></div><span className={styles.statusPill} data-level={data.dataContinuity.level}>{levelLabel(data.dataContinuity.level, uk)}</span></div>
          <p className={styles.note}>{data.dataContinuity.windowStartDate && data.dataContinuity.windowEndDate ? `${data.dataContinuity.windowStartDate} — ${data.dataContinuity.windowEndDate}` : (uk ? "Немає актуального ковзного вікна" : "No current rolling window")}</p>
          <p className={styles.coverageSummary}>{data.episode.id === 0 ? (uk ? "Історію ще не пораховано" : "History not calculated yet") : `${data.dataContinuity.completeDayCount}/${data.dataContinuity.modeledDayCount} ${uk ? "повних порахованих днів" : "complete calculated days"}`}</p>
          <p className={styles.note}>{uk ? "Цей окремий 28-денний показник використовується для недавнього покриття й розрахунку підтримки. Повна історія показана окремо вище." : "This separate 28-day measure is used for recent coverage and maintenance estimates. Full model history is shown separately above."}</p>
          <div className={styles.provenance} aria-label={uk ? "Походження даних про калорії" : "Nutrition data provenance"}>
            <span><i data-kind="observed" />{uk ? "Записано вами" : "Logged by you"}<b>{data.episode.id === 0 ? "—" : data.dataContinuity.nutrition.observedDayCount}</b></span>
            <span><i data-kind="imputed" />{uk ? "Заповнено із сусідніх днів" : "Filled from nearby days"}<b>{data.episode.id === 0 ? "—" : data.dataContinuity.nutrition.imputedDayCount}</b></span>
            <span><i data-kind="missing" />{uk ? "Без даних про калорії" : "Missing calories"}<b>{data.episode.id === 0 ? "—" : data.dataContinuity.nutrition.unresolvedDayCount}</b></span>
          </div>
          <dl className={styles.coverageFacts}>
            <div><dt>{uk ? "Неповні модельні дні у вікні" : "Incomplete modeled days in window"}</dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.incompleteDayCount}</dd></div>
            <div><dt>{uk ? "Днів зі зважуванням у вікні" : "Weigh-in days in window"}</dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.weightObservationCount}</dd></div>
            <div><dt>{uk ? "Невідомі інтервали" : "Unknown intervals"}</dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.unknownIntervalCount}</dd></div>
            <div><dt>{uk ? "Дні, що потребують уточнення" : "Days needing clarification"}</dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.unresolvedDayCount}</dd></div>
          </dl>
          <p className={styles.note}>{data.episode.id === 0 ? (uk ? "Після першого розрахунку тут з’явиться розподіл записів." : "The record breakdown will appear here after the first calculation.") : (uk ? "Якщо робочий інтервал не записаний, модель вважає, що додаткової активності на роботі не було. Інші записи цього дня не вважаються втраченими." : "If no work interval is logged, the model assumes no additional occupational activity. Other records for that day are not treated as missing.")}</p>
        </article>
      </section>

      <section className={`${styles.panel} ${styles.personalizationPanel}`} data-kind="personalization" data-level={data.personalization.level} aria-labelledby="diagnostics-personalization-heading">
        <p>{personalization?.detail}</p>
        <dl className={styles.calibrationDecision}>
          <div><dt>{uk ? "Критерії спроби" : "Attempt eligibility"}</dt><dd>{personalization?.eligibility}</dd></div>
          <div><dt>{uk ? "Результат кандидата" : "Candidate outcome"}</dt><dd>{personalization?.outcome}</dd></div>
        </dl>
        {personalization?.reasons.length ? <ul className={styles.calibrationReasons}>{personalization.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
        <div className={styles.gates}>{data.personalization.gates.map((gate) => { const help = gateHelp(gate, uk); return <div key={gate.id} data-met={gate.met}><span>{gateLabel(gate, uk)}{help && <HelpTip>{help}</HelpTip>}</span><strong>{number(gate.current, gate.unit === "coefficient-of-variation" ? 2 : 0)} / {gate.required}{gate.unit === "kcal/day-sd" ? (uk ? " ккал/день" : " kcal/day SD") : gate.unit === "days" ? ` ${uk ? "днів" : "days"}` : ""}</strong><small>{gate.met ? (uk ? "критерій виконано" : "criterion met") : (uk ? "критерій не виконано" : "criterion not met")}</small></div>; })}</div>
        <p className={styles.note}>{uk ? "20 зважувань / 28 календарних днів дають лише право спробувати просте калібрування. 35 / 56 і достатня мінливість руху дають лише право спробувати повне. Прийняття кандидата означає проходження внутрішньої перевірки, а не доказ точності майбутнього Forecast. Повні модельні дні й календарний проміжок між зважуваннями мають різні знаменники." : "20 weigh-ins / 28 calendar days only make a simple calibration attempt eligible. 35 / 56 plus sufficient movement variation only make a full attempt eligible. An accepted candidate passed internal validation; it does not prove future Forecast accuracy. Complete modeled days and calendar span between weigh-ins use different denominators."}</p>
      </section>

      <section className={styles.readinessGrid} aria-label={uk ? "Пропуски та наступна дія" : "History gaps and next step"}>
        <article className={`${styles.panel} ${styles.recoveryPanel}`} data-level={data.recovery.level}>
          <p className={styles.eyebrow}>{uk ? "Безперервність розрахунку" : "Calculation continuity"}</p>
          <h2>{uk ? "Як пропуски вплинули на оцінку" : "How gaps affected the estimate"}<HelpTip>{uk ? "Критичний пропуск — це ділянка, де бракує даних, потрібних для послідовного розрахунку стану тіла. Тут показані точні дати та наслідок для поточної оцінки." : "A critical gap is a period missing data required for a sequential body-state calculation. This card shows the exact dates and the effect on the current estimate."}</HelpTip></h2>
          <p className={styles.largeStatus}>{recoveryStatusLabel(data.recovery.status, uk)}</p>
          {data.recovery.gaps.length > 0 ? <ul className={styles.gapList}>{data.recovery.gaps.map((gap) => <li key={`${gap.startDate}-${gap.endDate}`}><strong>{formatDiagnosticDate(gap.startDate, intlLocale)}{gap.endDate && gap.endDate !== gap.startDate ? ` — ${formatDiagnosticDate(gap.endDate, intlLocale)}` : ""}</strong><span>{gap.durationDays} {uk ? "дн." : "days"}</span></li>)}</ul> : <p>{data.episode.id === 0 ? (uk ? "Модель ще не має порахованої історії." : "The model has not calculated any history yet.") : (uk ? "У порахованій історії немає ділянок, які розривають розрахунок." : "There are no periods in the calculated history that break the calculation.")}</p>}
          <p>{data.currentState.source ? <>{uk ? "Тип поточної оцінки" : "Current estimate type"}: <ModelStateSource value={data.currentState.source} uk={uk} />.</> : (uk ? "Надійної поточної оцінки поки немає, тому прогноз заблоковано." : "There is no reliable current estimate yet, so forecasting is blocked.")}</p>
        </article>
        <article className={`${styles.panel} ${styles.readinessPanel}`} data-level={data.forecastReadiness.level}>
          <p className={styles.eyebrow}>{uk ? "Доступність сценарію" : "Scenario availability"}</p>
          <div className={styles.readinessTitle}><h2>{data.forecastReadiness.allowed ? (uk ? "Сценарій можна розрахувати" : "Scenario can be calculated") : (uk ? "Для сценарію потрібна актуальна оцінка" : "A current estimate is needed for this scenario")}</h2><span className={styles.statusPill} data-level={data.forecastReadiness.allowed ? "informational" : data.forecastReadiness.level}>{data.forecastReadiness.allowed ? (uk ? "Доступний" : "Available") : levelLabel(data.forecastReadiness.level, uk)}</span></div>
          <p>{data.forecastReadiness.allowed ? (uk ? "Це перевіряє доступність поточного стану й входів. Точність прогнозу наведена окремо." : "This checks whether the current state and inputs are available. Forecast accuracy is reported separately.") : noActiveModel ? noActiveCopy.detail : (uk ? "Перевірте пропуски або дочекайтеся нових зважувань. Якщо історія вже має нові дні — перерахуйте модель." : "Review the gaps or wait for new weigh-ins. If newer days are already in history, recalculate the model.")}</p>
          {!data.forecastReadiness.allowed && data.forecastReadiness.reasons.length > 0 && <ul className={styles.reasonList}>{data.forecastReadiness.reasons.map((reason) => <li key={reason}>{forecastReasonLabel(reason, uk)}</li>)}</ul>}
          <div className={styles.actions}><button type="button" disabled={recalculating || refreshPending} aria-busy={recalculating} onClick={() => void runRecalculate()}>{recalculating ? actionLoadingLabel : actionLabel}</button><Link href="/forecast">{uk ? "Відкрити прогноз" : "Open forecast"}</Link><Link href="/history">{uk ? "Перевірити історію" : "Review history"}</Link></div>
        </article>
      </section>

      <section className={`${styles.panel} ${styles.limitationsPanel}`} data-kind="limitations">
        <p className={styles.eyebrow}>{uk ? "Межі інтерпретації" : "Interpretation limits"}</p>
        <h2>{uk ? "Що не варто висновувати" : "What not to infer"}</h2>
        <ul className={styles.limitations}>{data.limitations.map((item) => <li key={item.id} data-scope={item.scope}><span>{item.scope === "current-state" ? (uk ? "Поточна оцінка" : "Current estimate") : item.scope === "forecast" ? (uk ? "Прогноз" : "Forecast") : (uk ? "Модель" : "Model")}</span>{limitationCopy(item.id, uk)}</li>)}</ul>
      </section>
      <p className={styles.technicalIntro}>{uk ? "Службова інформація про розрахунок: версія алгоритму, час оновлення та показники якості. Вона потрібна переважно для перевірки й пошуку помилок; для щоденного користування її можна не відкривати." : "Calculation metadata: algorithm version, update time, and quality metrics. It is mainly for verification and troubleshooting and can stay closed in everyday use."}</p>
      <details className={styles.technical}><summary onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        const details = event.currentTarget.parentElement as HTMLDetailsElement | null;
        if (details) details.open = !details.open;
      }}>{uk ? "Технічні деталі" : "Technical details"}</summary><dl><div><dt>{uk ? "Версія моделі" : "Model version"}</dt><dd>{data.episode.id === 0 ? "—" : data.episode.modelVersion}</dd></div><div><dt>{uk ? "Оновлено" : "Updated"}</dt><dd>{data.episode.id === 0 ? "—" : new Intl.DateTimeFormat(intlLocale, { dateStyle: "medium", timeStyle: "short", timeZone: data.episode.timezone }).format(new Date(data.episode.updatedAt))}</dd></div><div><dt>{uk ? "Статус калібрування" : "Calibration status"}</dt><dd>{data.personalization.status}</dd></div><div><dt>{uk ? "Оцінена корекція енергобалансу" : "Estimated energy-balance correction"}</dt><dd>{number(data.personalization.initialization.estimatedCorrectionKcalPerDay)} kcal/day</dd></div><div><dt>{uk ? "Впевненість initialization" : "Initialization confidence"}</dt><dd>{data.personalization.initialization.confidence}</dd></div><div><dt>{uk ? "Застосована корекція" : "Applied correction"}</dt><dd>{number(data.personalization.initialization.appliedCorrectionKcalPerDay)} kcal/day · {data.personalization.initialization.applied ? (uk ? "застосовано" : "applied") : (uk ? "не застосовано" : "not applied")}</dd></div><div><dt>{uk ? "Пояснення" : "Explanation"}</dt><dd>{data.episode.id === 0 ? (uk ? "Модель ще не створена." : "The model has not been created yet.") : uk && !data.personalization.initialization.applied ? "Оцінку збережено для аудиту, але не застосовано без сильніших незалежних доказів." : data.personalization.initialization.explanation}</dd></div><div><dt>{uk ? "Масштаб активності" : "Activity scale"}</dt><dd>{number(data.personalization.activityCalibration, 3)}</dd></div><div><dt>Recovery ESS</dt><dd>{number(data.recovery.normalizedEffectiveSampleSize, 3)}</dd></div><div><dt>{uk ? "Макс. вага частинки" : "Maximum particle weight"}</dt><dd>{number(data.recovery.maximumWeight, 3)}</dd></div><div><dt>{uk ? "Алгоритм відновлення" : "Recovery algorithm"}</dt><dd>{data.recovery.algorithmVersion ?? "—"}</dd></div></dl></details>
    </>}
  </main>;
}
