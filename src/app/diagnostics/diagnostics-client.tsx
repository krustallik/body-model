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
  type RecalculationPublicationStatus,
} from "@/modules/model-forecast/forecast-ui";
import { workoutsWord } from "@/i18n/count-word";
import { unitLabel } from "@/modules/days/metric-format";
import { IntakeDaysPanel } from "./intake-days-panel";
import { ModelCoveragePanel } from "./model-coverage-panel";
import { summarizeModelStatus } from "./model-status";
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
    nutrition: { observedDayCount: 0, recordedDayCount: 0, imputedDayCount: 0, unresolvedDayCount: 0 },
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

type DiagnosticsRequestError = Error & { code?: string; prerequisites?: { missingProfileFields: string[]; weighInCount: number } };

const number = (value: number | null, locale: string) => value === null
  ? "—"
  : new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);

/** Local date and time of the next daily model slot, in the model timezone. */
function formatScheduledSlot(iso: string, timeZone: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

function levelLabel(level: DiagnosticLevel, uk: boolean) {
  return ({ good: uk ? "Готово" : "Ready", limited: uk ? "З обмеженнями" : "Limited", blocked: uk ? "Потрібна увага" : "Needs attention", informational: uk ? "Довідково" : "Information" })[level];
}

function gateLabel(gate: DiagnosticGate, uk: boolean) {
  const labels = uk ? {
    "offset-observations": "Скільки зважувань для простого підлаштування", "offset-span": "Скільки днів історії для простого підлаштування",
    "full-observations": "Скільки зважувань для повного підлаштування", "full-span": "Скільки днів історії для повного підлаштування",
    "activity-standard-deviation": "Різниця руху між днями", "activity-coefficient-of-variation": "Різниця руху відносно середнього",
  } : {
    "offset-observations": "Weigh-ins for simple tuning", "offset-span": "History span for simple tuning",
    "full-observations": "Weigh-ins for full tuning", "full-span": "History span for full tuning",
    "activity-standard-deviation": "Movement difference between days", "activity-coefficient-of-variation": "Movement difference relative to average",
  };
  return labels[gate.id];
}

function gateHelp(gate: DiagnosticGate, uk: boolean) {
  if (gate.id === "offset-observations" || gate.id === "full-observations") return uk
    ? "Скільки днів із вашим зважуванням модель може використати для звірки. Зліва — скільки є, справа — скільки потрібно."
    : "How many days with your weigh-in the model can use for checking. Left is what you have; the second figure is what is needed.";
  if (gate.id === "offset-span" || gate.id === "full-span") return uk
    ? "Це календарний проміжок між першим і останнім придатним зважуванням, а не кількість повних модельних днів."
    : "This is the calendar span between the first and last usable weigh-in, not the number of complete modeled days.";
  if (gate.id === "activity-standard-deviation") return uk
    ? "Наскільки сильно відрізнялися ваші витрати на рух у різні дні, у ккал/день. Щоб модель могла відокремити вплив руху від інших причин зміни ваги, різниця має бути не менше потрібної. «—» означає, що показник ще неможливо надійно порахувати."
    : "How much your movement expenditure differed between days, in kcal/day. For the model to separate movement from other causes of weight change, the difference must reach the required level. A dash means it cannot yet be estimated reliably.";
  if (gate.id === "activity-coefficient-of-variation") return uk
    ? "Та сама різниця руху, але у відсотках від вашого середнього рівня активності. 20% означає, що денна активність має змінюватися приблизно на п’яту частину від середньої. «—» означає, що придатних днів ще замало."
    : "The same movement difference as a percentage of your average activity. 20% means daily activity should vary by about a fifth of the average. A dash means there are not enough usable days yet.";
  return null;
}

function gateValue(value: number | null, unit: DiagnosticGate["unit"], uk: boolean) {
  if (value === null) return "—";
  if (unit === "coefficient-of-variation") return `${Math.round(value * 100)}%`;
  if (unit === "kcal/day-sd") return `${Math.round(value)} ${uk ? "ккал/день" : "kcal/day"}`;
  if (unit === "days") return `${Math.round(value)} ${uk ? "дн." : "days"}`;
  return String(Math.round(value));
}

function energyForWindow(data: DiagnosticsDto | null, days: 7 | 14 | 28): { days: number; maintenance: number | null; resting: number | null } {
  const window = data?.energyWindows?.find((item) => item.days === days);
  if (window) return { days, maintenance: window.maintenanceKcalPerDay, resting: window.restingKcalPerDay };
  const legacy = data?.experimentalEnergySummary;
  return { days: 28, maintenance: legacy?.recentTypicalMaintenanceKcalPerDay ?? null, resting: legacy?.restingRmrKcalPerDay ?? null };
}

function formatDiagnosticDate(value: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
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

function calibrationReasonLabel(reason: string, uk: boolean): { text: string; help: string } {
  const labels: Record<string, { uk: [string, string]; en: [string, string] }> = {
    "incomplete-simulation-day": {
      uk: ["Неповні модельні дні не дозволили перевірити кандидата.", "У частині днів не вистачило даних (наприклад, калорій), тому модель не змогла чесно перевірити підібрані значення."],
      en: ["Incomplete modeled days prevented candidate validation.", "Some days lacked data (for example calories), so the model could not fairly validate the tuned values."],
    },
    "insufficient-activity-variation": {
      uk: ["Рух змінювався недостатньо, щоб окремо оцінити його масштаб.", "Щоб відрізнити вплив руху від інших причин зміни ваги, активність має помітно різнитися між днями. Зараз вона майже однакова."],
      en: ["Movement varied too little to estimate its scale separately.", "To tell movement apart from other causes of weight change, activity has to differ clearly between days. Right now it is almost constant."],
    },
    "weak-two-parameter-identifiability": {
      uk: ["За цією історією не вдалося надійно розділити зсув калорій і масштаб руху.", "Модель підбирає два числа: загальну поправку калорій і силу впливу руху. Якщо різні пари чисел однаково добре пояснюють вашу вагу, їх не можна відрізнити, і підлаштування відхиляється."],
      en: ["The history could not reliably distinguish a calorie offset from movement scaling.", "The model fits two numbers: an overall calorie correction and the strength of movement’s effect. If different pairs explain your weight equally well, they cannot be told apart and the tuning is rejected."],
    },
    "parameter-at-bound": {
      uk: ["Кандидат уперся в межу параметра; типові налаштування залишено.", "Найкраще значення опинилося на краю дозволеного діапазону (поправка калорій до ±500 ккал/день, рух 0,5–1,5×). Це ознака, що дані не звужують відповідь надійно."],
      en: ["The candidate reached a parameter bound; typical settings were kept.", "The best value landed on the edge of the allowed range (calorie correction up to ±500 kcal/day, movement 0.5–1.5×). That suggests the data do not pin the answer down reliably."],
    },
    "validation-improvement-too-small": {
      uk: ["Кандидат недостатньо покращив відкладену перевірку.", "Модель багато разів ховала від себе наступні два тижні й передбачала вагу на них. Підібрані значення не передбачили її помітно краще за типові."],
      en: ["The candidate did not improve held-out validation enough.", "The model repeatedly hid the next two weeks from itself and forecast the weight on them. The tuned values did not forecast it noticeably better than typical settings."],
    },
  };
  const found = labels[reason];
  if (found) { const [text, help] = uk ? found.uk : found.en; return { text, help }; }
  const fallback = uk ? "Причину цього рішення не збережено." : "The reason for this decision was not recorded.";
  return { text: fallback, help: fallback };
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
  const outcome = personalization.calibrationDecision.outcome;
  const outcomeCopy = uk ? {
    "not-attempted": "Типові значення: підлаштування ще не запускалося.", invalid: "Типові значення: частину днів не вдалося порахувати.",
    rejected: "Типові значення: підібрані значення не пройшли перевірку.",
    "accepted-offset": "Підібрано загальну поправку калорій.", "accepted-full": "Підібрано поправку калорій і масштаб руху.",
  } : {
    "not-attempted": "Typical values: tuning has not run yet.", invalid: "Typical values: some days could not be calculated.",
    rejected: "Typical values: the tuned values did not pass validation.",
    "accepted-offset": "An overall calorie correction was fitted.", "accepted-full": "A calorie correction and a movement scale were fitted.",
  };
  const outcomeHelp = uk ? {
    "not-attempted": "Історії поки замало навіть для спроби. Модель користується типовими значеннями для дорослої людини, а прогноз усе одно рахується.",
    invalid: "Деякі дні не вдалося безпечно порахувати, тому перевірити підлаштування не можна. Модель лишається на типових значеннях.",
    rejected: "Модель спробувала підлаштуватися під вас, але перевірка на прихованих днях не показала надійного покращення. Тому активні значення не змінено.",
    "accepted-offset": "Модель знайшла, наскільки ваші реальні витрати відрізняються від типових, і вносить одну постійну поправку в калорії. Реакція на рух лишилася типовою.",
    "accepted-full": "Модель підібрала і постійну поправку калорій, і те, наскільки сильно рух впливає на ваші витрати.",
  } : {
    "not-attempted": "There is not enough history even to try. The model uses typical values for an adult, and the forecast is still calculated.",
    invalid: "Some days could not be calculated safely, so the tuning cannot be validated. The model stays on typical values.",
    rejected: "The model tried to tune itself to you, but validation on the latest days showed no reliable improvement. Active values were not changed.",
    "accepted-offset": "The model found how far your real expenditure is from typical and applies one constant calorie correction. The response to movement stays typical.",
    "accepted-full": "The model fitted both a constant calorie correction and how strongly movement affects your expenditure.",
  };
  return {
    title: copy[status][0],
    detail: copy[status][1],
    outcome: outcomeCopy[outcome],
    outcomeHelp: outcomeHelp[outcome],
    reasons: personalization.calibrationDecision.reasons.map((reason) => calibrationReasonLabel(reason, uk)),
  };
}

function refreshStageLabel(stage: string | null, uk: boolean): string | null {
  if (!stage) return null;
  const labels: Record<string, readonly [string, string]> = {
    queued: ["У черзі", "Queued"],
    claimed: ["Почато", "Started"],
    "invalidate-replay-suffix": ["Підготовка діапазону моделі", "Preparing model range"],
    "active-energy-production-convergence": ["Перерахунок активних калорій", "Recalculating active energy"],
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
  const [energyWindowDays, setEnergyWindowDays] = useState<7 | 14 | 28>(28);
  const [prerequisites, setPrerequisites] = useState<DiagnosticsRequestError["prerequisites"] | null>(null);

  const loadDiagnostics = useCallback(async (signal?: AbortSignal) => {
    const response = await fetchCurrentModelRead("/api/diagnostics", {
      signal, onPending: () => { setDiagnosticsCurrent(false); setRefreshPending(true); },
    });
    if (!response.ok) {
      const failure = new Error(response.status === 404
        ? (uk ? "Немає активної моделі." : "No active model.")
        : (uk ? "Не вдалося завантажити діагностику." : "Could not load diagnostics."));
      if (response.status === 404) {
        failure.name = "NoActiveModelDiagnosticsError";
        const body = await response.json().catch(() => null) as { prerequisites?: DiagnosticsRequestError["prerequisites"] } | null;
        (failure as DiagnosticsRequestError).prerequisites = body?.prerequisites;
      }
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
          setPrerequisites(failure.prerequisites ?? null);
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
            ? "Останній перерахунок не завершився. Чинною лишається попередня збережена модель; наступна спроба буде пізніше."
            : "The last recalculation did not finish. The previous saved model stays in use; the next attempt runs later.");
          setRefreshPending(false);
          setRefreshStage(null);
          return;
        }
        if (status.state === "awaiting-model-data") {
          setDiagnosticsCurrent(false);
          setError(uk
            ? "Для розрахунку моделі поки недостатньо даних. Попередня збережена модель залишається доступною; додайте дані або дочекайтеся наступної запланованої спроби."
            : "There is not enough data to calculate the model yet. The previous saved model remains available; add data or wait for the next scheduled attempt.");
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
      if (status.state === "awaiting-model-data" && isThisManualRefreshPending) {
        setRefreshPending(false);
        setRefreshStage(null);
        setError(uk
          ? "Для розрахунку моделі поки недостатньо даних. Попередня збережена модель залишається доступною; додайте дані або дочекайтеся наступної запланованої спроби."
          : "There is not enough data to calculate the model yet. The previous saved model remains available; add data or wait for the next scheduled attempt.");
        return;
      }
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
          ? "Останній перерахунок не завершився. Чинною лишається попередня збережена модель; наступна спроба буде пізніше."
          : "The last recalculation did not finish. The previous saved model stays in use; the next attempt runs later.");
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
  const needsRecalculation = data
    ? modelNeedsRecalculation({
      daysModeled: data.dataContinuity.modeledDayCount,
      latestModeledDate: data.episode.latestModeledDate,
      currentPredictedWeightKg: data.currentState.predictedWeightKg,
    })
    : false;
  const modelStatus = data ? summarizeModelStatus({
    data, needsRecalculation, uk, formatDate: (value) => formatDiagnosticDate(value, intlLocale),
    noModel: noActiveModel ? (prerequisites ?? { missingProfileFields: [], weighInCount: 1 }) : null,
  }) : null;
  const energy = energyForWindow(data, energyWindowDays);
  const actionLabel = noActiveModel ? noActiveCopy.primaryAction : recalculateCopy.action;
  const actionLoadingLabel = noActiveModel ? noActiveCopy.loadingAction : recalculateCopy.loadingAction;
  const hasCurrentDiagnostics = Boolean(data && diagnosticsCurrent && !refreshPending && !recalculating);

  return <main className={styles.page} aria-busy={refreshPending || recalculating}>
    <div className={styles.topbar}><Link className={styles.brand} href="/dashboard">BodyCast<span>{uk ? "Прозорість моделі" : "Model transparency"}</span></Link><AppNav active="diagnostics" /></div>
    <header className={styles.hero}>
      <div><p className={styles.eyebrow}>{uk ? "Діагностика · не оцінка здоров’я" : "Diagnostics · not a health score"}</p><h1>{uk ? "Що модель знає — і чого не знає." : "What the model knows—and what it does not."}</h1></div>
    </header>
    {!hasCurrentDiagnostics && !error && !refreshPending && !recalculating && <section className={styles.loading} role="status" aria-live="polite">{uk ? "Завантажуємо стан моделі…" : "Loading model status…"}</section>}
    {error && !(noActiveModel && hasCurrentDiagnostics) && <section className={styles.error} role="status"><strong>{refreshPending ? (uk ? "Модель оновлюється" : "Model updating") : noActiveModel ? (uk ? "Модель ще не створена" : "Model not created yet") : (uk ? "Діагностика недоступна" : "Diagnostics unavailable")}</strong><span>{error}</span><div className={styles.actions}>
      {!noActiveModel && <button type="button" disabled={recalculating} onClick={() => { setError(null); setReadAttempt((value) => value + 1); }}>{uk ? "Повторити перевірку" : "Check again"}</button>}
      <button type="button" disabled={recalculating} aria-busy={recalculating} onClick={() => void runRecalculate()}>{recalculating ? actionLoadingLabel : actionLabel}</button><Link href="/dashboard">{uk ? "Перейти до огляду" : "Go to dashboard"}</Link><Link href="/history">{uk ? "Додати дані" : "Add data"}</Link></div></section>}
    {recalculating || (refreshPending && !error) ? (
      <section className={styles.actionProgress} role="status" aria-live="polite" aria-busy="true">
        <span className={styles.actionProgressMarker} aria-hidden="true" />
        <div><strong>{uk ? "Перераховуємо модель" : "Recalculating the model"}</strong><span>{uk ? "Розрахунок триває на сервері й завершиться, навіть якщо закрити цю сторінку." : "The calculation continues on the server if you leave this page."}{refreshStageLabel(refreshStage, uk) ? ` · ${refreshStageLabel(refreshStage, uk)}` : ""}</span></div>
      </section>
    ) : null}
    {hasCurrentDiagnostics && data && data.unsavedWorkouts && data.unsavedWorkouts.count > 0 && <p className={styles.scheduledNote} role="status">{uk
      ? `Після збереженої моделі записано ${data.unsavedWorkouts.count} ${workoutsWord(data.unsavedWorkouts.count, true)}${data.unsavedWorkouts.activeEnergyKcal === null ? "" : `: ${Math.round(data.unsavedWorkouts.activeEnergyKcal)} активних ккал з запису`}. Це попередня цифра; у модель вона потрапить після перерахунку.`
      : `Recorded after the saved model: ${data.unsavedWorkouts.count} ${workoutsWord(data.unsavedWorkouts.count, false)}${data.unsavedWorkouts.activeEnergyKcal === null ? "" : `, ${Math.round(data.unsavedWorkouts.activeEnergyKcal)} active kcal from the record`}. This is a provisional figure; the model includes it after recalculation.`}</p>}
    {hasCurrentDiagnostics && data && data.refreshScheduledFor && <p className={styles.scheduledNote} role="status">{uk
      ? `Перерахунок заплановано на ${formatScheduledSlot(data.refreshScheduledFor, data.episode.timezone, intlLocale)}; нові дані з’являться тоді.`
      : `Recalculation is scheduled for ${formatScheduledSlot(data.refreshScheduledFor, data.episode.timezone, intlLocale)}; new data appears then.`}</p>}
    {hasCurrentDiagnostics && data && data.coverage && <ModelCoveragePanel coverage={data.coverage} timeZone={data.episode.timezone} scheduledFor={data.refreshScheduledFor ?? null} uk={uk} locale={intlLocale} />}
    {hasCurrentDiagnostics && data && <>
      {modelStatus && <section className={styles.statusBanner} data-level={modelStatus.level} aria-labelledby="diagnostics-model-status-heading">
        <div className={styles.statusHead}>
          <span className={styles.statusMark} aria-hidden="true">{modelStatus.level === "ready" ? "✓" : modelStatus.level === "limited" ? "!" : "✕"}</span>
          <div><p className={styles.eyebrow}>{uk ? "Готовність моделі" : "Model readiness"}</p><h2 id="diagnostics-model-status-heading">{modelStatus.title}</h2></div>
          <b className={styles.statusForecast} data-level={modelStatus.level}>{modelStatus.forecast}</b>
        </div>
        {modelStatus.problems.length > 0 && <ul className={styles.statusProblems}>{modelStatus.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>}
        {modelStatus.fixes.length > 0 && <p className={styles.statusFix}>{modelStatus.fixes.join(" ")}</p>}
        {modelStatus.note && <p className={styles.statusNote}>{modelStatus.note}</p>}
        <div className={styles.actions}><Link href="/forecast">{uk ? "Відкрити прогноз" : "Open forecast"}</Link><Link href="/history">{uk ? "Перевірити історію" : "Review history"}</Link></div>
      </section>}
      <section className={styles.recalculateBanner} aria-label={actionLabel}>
        <div><strong>{diagnosticsRecalculateTitle({ noActiveModel, needsRecalculation, daysModeled: data.dataContinuity.modeledDayCount }, locale)}<HelpTip>{uk ? "Кнопка бере записи з таблиці «Історія», заново рахує фізіологічну модель, зберігає результат і за потреби сама оцінює стан після пропуску для Діагностики, Прогнозу та Цілі. Самі записи здоров’я вона не змінює." : "This reads Health History, recalculates the physiology model, saves results, and when needed estimates state after a data gap for Diagnostics, Forecast, and Goal. It does not edit health records."}</HelpTip></strong><span>{noActiveModel ? noActiveCopy.detail : recalculateCopy.hint}</span>{error && noActiveModel && error !== (uk ? "Немає активної моделі." : "No active model.") && <span>{error}</span>}</div>
        <button type="button" className={styles.recalculatePrimary} disabled={recalculating || refreshPending} aria-busy={recalculating} onClick={() => void runRecalculate()}>{recalculating ? actionLoadingLabel : actionLabel}</button>
      </section>
      {actionComplete ? (
        <p className={styles.actionComplete} role="status" aria-live="polite">{recalculateCompletionMessage(actionComplete, locale)}</p>
      ) : null}

      <section className={styles.overview} aria-label={uk ? "Огляд стану моделі" : "Model status overview"}>
        <article data-kind="personalization" data-level={data.personalization.level}>
          <div className={styles.cardTop}><span>{uk ? "Підлаштування під вас" : "Tuning to you"}<HelpTip>{uk ? "Модель порівнює прогнозовану й записану вагу. За достатньої тривалості та різноманітності історії вона може обережно скоригувати енергобаланс і реакцію на активність. Інакше вона працює з типовими значеннями, і прогноз усе одно доступний." : "The model compares predicted and recorded weight. With enough varied history it can carefully adjust energy balance and its response to activity. Otherwise it uses typical values and the forecast is still available."}</HelpTip></span><b data-level={data.personalization.level}>{levelLabel(data.personalization.level, uk)}</b></div>
          <strong>{personalization?.title}</strong><p>{personalization?.detail}</p>
        </article>
      </section>

      <section className={styles.modelWorkspace} aria-label={uk ? "Стан і походження оцінки" : "State and estimate sources"}>
        <article id="model-estimate-details" tabIndex={-1} className={`${styles.panel} ${styles.modelPanel} ${styles.modelEstimateAnchor}`} data-kind="state">
          <p className={styles.eyebrow}>{uk ? "Оцінка моделі" : "Model estimate"}<HelpTip>{uk ? "Це розрахований внутрішній стан на кінець останнього обробленого дня, а не показ вагів. Ранкове зважування може відрізнятися через воду, їжу в травній системі та звичайну похибку вагів." : "This is the calculated internal state at the end of the latest processed day, not a scale reading. A morning weigh-in can differ because of water, food in the digestive system, and ordinary scale noise."}</HelpTip></p>
          <h2>{uk ? "З чого складається вага моделі" : "What the model’s weight is made of"}</h2>
          <dl className={styles.composition}>
            <div data-total="true"><dt>{uk ? "Вага моделі" : "Model weight"}</dt><dd>{number(data.currentState.predictedWeightKg, intlLocale)} {unitLabel("kg", uk)}</dd></div>
            <div><dt>{uk ? "Жир" : "Fat mass"}</dt><dd>{number(data.currentState.fatMassKg, intlLocale)} {unitLabel("kg", uk)}</dd></div>
            <div><dt>{uk ? "Нежирова тканина" : "Lean tissue"}<HelpTip>{uk ? "Без глікогену й позаклітинної рідини. Це частина ваги за моделлю Hall/Forbes, а не лише м’язи й не вся маса без жиру." : "Excluding glycogen and extracellular fluid. This is the Hall/Forbes leanTissueKg compartment, not skeletal muscle and not all fat-free mass."}</HelpTip></dt><dd>{number(data.currentState.leanTissueKg, intlLocale)} {unitLabel("kg", uk)}</dd></div>
            <div><dt>{uk ? "Глікоген і позаклітинна вода" : "Glycogen, water & ECF"}<HelpTip>{uk ? "Залишок, що замикає рівняння ваги: вага моделі − жир − нежирова тканина." : "The residual that closes the weight equation: model weight − fat − lean tissue."}</HelpTip></dt><dd>{number(data.currentState.glycogenAndExtracellularFluidMassKg, intlLocale)} {unitLabel("kg", uk)}</dd></div>
          </dl>
          {(data.energyWindows || data.experimentalEnergySummary) && <div className={styles.energySummary} aria-label={uk ? "Енерговитрати" : "Energy use"}>
            <div className={styles.energyHead}>
              <p className={styles.subheading}>{uk ? "Енерговитрати" : "Energy use"}</p>
              {data.energyWindows && <div className={styles.periodSwitch} role="group" aria-label={uk ? "Період усереднення" : "Averaging period"}>{([7, 14, 28] as const).map((days) => <button key={days} type="button" aria-pressed={energyWindowDays === days} onClick={() => setEnergyWindowDays(days)}>{days} {uk ? "дн." : "days"}</button>)}</div>}
            </div>
            <dl className={styles.energyMetrics}>
              <div><dt>{uk ? `Типова підтримка · середнє за ${energy.days} днів` : `Typical maintenance · ${energy.days}-day average`}<HelpTip>{uk ? "Середня добова витрата енергії за ці дні за оцінкою моделі: спокій, рух і перетравлення їжі. Дні без оцінки не враховуються." : "Average daily energy expenditure over these days according to the model: rest, movement, and digestion. Days without an estimate are skipped."}</HelpTip></dt><dd>{energy.maintenance === null ? "—" : `${new Intl.NumberFormat(intlLocale).format(Math.round(energy.maintenance))} ${uk ? "ккал/день" : "kcal/day"}`}</dd></div>
              <div><dt>{uk ? `Витрати у спокої · середнє за ${energy.days} днів` : `Resting expenditure · ${energy.days}-day average`}<HelpTip>{uk ? "Лише витрати у спокої (RMR); без руху й перетравлення їжі." : "The resting component only (RMR); it excludes movement and digestion."}</HelpTip></dt><dd>{energy.resting === null ? "—" : `${new Intl.NumberFormat(intlLocale).format(Math.round(energy.resting))} ${uk ? "ккал/день" : "kcal/day"}`}</dd></div>
            </dl>
          </div>}
        </article>
        <article className={`${styles.panel} ${styles.coveragePanel}`} data-kind="coverage" data-level={data.dataContinuity.level}>
          <div className={styles.sectionHead}><div><h2>{uk ? "Харчування · останні 28 днів" : "Nutrition · last 28 days"}</h2></div><span className={styles.statusPill} data-level={data.dataContinuity.level}>{levelLabel(data.dataContinuity.level, uk)}</span></div>
          <div className={styles.provenance} aria-label={uk ? "Походження даних про калорії" : "Nutrition data provenance"}>
            <span><i data-kind="observed" /><em>{uk ? "Дні з записаним харчуванням" : "Days with logged nutrition"}<HelpTip>{uk ? "Дні, за які ви самі внесли калорії та БЖВ." : "Days for which you logged calories and macros yourself."}</HelpTip></em><b>{data.episode.id === 0 ? "—" : data.dataContinuity.nutrition.recordedDayCount}</b></span>
            <span><i data-kind="imputed" /><em>{uk ? "Заповнено із сусідніх днів" : "Filled from nearby days"}<HelpTip>{uk ? "Якщо за день калорії не записані (наприклад, один день пропущено), модель підставляє значення сусідніх днів, щоб не обривати розрахунок. Такий день менш надійний." : "When a day has no logged calories (for example one skipped day), the model fills it from neighboring days so the calculation is not cut off. Such a day is less reliable."}</HelpTip></em><b>{data.episode.id === 0 ? "—" : data.dataContinuity.nutrition.imputedDayCount}</b></span>
            <span><i data-kind="missing" /><em>{uk ? "Без даних про калорії" : "Missing calories"}<HelpTip>{uk ? "Дні, для яких калорій немає і безпечно підставити їх не вдалося." : "Days without calories that could not be filled safely."}</HelpTip></em><b>{data.episode.id === 0 ? "—" : data.dataContinuity.nutrition.unresolvedDayCount}</b></span>
          </div>
          <dl className={styles.coverageFacts}>
            <div><dt>{uk ? "Неповні модельні дні" : "Incomplete modeled days"}<HelpTip>{uk ? "Дні, для яких не вистачило даних на повний розрахунок (наприклад, калорій). Модель їх не використовує для підлаштування." : "Days without enough data for a full calculation (for example calories). The model does not use them for tuning."}</HelpTip></dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.incompleteDayCount}</dd></div>
            <div><dt>{uk ? "Днів зі зважуванням" : "Days with a weigh-in"}<HelpTip>{uk ? "Скільки днів цього періоду мають ваше зважування. Саме з ними модель звіряє свої розрахунки." : "How many days in this period have your weigh-in. The model checks its calculations against them."}</HelpTip></dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.weightObservationCount}</dd></div>
            <div><dt>{uk ? "Довгі пропуски" : "Long gaps"}<HelpTip>{uk ? "Кількість довгих проміжків без записів (на кшталт відпустки), коли модель не може знати, що відбувалося з тілом. Після такого проміжку їй потрібні нові зважування, щоб відновити оцінку." : "The number of long stretches without records (like a vacation) when the model cannot know what happened to the body. After one it needs new weigh-ins to recover its estimate."}</HelpTip></dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.unknownIntervalCount}</dd></div>
            <div><dt>{uk ? "Дні, що потребують уточнення" : "Days needing clarification"}<HelpTip>{uk ? "Скільки всього днів потрапило в такі довгі пропуски. Якщо ви можете внести записи за ці дні в Історії, модель зможе їх порахувати." : "How many days in total fall inside those long gaps. If you can add records for them in History, the model will be able to calculate them."}</HelpTip></dt><dd>{data.episode.id === 0 ? "—" : data.dataContinuity.unresolvedDayCount}</dd></div>
          </dl>
          {data.episode.id === 0 && <p className={styles.note}>{uk ? "Після першого розрахунку тут з’явиться розподіл записів." : "The record breakdown will appear here after the first calculation."}</p>}
        </article>
      </section>

      <section className={`${styles.panel} ${styles.personalizationPanel}`} data-kind="personalization" data-level={data.personalization.level} aria-labelledby="diagnostics-personalization-heading">
        <p className={styles.eyebrow}>{uk ? "Підлаштування під вас" : "Tuning to you"}</p>
        <h2 id="diagnostics-personalization-heading">{personalization?.title}</h2>
        <dl className={styles.calibrationDecision}>
          <div><dt>{uk ? "Результат" : "Outcome"}{personalization && <HelpTip>{personalization.outcomeHelp}</HelpTip>}</dt><dd>{personalization?.outcome}</dd></div>
        </dl>
        {personalization?.reasons.length ? <ul className={styles.calibrationReasons}>{personalization.reasons.map((reason) => <li key={reason.text}>{reason.text}<HelpTip>{reason.help}</HelpTip></li>)}</ul> : null}
        <div className={styles.gates}>{data.personalization.gates.map((gate) => { const help = gateHelp(gate, uk); return <div key={gate.id} data-met={gate.met}><span>{gateLabel(gate, uk)}{help && <HelpTip>{help}</HelpTip>}</span><strong>{gateValue(gate.current, gate.unit, uk)}</strong><small>{gate.met ? (uk ? "виконано" : "met") : (uk ? "ще не виконано" : "not met yet")} · {uk ? "потрібно від" : "need at least"} {gateValue(gate.required, gate.unit, uk)}</small></div>; })}</div>
      </section>

      <section className={styles.readinessGrid} aria-label={uk ? "Пропуски в даних" : "Gaps in the data"}>
        <article className={`${styles.panel} ${styles.recoveryPanel}`} data-level={data.recovery.level}>
          <p className={styles.eyebrow}>{uk ? "Безперервність розрахунку" : "Calculation continuity"}</p>
          <h2>{uk ? "Як пропуски вплинули на оцінку" : "How gaps affected the estimate"}<HelpTip>{uk ? "Критичний пропуск — це ділянка, де бракує даних, потрібних для послідовного розрахунку стану тіла. Тут показані точні дати та наслідок для поточної оцінки." : "A critical gap is a period missing data required for a sequential body-state calculation. This card shows the exact dates and the effect on the current estimate."}</HelpTip></h2>
          <p className={styles.largeStatus}>{recoveryStatusLabel(data.recovery.status, uk)}</p>
          {data.recovery.gaps.length > 0 ? <ul className={styles.gapList}>{data.recovery.gaps.map((gap) => <li key={`${gap.startDate}-${gap.endDate}`}><strong>{formatDiagnosticDate(gap.startDate, intlLocale)}{gap.endDate && gap.endDate !== gap.startDate ? ` — ${formatDiagnosticDate(gap.endDate, intlLocale)}` : ""}</strong><span>{gap.durationDays} {uk ? "дн." : "days"}</span></li>)}</ul> : <p>{data.episode.id === 0 ? (uk ? "Модель ще не має порахованої історії." : "The model has not calculated any history yet.") : (uk ? "У порахованій історії немає ділянок, які розривають розрахунок." : "There are no periods in the calculated history that break the calculation.")}</p>}
          <p>{data.currentState.source ? <>{uk ? "Тип поточної оцінки" : "Current estimate type"}: <ModelStateSource value={data.currentState.source} uk={uk} />.</> : (uk ? "Надійної поточної оцінки поки немає, тому прогноз заблоковано." : "There is no reliable current estimate yet, so forecasting is blocked.")}</p>
        </article>
        <IntakeDaysPanel uk={uk} intlLocale={intlLocale} />
      </section>

    </>}
  </main>;
}
