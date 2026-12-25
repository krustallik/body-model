import type { DiagnosticsDto } from "@/modules/model-diagnostics/model-diagnostics.types";
import { describeMissingForFirstModel } from "@/modules/model-episodes/model-prerequisites-copy";

export type ModelStatusLevel = "ready" | "limited" | "blocked";

export type ModelStatusSummary = {
  level: ModelStatusLevel;
  title: string;
  forecast: string;
  /** What is missing or wrong, one plain sentence each. */
  problems: string[];
  /** What the person can do about it. */
  fixes: string[];
  /** Not a fault: context that explains what the forecast is based on. */
  note: string | null;
};

const FIELD_LABELS: Record<string, readonly [string, string]> = {
  caloriesKcal: ["калорій", "calories"],
  proteinG: ["білків", "protein"],
  fatG: ["жирів", "fat"],
  carbsG: ["вуглеводів", "carbs"],
  outsideWorkWalkingDistanceKm: ["відстані ходьби", "walking distance"],
  averageWalkingSpeedKmh: ["швидкості ходьби", "walking speed"],
  strengthTrainingMinutes: ["хвилин силових тренувань", "strength training minutes"],
  sodiumChangeMgPerDay: ["натрію", "sodium"],
};

function fieldLabel(field: string, uk: boolean): string {
  const known = FIELD_LABELS[field];
  if (known) return known[uk ? 0 : 1];
  if (field.startsWith("occupationalActivity")) return uk ? "робочої активності" : "work activity";
  return uk ? "даних" : "data";
}

function gapFieldList(fields: readonly string[], uk: boolean): string {
  const labels = [...new Set(fields.map((field) => fieldLabel(field, uk)))];
  return labels.join(", ");
}

/**
 * One plain verdict for the Diagnostics page: is the model ready, and if not,
 * what is missing and why the forecast is unavailable. Pure so it can be tested.
 */
export function summarizeModelStatus(input: {
  data: DiagnosticsDto;
  needsRecalculation: boolean;
  uk: boolean;
  formatDate: (value: string) => string;
  /** Set when there is no model yet: what a first, formula-based model still needs. */
  noModel?: { missingProfileFields: readonly string[]; weighInCount: number } | null;
}): ModelStatusSummary {
  const { data, needsRecalculation, uk, formatDate } = input;
  const problems: string[] = [];
  const fixes: string[] = [];
  let note: string | null = null;

  if (input.noModel !== undefined && input.noModel !== null) {
    const needs = describeMissingForFirstModel(input.noModel, uk);
    return {
      level: "blocked",
      title: uk ? "Модель ще не створена" : "The model has not been created yet",
      forecast: uk ? "Прогноз недоступний" : "Forecast unavailable",
      ...needs,
    };
  }
  const allowed = data.forecastReadiness.allowed;

  // A closed gap no longer affects the estimate, so it is not a problem to list.
  const gapSentences = data.recovery.gaps.filter((gap) => gap.open).map((gap) => {
    const range = gap.endDate && gap.endDate !== gap.startDate
      ? `${formatDate(gap.startDate)} — ${formatDate(gap.endDate)}`
      : formatDate(gap.startDate);
    const what = gapFieldList(gap.missingFields, uk);
    return uk
      ? `Пропуск ${range} (${gap.durationDays} дн.): бракує ${what}.`
      : `Gap ${range} (${gap.durationDays} d): missing ${what}.`;
  });

  if (data.forecastReadiness.reasons.includes("forecast-version-pending")) {
    return {
      level: "limited",
      title: uk ? "Модель готова з обмеженнями" : "The model is ready with limits",
      forecast: uk ? "Прогноз недоступний" : "Forecast unavailable",
      problems: [uk
        ? "Прогноз з’явиться після наступного перерахунку: він переходить на нову версію моделі."
        : "The forecast appears after the next recalculation: it moves to the new version of the model."],
      fixes: [uk
        ? "Нічого робити не треба. Щоб не чекати, натисніть «Оновити пораховану історію»."
        : "Nothing to do. To avoid waiting, press “Refresh calculated history”."],
      note: null,
    };
  }

  if (!allowed) {
    for (const reason of data.forecastReadiness.reasons) {
      if (reason === "current-state-unavailable") {
        problems.push(data.dataContinuity.modeledDayCount === 0
          ? (uk ? "Модель ще не порахувала жодного дня." : "The model has not calculated any day yet.")
          : needsRecalculation
            ? (uk ? "Поточну оцінку не оновлено після останніх записів." : "The current estimate has not been updated after the latest entries.")
            : (uk ? "Немає поточної оцінки ваги моделі." : "There is no current model weight estimate."));
      } else if (reason === "recovery-awaiting-observations") {
        problems.push(uk
          ? "Після пропуску в даних ще замало нових зважувань, щоб надійно відновити стан."
          : "After a data gap there are not yet enough new weigh-ins to recover the state reliably.");
      } else if (reason === "recovery-degenerate") {
        problems.push(uk
          ? "Стан після пропуску не вдалося відновити надійно."
          : "The state after the gap could not be recovered reliably.");
      } else if (reason === "recovery-stale") {
        problems.push(uk
          ? "Оцінка після пропуску застаріла: з’явилися нові записи."
          : "The estimate after the gap is out of date: new entries have appeared.");
      } else if (reason.startsWith("recovery-")) {
        problems.push(uk ? "Спочатку потрібно закрити пропуск у даних." : "A data gap must be closed first.");
      }
    }
    if (problems.length === 0) problems.push(uk ? "Для прогнозу бракує актуальної оцінки." : "A current estimate is missing for the forecast.");
    problems.push(...gapSentences);
    fixes.push(uk
      ? "Додайте відсутні записи в «Історії» й натисніть «Оновити пораховану історію»."
      : "Add the missing entries in History and press “Refresh calculated history”.");
    return {
      level: "blocked",
      title: uk ? "Модель не готова" : "The model is not ready",
      forecast: uk ? "Прогноз недоступний" : "Forecast unavailable",
      problems, fixes, note: null,
    };
  }

  const degraded = data.forecastReadiness.reasons.includes("degraded-recovery");
  if (degraded) {
    problems.push(uk
      ? "Стан після пропуску в даних відновлено лише наближено."
      : "The state after a data gap was recovered only roughly.");
    problems.push(...gapSentences);
  }
  if (needsRecalculation) {
    problems.push(uk
      ? "Є записи новіші за останній розрахунок. Оновіть пораховану історію."
      : "There are entries newer than the last calculation. Refresh the calculated history.");
    fixes.push(uk ? "Натисніть «Оновити пораховану історію»." : "Press “Refresh calculated history”.");
  }
  if (!data.personalization.accepted) {
    note = uk
      ? "Прогноз рахується за типовими значеннями: підлаштування під вас ще не прийняте. Це не помилка, лише менш індивідуально."
      : "The forecast uses typical values: tuning to you has not been accepted yet. This is not an error, just less personal.";
  }
  return {
    level: problems.length > 0 ? "limited" : "ready",
    title: problems.length > 0
      ? (uk ? "Модель готова з обмеженнями" : "The model is ready with limits")
      : (uk ? "Модель готова" : "The model is ready"),
    forecast: uk ? "Прогноз доступний" : "Forecast available",
    problems, fixes, note,
  };
}
