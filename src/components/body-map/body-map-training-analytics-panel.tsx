"use client";

import { useMemo, useState } from "react";
import { useI18n } from "@/i18n/i18n-provider";
import type { AnatomyIdV2 } from "@/modules/training/body-map-catalog-v2";
import type {
  BodyMapAnalyticsExerciseV1,
  BodyMapAnalyticsSetV1,
  BodyMapAnalyticsMonthsV1,
  BodyMapTrainingAnalyticsResponseV1,
} from "@/modules/training/body-map-training-analytics-v1";
import type { BodyMapMuscleProgressStatusV1, BodyMapExerciseProgressV1 } from "@/modules/training/body-map-training-performance-v1";
import { assessBodyMapMusclePerformanceV1 } from "@/modules/training/body-map-training-performance-v1";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { bodyMapAnatomyLabel } from "./body-map-localization";
import styles from "./body-map-training-analytics-panel.module.css";

type GroupReport = BodyMapTrainingAnalyticsResponseV1["groups"][number];
type ViewLevel = "OVERVIEW" | "GROUP_DETAIL" | "SUBREGION_DETAIL";
type CoverageSourceFilter = "sessions" | "recorded";

const COVERAGE_FILTERS: Array<{ key: CoverageSourceFilter; labelUk: string; labelEn: string }> = [
  { key: "sessions", labelUk: "Завершені сесії", labelEn: "Completed sessions" },
  { key: "recorded", labelUk: "Записані підходи", labelEn: "Recorded sets" },
];

function coverageValue(analytics: BodyMapTrainingAnalyticsResponseV1, filter: CoverageSourceFilter): number {
  if (filter === "sessions") return analytics.coverage.completedSessionCount;
  if (filter === "recorded") return analytics.coverage.recordedSetCount;
  return analytics.coverage.recordedSetCount;
}

function statusLabel(status: BodyMapMuscleProgressStatusV1, uk: boolean): string {
  if (uk) {
    if (status === "progress") return "Показники прогресують";
    if (status === "regression") return "Показники знижуються";
    if (status === "stable") return "Без виразних змін";
    if (status === "mixed") return "Вправи змінюються по-різному";
    if (status === "ambiguous") return "Результат неоднозначний";
    return "Недостатньо даних";
  }
  if (status === "progress") return "Recorded performance is improving";
  if (status === "regression") return "Recorded performance is declining";
  if (status === "stable") return "No clear change";
  if (status === "mixed") return "Exercises are moving in different directions";
  if (status === "ambiguous") return "The result is unclear";
  return "Not enough data";
}

function statusGlyph(status: BodyMapMuscleProgressStatusV1): string {
  if (status === "progress") return "↗";
  if (status === "regression") return "↘";
  if (status === "stable") return "=";
  if (status === "mixed") return "↕";
  if (status === "ambiguous") return "?";
  return "·";
}

function formatValue(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
}

function signedValue(value: number, locale: string): string {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${formatValue(Math.abs(value), locale)}`;
}

function paceContextSummary(
  context: NonNullable<BodyMapAnalyticsExerciseV1["performanceTrend"]["paceComparisons"]>[number]["previous"],
  locale: string,
  uk: boolean,
): string {
  if (context.status === "unavailable") {
    return context.reason === "not-live-session"
      ? uk ? "Недоступно: сесія не має live-таймштампів завершення підходів." : "Unavailable: this is not a live session with set-completion timestamps."
      : uk ? "Недоступно: замало придатних часових інтервалів між завершеннями підходів." : "Unavailable: too few valid intervals between set completions.";
  }
  const first = context.firstHalf;
  const second = context.secondHalf;
  const change = context.withinSessionChangeSeconds;
  return uk
    ? `Перша половина: ${formatValue(first.meanIntervalSeconds, locale)} с (n=${first.intervalCount}); друга: ${formatValue(second.meanIntervalSeconds, locale)} с (n=${second.intervalCount}); зміна всередині сесії, друга мінус перша: ${signedValue(change, locale)} с.`
    : `First half: ${formatValue(first.meanIntervalSeconds, locale)} s (n=${first.intervalCount}); second: ${formatValue(second.meanIntervalSeconds, locale)} s (n=${second.intervalCount}); within-session change, second minus first: ${signedValue(change, locale)} s.`;
}

function resultLine(exercise: BodyMapExerciseProgressV1, slice: BodyMapExerciseProgressV1["early"], locale: string, uk: boolean): string {
  if (!slice) return uk ? "Ще немає зіставних результатів" : "Not enough comparable results yet";
  const reps = formatValue(slice.reps, locale);
  if (exercise.resistanceType !== "EXTERNAL_WEIGHT" || slice.loadKg === null) {
    return `${uk ? "Повторення" : "Reps"} ${reps}`;
  }
  const load = formatValue(slice.loadKg, locale);
  return uk ? `Вага ${load} кг · повт. ${reps}` : `Load ${load} kg · reps ${reps}`;
}

function localizedExerciseName(exercise: BodyMapExerciseProgressV1, uk: boolean): string {
  if (uk && exercise.stableKey) {
    return CANONICAL_EXERCISE_IDENTITIES.find((item) => item.stableKey === exercise.stableKey)?.displayName ?? exercise.name;
  }
  return exercise.name;
}

function explanation(
  assessment: ReturnType<typeof assessBodyMapMusclePerformanceV1>,
  uk: boolean,
): string {
  const progressed = assessment.exercises.filter(({ status }) => status === "progress");
  const regressed = assessment.exercises.filter(({ status }) => status === "regression");
  const stable = assessment.exercises.filter(({ status }) => status === "stable");
  const evaluatedCount = progressed.length + regressed.length + stable.length + assessment.mixedExerciseCount + assessment.ambiguousExerciseCount;
  if (assessment.status === "progress") return uk
    ? `У ${progressed.length} з ${evaluatedCount} вправ типові результати на початку й наприкінці періоду змінилися вгору; разова сесія не визначає висновок.`
    : `${progressed.length} of ${evaluatedCount} exercises show higher typical results from the start to the end of the window; one session does not decide the result.`;
  if (assessment.status === "regression") return uk
    ? `У ${regressed.length} з ${evaluatedCount} вправ типові результати знизилися; висновок спирається на повторювані сесії, а не один невдалий день.`
    : `${regressed.length} of ${evaluatedCount} exercises show lower typical results; the result uses repeated sessions, not one poor day.`;
  if (assessment.status === "stable") return uk
    ? "У зіставних вправах типові результати залишилися близькими; окремі відхилення не змінили загальної картини."
    : "Typical results stayed close across comparable exercises; isolated changes did not shift the overall picture.";
  if (assessment.status === "mixed") {
    const upName = progressed[0] ? localizedExerciseName(progressed[0], uk) : null;
    const downName = regressed[0] ? localizedExerciseName(regressed[0], uk) : null;
    if (upName && downName) return uk
      ? `${upName} покращилася, але ${downName} знизилася — тому спільний напрямок не підтверджений.`
      : `${upName} improved while ${downName} declined, so there is no single shared direction.`;
    return uk
      ? "У частині вправ зміни різноспрямовані; зводити їх до одного позитивного чи негативного тренду було б оманливо."
      : "Some exercises moved in different directions; reducing them to one positive or negative trend would be misleading.";
  }
  if (assessment.status === "ambiguous") return uk
    ? "Записані вага, повторення, зусилля або порядок виконання відрізнялися настільки, що надійно зіставити типові результати не вдалося."
    : "Load, reps, effort, or exercise order changed enough that typical results could not be compared reliably.";
  if (assessment.exercises.length === 0) return uk
    ? "У вибраному періоді немає даних для порівняння виконання цього м’яза."
    : "No performance comparison is available for this muscle in the selected period.";
  if (assessment.exercises.every(({ stableKey }) => stableKey === null)) return uk
    ? "Не вдалося підтвердити, що це ті самі вправи між сесіями, тому напрямок не визначався."
    : "The log does not reliably identify the same exercises across sessions, so no direction was assigned.";
  return uk
    ? "Потрібно щонайменше чотири зіставні тренування, розподілені протягом періоду."
    : "At least four comparable workouts spread across the period are needed.";
}

function statusCaveats(
  assessment: ReturnType<typeof assessBodyMapMusclePerformanceV1>,
  uk: boolean,
): string[] {
  const exercises = assessment.exercises;
  const comparabilityChanged = exercises.some(({ hasOrderShift, hasDuplicateOccurrences, hasProgramChange, hasSetCountChange, hasLongGap }) =>
    hasOrderShift || hasDuplicateOccurrences || hasProgramChange || hasSetCountChange || hasLongGap);
  const recordsIncomplete = exercises.some(({ hasUnreportedRir, hasEffortMismatch, hasUncertainSessionLoad, lighterSessionCount, hasConflictingLoadAndReps }) =>
      hasUnreportedRir || hasEffortMismatch || hasUncertainSessionLoad || lighterSessionCount > 0 || hasConflictingLoadAndReps);
  return [
    comparabilityChanged ? (uk
      ? "Порядок, програма або кількість підходів місцями змінювалися; зіставляли лише подібні записи."
      : "Exercise order, program, or set count changed; only comparable records were used.") : null,
    recordsIncomplete && !assessment.mappingIncomplete ? (uk
      ? "Частині записів бракує зіставного контексту зусилля або навантаження."
      : "Some records lack comparable effort or load context.") : null,
  ].filter((note): note is string => note !== null).slice(0, 2);
}

function energyContextText(
  analytics: BodyMapTrainingAnalyticsResponseV1,
  uk: boolean,
  locale: string,
): string | null {
  const context = analytics.energyBalanceContext;
  if (context?.status !== "available" || !context.early || !context.late) return null;
  const changedSign = context.early.medianKcalPerDay < 0 && context.late.medianKcalPerDay >= 0
    || context.early.medianKcalPerDay >= 0 && context.late.medianKcalPerDay < 0;
  if (!changedSign) return null;
  const early = formatValue(context.early.medianKcalPerDay, locale);
  const late = formatValue(context.late.medianKcalPerDay, locale);
  return uk
    ? `Оцінений енергетичний баланс змінився з ${early} на ${late} ккал/день. Це контекст журналу, а не доведена причина зміни силових результатів.`
    : `Estimated energy balance changed from ${early} to ${late} kcal/day. This is diary context, not a proven cause of performance change.`;
}

function Sparkline({ values, label, kind }: { values: number[]; label: string; kind: "load" | "reps" }) {
  if (values.length < 3) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = Math.max(1e-9, max - min);
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * 116 + 2;
    const y = 25 - ((value - min) / spread) * 20;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return <div className={styles.sparklineRow}>
    <span>{label}</span>
    <svg className={styles.sparkline} data-kind={kind} role="img" aria-label={label} viewBox="0 0 120 30" preserveAspectRatio="none">
      <polyline points={points} />
    </svg>
  </div>;
}

function ExerciseDisclosure({
  exercise,
  locale,
  uk,
  analyticsExercise,
  analytics,
  anatomyId,
}: {
  exercise: BodyMapExerciseProgressV1;
  locale: string;
  uk: boolean;
  analyticsExercise: BodyMapAnalyticsExerciseV1 | null;
  analytics: BodyMapTrainingAnalyticsResponseV1;
  anatomyId: AnatomyIdV2 | null;
}) {
  const name = localizedExerciseName(exercise, uk);
  const trendPoints = exercise.points.filter((point) => !point.lighter && !point.uncertainSessionLoad);
  const repValues = trendPoints.map(({ reps }) => reps);
  const loadValues = exercise.resistanceType === "EXTERNAL_WEIGHT"
    ? trendPoints.flatMap(({ loadKg }) => loadKg === null ? [] : [loadKg])
    : [];
  const note = exercise.status === "insufficient-data"
    ? uk ? "Для цієї вправи ще немає достатньої кількості повторюваних записів." : "There are not enough repeated records for this exercise yet."
    : exercise.status === "ambiguous"
      ? uk ? "Зміни навантаження, повторень, зусилля або порядку не дали надійного зіставлення." : "Changes in load, reps, effort, or order prevented a reliable comparison."
      : exercise.resistanceType === "BODYWEIGHT"
        ? uk ? "Порівняння використовує повторення; зовнішня вага у записах не вказана." : "This comparison uses reps; external load is not recorded."
        : exercise.resistanceType === "RESISTANCE_BAND"
          ? uk ? "Порівнюються повторення за тієї самої позначки резинки; її номінал не є прямим виміром сили." : "Reps are compared at the same band setting; its nominal rating is not a direct strength measurement."
          : uk ? "Це підсумок записаних підходів цієї вправи." : "This summarizes the recorded set results for this exercise.";
  const sourceSets = (analyticsExercise?.sets ?? []).filter((set) => anatomyId === null
    ? set.directAnatomyIds.length > 0 || set.indirectAnatomyIds.length > 0
    : set.directAnatomyIds.includes(anatomyId) || set.indirectAnatomyIds.includes(anatomyId));
  const setsBySession = new Map<number, BodyMapAnalyticsSetV1[]>();
  for (const set of sourceSets) setsBySession.set(set.sessionId, [...(setsBySession.get(set.sessionId) ?? []), set]);
  const contexts = new Map(analytics.sessionContexts.map((context) => [context.sessionId, context]));
  const sessionDateById = new Map(analytics.sessions.map((session) => [session.id, session.sessionDate]));
  const paceComparisons = analyticsExercise?.performanceTrend.paceComparisons ?? [];
  const sessionRows = [...setsBySession.entries()].sort((left, right) => {
    const dateOrder = left[1][0]!.sessionDate.localeCompare(right[1][0]!.sessionDate);
    return dateOrder || left[0] - right[0];
  });
  const phaseRows = [...exercise.points.reduce((phases, point) => {
    const phase = phases.get(point.phaseNumber) ?? { dates: [], labels: new Set<string>() };
    phase.dates.push(point.date);
    if (point.trainingBlockLabel) phase.labels.add(point.trainingBlockLabel);
    phases.set(point.phaseNumber, phase);
    return phases;
  }, new Map<number, { dates: string[]; labels: Set<string> }>()).entries()]
    .map(([phaseNumber, phase]) => ({
      phaseNumber,
      fromDate: [...phase.dates].sort()[0]!,
      toDate: [...phase.dates].sort().at(-1)!,
      sessionCount: phase.dates.length,
      label: [...phase.labels][0] ?? (uk ? `Фаза ${phaseNumber}` : `Phase ${phaseNumber}`),
    }));
  return <details className={styles.exercise} data-testid="body-map-exercise-progress">
    <summary>
      <span className={styles.exerciseHeading}>
        <strong>{name}</strong>
        <span>{resultLine(exercise, exercise.early, locale, uk)} <i aria-hidden="true">→</i> {resultLine(exercise, exercise.late, locale, uk)}</span>
      </span>
      <span className={styles.exerciseStatus} data-status={exercise.status}>{statusLabel(exercise.status, uk)}</span>
    </summary>
    <div className={styles.exerciseBody}>
      <p>{note}</p>
      {exercise.role === "assisting" && <small>{uk ? "Вправа навантажує цей м’яз як допоміжний." : "This exercise involves the muscle as an assisting mover."}</small>}
      {exercise.hasOrderShift && <small>{uk ? "Позиція вправи змінилася; її результати порівнюються обережно." : "Exercise position changed; its results are compared cautiously."}</small>}
      {exercise.hasSetCountChange && <small>{uk ? "Кількість записаних підходів змінювалася; порівнювали спільні позиції." : "The number of logged sets varied; only shared set positions were compared."}</small>}
      {exercise.hasRestMismatch && <small>{uk ? "Записаний відпочинок відрізнявся або був відсутній; це контекст, а не вимога для зіставлення." : "Recorded rest differed or was missing; it is context, not a comparison requirement."}</small>}
      {exercise.hasDuplicateOccurrences && <small>{uk ? "Повторні появи цієї вправи в одному тренуванні виключено, щоб не змішувати різні позиції." : "Repeated appearances in one workout were excluded so different exercise positions are not combined."}</small>}
      {exercise.hasProgramChange && <small>{uk ? "У періоді змінювалися програма або цілі цієї вправи." : "The program or targets for this exercise changed during the period."}</small>}
      {exercise.hasLongGap && <small>{uk ? "Між записами є тривала перерва." : "There is a long gap between records."}</small>}
      {exercise.hasUnreportedRir && <small>{uk ? "Частина підходів не має запису запасу повторень." : "Some sets do not include a reps-in-reserve entry."}</small>}
      <div className={styles.charts}>
        {exercise.resistanceType === "EXTERNAL_WEIGHT" && <Sparkline values={loadValues} kind="load" label={uk ? "Зміна робочої ваги" : "Logged load trend"} />}
        <Sparkline values={repValues} kind="reps" label={uk ? "Зміна повторень" : "Logged reps trend"} />
      </div>
      {phaseRows.length > 0 && <div className={styles.evidenceSection} aria-label={uk ? "Прямі записи за фазами тренування" : "Direct performance records by phase"}>
        <h4>{uk ? "Прямі записи за фазами тренувань" : "Direct performance records by phase"}</h4>
        <div className={styles.evidenceList}>
          {phaseRows.map((phase) => <article className={styles.evidenceCard} key={phase.phaseNumber}>
            <strong>{phase.label}</strong>
            <span>{phase.fromDate} – {phase.toDate}</span>
            <small>{uk
              ? `${phase.sessionCount} записаних сесій; дата та тренувальний блок збережені з історії.`
              : `${phase.sessionCount} recorded sessions; dates and training block are shown from history.`}</small>
          </article>)}
        </div>
      </div>}
      {paceComparisons.length > 0 && <section className={styles.evidenceSection} aria-label={uk ? "Контекст темпу між завершеннями підходів" : "Set-completion pace context"}>
        <h4>{uk ? "Контекст інтервалів між завершеннями підходів" : "Set-completion interval context"}</h4>
        <small>{uk
          ? "Сусідні інтервали можуть включати виконання, відпочинок і затримку внесення. Це контекст темпу, а не тривалість підходу чи прямий результат сили."
          : "Adjacent intervals may include execution, rest, and logging delay. This is pace context, not set duration or a direct strength outcome."}</small>
        <div className={styles.evidenceList}>
          {paceComparisons.map((comparison) => {
            const firstHalfChange = comparison.firstHalfMeanChangeSeconds;
            const secondHalfChange = comparison.secondHalfMeanChangeSeconds;
            return <article className={styles.evidenceCard} key={`${comparison.previousSessionId}:${comparison.currentSessionId}`}>
              <strong>{sessionDateById.get(comparison.previousSessionId) ?? comparison.previousSessionId} → {sessionDateById.get(comparison.currentSessionId) ?? comparison.currentSessionId}</strong>
              <span>{uk ? "Попередня сесія" : "Previous session"}: {paceContextSummary(comparison.previous, locale, uk)}</span>
              <span>{uk ? "Поточна сесія" : "Current session"}: {paceContextSummary(comparison.current, locale, uk)}</span>
              <small>{firstHalfChange === null || secondHalfChange === null
                ? uk ? "Зіставлення половин недоступне без обох сесій з достатніми часовими мітками." : "Half-to-half comparison is unavailable unless both sessions have sufficient timestamps."
                : uk ? `Зміна середнього: перша половина ${signedValue(firstHalfChange, locale)} с; друга половина ${signedValue(secondHalfChange, locale)} с.`
                  : `Mean change: first half ${signedValue(firstHalfChange, locale)} s; second half ${signedValue(secondHalfChange, locale)} s.`}</small>
            </article>;
          })}
        </div>
      </section>}
      {sessionRows.length > 0 && <section className={styles.evidenceSection} aria-label={uk ? "Контекст тренування та джерельні записи" : "Training context and source records"}>
        <h4>{uk ? "Контекст тренування та джерельні записи" : "Training context and source records"}</h4>
        <div className={styles.evidenceList}>
          {sessionRows.map(([sessionId, sessionSets]) => {
            const first = sessionSets[0]!;
            const context = contexts.get(sessionId);
            const intent = first.sessionIntent === "easy-deload" ? (uk ? "Легкий / розвантажувальний день" : "Easy / deload day")
              : first.sessionIntent === "strength" ? (uk ? "Силовий акцент" : "Strength focus")
                : first.sessionIntent === "test" ? (uk ? "Тестування" : "Test session")
                  : first.sessionIntent === "return-from-break" ? (uk ? "Повернення після перерви" : "Return after a break")
                    : first.sessionIntent === "regular" ? (uk ? "Звичайне тренування" : "Regular session") : null;
            return <article className={styles.evidenceCard} key={sessionId}>
              <header className={styles.evidenceHeader}>
                <strong>{first.sessionDate}</strong>
                <a href={`/training/sessions/${sessionId}?exercise=${first.exerciseIndex}`}>{uk ? "Переглянути сесію" : "Review session"}</a>
              </header>
              <p>{[
                intent,
                first.trainingBlockLabel,
                first.trainingWeekNumber === null ? null : `${uk ? "Тиждень" : "Week"} ${first.trainingWeekNumber}`,
                `${uk ? "Фаза" : "Phase"} ${first.sessionPhaseNumber}`,
                first.sessionLoadStatus === "lighter" ? (uk ? "Полегшене за журналом" : "Lighter pattern in diary")
                  : first.sessionLoadStatus === "not-lighter" ? (uk ? "Звичайний шаблон" : "Usual pattern")
                    : (uk ? "Контекст обсягу невизначений" : "Session load context is uncertain"),
              ].filter(Boolean).join(" · ")}</p>
              {first.precedingExercises.length > 0 && <p>{uk ? "Перед цією вправою" : "Earlier in this session"}: {first.precedingExercises.map((previous) => `${previous.name} (${previous.loggedSets})`).join(" · ")}</p>}
              <ul className={styles.setEvidenceList}>
                {[...sessionSets].sort((left, right) => left.setNumber - right.setNumber || left.id - right.id).map((set) => {
                  const load = set.resistanceType === "RESISTANCE_BAND"
                    ? set.bandNominalResistanceKg === null ? null : `${set.bandNominalResistanceKg} ${uk ? "кг номіналу резинки" : "kg band nominal"}`
                    : set.assistanceLoadKgSigned !== null ? `${set.assistanceLoadKgSigned} ${uk ? "кг допомоги" : "kg assistance estimate"}`
                      : set.weightKg === null ? null : `${set.weightKg} kg`;
                  const details = [
                    `${set.reps} ${uk ? "повт." : "reps"}`,
                    load,
                    set.rir === null ? null : `RIR ${set.rir}`,
                  ].filter(Boolean).join(" · ");
                  const role = anatomyId === null
                    ? (set.directAnatomyIds.length > 0 ? "primary" : "assisting")
                    : set.directAnatomyIds.includes(anatomyId) ? "primary" : "assisting";
                  return <li key={set.id} data-muscle-role={role}>{uk ? `Підхід ${set.setNumber}` : `Set ${set.setNumber}`}: {details} · {role === "primary" ? (uk ? "Основна роль" : "Primary role") : (uk ? "Допоміжна роль" : "Assisting role")}</li>;
                })}
              </ul>
              <div className={styles.contextGrid}>
                <div><b>{uk ? "Сон за цю календарну дату" : "Sleep on this calendar date"}</b>
                  {context?.sleep
                    ? <small>{context.sleep.sleepDate} · {(context.sleep.totalSleepMinutes / 60).toLocaleString(locale, { maximumFractionDigits: 1 })} {uk ? "год" : "h"} · {context.sleep.segmentCount} {uk ? "сегм." : "segments"}{context.sleep.source.length ? ` · ${context.sleep.source.join(", ")}` : ""}</small>
                    : <small>{uk ? "Запису сну немає; це не означає нуль сну." : "No sleep record found; this does not mean zero sleep."}</small>}
                </div>
                <div><b>{uk ? "Харчовий запис за день тренування" : "Nutrition record for training day"}</b>
                  {context?.nutrition.status === "recorded"
                    ? <small>{context.nutrition.caloriesKcal === null ? (uk ? "Ккал не записані" : "Calories not recorded") : `${context.nutrition.caloriesKcal} kcal`} · {context.nutrition.proteinG === null ? (uk ? "білок не записаний" : "protein not recorded") : `${context.nutrition.proteinG} g ${uk ? "білка" : "protein"}`} · {uk ? "щоденний запис здоров’я" : "daily health record"}</small>
                    : <small>{uk ? "Запису ккал або білка за цю дату немає; це не означає нульове споживання." : "No calorie or protein record was found for this date; this does not mean zero intake."}</small>}
                  <small>{uk ? "Повнота харчового журналу, особиста ціль і середні за 7/28 днів тут недоступні." : "Food-log completeness, personal targets, and 7/28-day averages are unavailable here."}</small>
                </div>
              </div>
            </article>;
          })}
        </div>
      </section>}
    </div>
  </details>;
}

function OtherMuscleSetList({ groupReport, anatomyId, exercises, uk }: { groupReport: GroupReport | null; anatomyId: AnatomyIdV2 | null; exercises: readonly BodyMapExerciseProgressV1[]; uk: boolean }) {
  if (!groupReport) return null;
  const seenSetIds = new Set<number>();
  const rows = groupReport.exercises.flatMap((exercise) => {
    const alreadyShown = exercises.some((progress) => progress.resistanceType === exercise.resistanceType
      && (progress.stableKey === null ? exercise.exerciseName === progress.name : exercise.stableKey === progress.stableKey));
    if (alreadyShown) return [];
    return exercise.sets.flatMap((set) => {
      const primary = anatomyId === null ? set.directAnatomyIds.length > 0 : set.directAnatomyIds.includes(anatomyId);
      const assisting = anatomyId === null ? set.indirectAnatomyIds.length > 0 : set.indirectAnatomyIds.includes(anatomyId);
      return primary || assisting ? [{ exercise, set, role: (primary ? "primary" : "assisting") as "primary" | "assisting" }] : [];
    });
  }).filter(({ set }) => {
    if (seenSetIds.has(set.id)) return false;
    seenSetIds.add(set.id);
    return true;
  });
  if (rows.length === 0) return null;
  return <section className={styles.evidenceSection} data-testid="body-map-assisting-sets">
    <h4>{uk ? "Інші підходи для цього м’яза" : "Other sets for this muscle"}</h4>
    <ul className={styles.setEvidenceList}>{rows.map(({ exercise, set, role }) => {
      const load = set.resistanceType === "RESISTANCE_BAND"
        ? set.bandNominalResistanceKg === null ? null : `${set.bandNominalResistanceKg} ${uk ? "кг номіналу резинки" : "kg band nominal"}`
        : set.assistanceLoadKgSigned !== null ? `${set.assistanceLoadKgSigned} ${uk ? "кг допомоги" : "kg assistance estimate"}`
          : set.weightKg === null ? null : `${set.weightKg} kg`;
      const details = [`${set.reps} ${uk ? "повт." : "reps"}`, load, set.rir === null ? null : `RIR ${set.rir}`].filter(Boolean).join(" · ");
      return <li key={set.id} data-muscle-role={role}>
        <a href={`/training/sessions/${set.sessionId}?exercise=${set.exerciseIndex}`}>{exercise.exerciseName} · {set.sessionDate}</a>: {uk ? `Підхід ${set.setNumber}` : `Set ${set.setNumber}`} · {details} · {role === "primary" ? (uk ? "Основна роль" : "Primary role") : (uk ? "Допоміжна роль" : "Assisting role")}
      </li>;
    })}</ul>
  </section>;
}

function PeriodField({ months, onChange, uk }: { months: BodyMapAnalyticsMonthsV1; onChange: (months: BodyMapAnalyticsMonthsV1) => void; uk: boolean }) {
  return <label className={styles.periodField}>
    <span>{uk ? "Період аналізу" : "Analysis period"}</span>
    <select value={months} onChange={(event) => onChange(Number(event.currentTarget.value) as BodyMapAnalyticsMonthsV1)}>
      <option value={1}>{uk ? "1 місяць" : "1 month"}</option>
      <option value={2}>{uk ? "2 місяці" : "2 months"}</option>
      <option value={3}>{uk ? "3 місяці" : "3 months"}</option>
      <option value={6}>{uk ? "6 місяців" : "6 months"}</option>
    </select>
  </label>;
}

function CoverageSourceReview({ analytics, uk, locale }: { analytics: BodyMapTrainingAnalyticsResponseV1; uk: boolean; locale: string }) {
  const [filter, setFilter] = useState<CoverageSourceFilter | null>(null);
  const selectedFilter = filter;
  const rows = selectedFilter === "recorded" ? analytics.coverage.sources : [];
  const selectedSessions = selectedFilter === "sessions" ? analytics.sessions : [];
  const selectedLabel = COVERAGE_FILTERS.find(({ key }) => key === selectedFilter);
  const dateLabel = (date: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date.slice(0, 10)}T12:00:00Z`));
  const numberLabel = (value: number) => new Intl.NumberFormat(locale).format(value);

  return <details className={styles.coverageReview} data-testid="body-map-coverage-review">
    <summary>
      <strong>{uk ? "Історія тренувань" : "Training history"}</strong>
      <span>{uk ? `${analytics.coverage.completedSessionCount} сес. · ${analytics.coverage.recordedSetCount} підх.` : `${analytics.coverage.completedSessionCount} sessions · ${analytics.coverage.recordedSetCount} sets`}</span>
    </summary>
    <p>{uk ? "Переглянь збережені тренування та підходи." : "Review saved workouts and sets."}</p>
    <div className={styles.coverageFilters}>
      {COVERAGE_FILTERS.map(({ key, labelUk, labelEn }) => {
        const label = uk ? labelUk : labelEn;
        const value = coverageValue(analytics, key);
        return <button
          key={key}
          type="button"
          data-testid={`coverage-filter-${key}`}
          aria-label={uk ? `Показати джерельні записи для показника «${label}»: ${value}` : `Show source records for ${label}: ${value}`}
          aria-expanded={filter === key}
          aria-controls={filter === key ? "body-map-source-records" : undefined}
          onClick={() => setFilter(key)}
        >
          <span>{label}</span><strong>{numberLabel(value)}</strong>
        </button>;
      })}
    </div>
    {selectedFilter && selectedLabel && <section className={styles.coverageSourceRecords} id="body-map-source-records" data-testid="body-map-source-records" aria-label={uk ? "Джерельні записи" : "Source records"} aria-live="polite">
      <header>
        <div><h3>{uk ? `Джерела: ${selectedLabel.labelUk.toLocaleLowerCase(locale)}` : `Sources: ${selectedLabel.labelEn.toLocaleLowerCase(locale)}`}</h3>
          <p>{uk ? "Показано первинні записи з історії тренувань." : "Showing original records from training history."}</p></div>
        <button type="button" onClick={() => setFilter(null)}>{uk ? "Закрити" : "Close"}</button>
      </header>
      {selectedFilter === "sessions"
        ? selectedSessions.length > 0
          ? <ul>{selectedSessions.map((session) => <li key={session.id}>
            <strong>{dateLabel(session.sessionDate)}</strong>
            <span>{uk ? `${session.exerciseCount} вправ · ${session.recordedSetCount} підх.` : `${session.exerciseCount} exercises · ${session.recordedSetCount} sets`}</span>
            <a href={`/training/sessions/${session.id}`}>{uk ? "Переглянути сесію" : "Review session"}</a>
          </li>)}</ul>
          : <p>{uk ? "Джерельних завершених сесій немає." : "No completed source sessions are available."}</p>
        : rows.length > 0
          ? <ul>{rows.map((source) => {
            const load = source.resistanceType === "RESISTANCE_BAND" && source.bandNominalResistanceKg !== null
              ? `${numberLabel(source.bandNominalResistanceKg)} ${uk ? "кг номіналу резинки" : "kg band nominal"}`
              : source.weightKg === null ? null : `${numberLabel(source.weightKg)} kg`;
            const setDetails = [
              `${uk ? "Підхід" : "Set"} ${source.setNumber}`,
              `${source.reps} ${uk ? "повт." : "reps"}`,
              load,
              source.rir === null ? null : `RIR ${source.rir}`,
            ].filter(Boolean).join(" · ");
            return <li key={source.setId}>
              <strong>{dateLabel(source.sessionDate)} · {source.exerciseName}</strong>
              <span>{setDetails}</span>
              <a href={`/training/sessions/${source.sessionId}?exercise=${source.exerciseIndex}`}>{uk ? "Переглянути сесію" : "Review session"}</a>
            </li>;
          })}</ul>
          : <p>{uk ? "Для цього показника немає джерельних записів." : "No source records are available for this count."}</p>}
    </section>}
  </details>;
}

export function BodyMapTrainingAnalyticsPanel({
  level,
  months,
  onMonthsChange,
  analytics,
  requestState,
  groupLabel,
  anatomyId,
  anatomyLabel,
  groupReport,
}: {
  level: ViewLevel;
  months: BodyMapAnalyticsMonthsV1;
  onMonthsChange: (months: BodyMapAnalyticsMonthsV1) => void;
  analytics: BodyMapTrainingAnalyticsResponseV1 | null;
  requestState: "loading" | "ready" | "unauthorized" | "error";
  groupLabel: string | null;
  anatomyId: AnatomyIdV2 | null;
  anatomyLabel: string | null;
  groupReport: GroupReport | null;
}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const assessment = useMemo(() => assessBodyMapMusclePerformanceV1({ groupReport, anatomyId }), [groupReport, anatomyId]);
  const title = level === "SUBREGION_DETAIL" && anatomyId
    ? bodyMapAnatomyLabel(anatomyId, anatomyLabel ?? "", locale)
    : groupLabel ?? (uk ? "Вибраний м’яз" : "Selected muscle");
  const dateRange = analytics ? new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : null;
  const dateFrom = analytics && dateRange ? dateRange.format(new Date(analytics.period.from)) : null;
  const dateTo = analytics && dateRange ? dateRange.format(new Date(analytics.period.to)) : null;
  const energyLine = analytics ? energyContextText(analytics, uk, intlLocale) : null;

  return <section className={styles.panel} data-testid="body-map-training-analytics">
    <header className={styles.panelHeader}>
      <div>
        <p className={styles.kicker}>{level === "OVERVIEW" ? (uk ? "ПРОГРЕС ТРЕНУВАНЬ" : "TRAINING PROGRESS") : (uk ? "АНАЛІТИКА М’ЯЗА" : "MUSCLE PROGRESS")}</p>
        <h2>{level === "OVERVIEW" ? (uk ? "Прогрес м’язів" : "Muscle progress") : title}</h2>
      </div>
      <PeriodField months={months} onChange={onMonthsChange} uk={uk} />
    </header>
    {dateFrom && dateTo && <p className={styles.dateRange}>{uk ? "Період" : "Window"}: {dateFrom} – {dateTo}</p>}
    {requestState === "loading" && <p className={styles.notice} role="status">{uk ? "Завантажую тренувальні записи…" : "Loading training records…"}</p>}
    {requestState === "unauthorized" && <p className={styles.notice} role="status">{uk ? "Увійди, щоб переглянути власну історію тренувань." : "Sign in to view your training history."}</p>}
    {requestState === "error" && <p className={styles.notice} role="alert">{uk ? "Аналітика тимчасово недоступна. Записи тренувань не змінено." : "Analytics is temporarily unavailable. Training records were not changed."}</p>}
    {requestState === "ready" && level === "OVERVIEW" && analytics && <>
      <p className={styles.overviewPrompt}>{uk ? "Вибери м’яз на карті або в списку, щоб одразу побачити підсумок його тренувального прогресу." : "Select a muscle on the map or in the list to see its training progress."}</p>
      <CoverageSourceReview analytics={analytics} uk={uk} locale={intlLocale} />
    </>}
    {requestState === "ready" && level !== "OVERVIEW" && analytics && <>
      <article className={styles.resultCard} data-status={assessment.status} aria-live="polite" aria-label={uk ? `Підсумок тренувального прогресу: ${title}` : `Training progress summary: ${title}`}>
        <div className={styles.resultHeading}>
          <span className={styles.statusGlyph} aria-hidden="true">{statusGlyph(assessment.status)}</span>
          <strong>{statusLabel(assessment.status, uk)}</strong>
        </div>
        <p className={styles.explanation}>{explanation(assessment, uk)}</p>
        {assessment.status !== "insufficient-data" && <p className={styles.scopeLine}>
          {uk
            ? `${assessment.progressExerciseCount} прогресують · ${assessment.stableExerciseCount} без виразних змін · ${assessment.regressionExerciseCount} знижуються${assessment.mixedExerciseCount ? ` · ${assessment.mixedExerciseCount} різноспрямовано` : ""}${assessment.ambiguousExerciseCount ? ` · ${assessment.ambiguousExerciseCount} неоднозначно` : ""}${assessment.insufficientExerciseCount ? ` · ${assessment.insufficientExerciseCount} без достатніх даних` : ""}`
            : `${assessment.progressExerciseCount} improving · ${assessment.stableExerciseCount} stable · ${assessment.regressionExerciseCount} declining${assessment.mixedExerciseCount ? ` · ${assessment.mixedExerciseCount} mixed` : ""}${assessment.ambiguousExerciseCount ? ` · ${assessment.ambiguousExerciseCount} unclear` : ""}${assessment.insufficientExerciseCount ? ` · ${assessment.insufficientExerciseCount} with too little data` : ""}`}
        </p>}
        {statusCaveats(assessment, uk).map((note) => <p className={styles.caveat} key={note}>{note}</p>)}
        {energyLine && <p className={styles.energyContext}>{energyLine}</p>}
        <small className={styles.measurementNote}>{uk
          ? "Типова вага й повторення узагальнені окремо за записами; розминка окремо не позначається. Це не вимір росту м’язів."
          : "Typical load and reps are summarized separately from logged sets; warm-ups are not marked separately. This does not measure muscle growth."}</small>
      </article>
      <details className={styles.exerciseSection} data-testid="body-map-exercise-list">
        <summary className={styles.sectionHeading}>
          <h3>{uk ? "Вправи за період" : "Exercises in this period"}</h3>
          <span>{assessment.exercises.length}</span>
        </summary>
        {assessment.exercises.length > 0
          ? <div className={styles.exerciseList}>
            {assessment.exercises.map((exercise) => {
              const analyticsExercise = groupReport?.exercises.find((candidate) => (exercise.stableKey === null
                ? candidate.exerciseName === exercise.name
                : candidate.stableKey === exercise.stableKey)
                && candidate.resistanceType === exercise.resistanceType) ?? null;
              return <ExerciseDisclosure key={exercise.key} exercise={exercise} locale={intlLocale} uk={uk} analyticsExercise={analyticsExercise} analytics={analytics} anatomyId={anatomyId} />;
            })}
          </div>
          : <p className={styles.emptyState}>{uk ? "У цьому періоді немає даних для порівняння виконання; збережені підходи для м’яза показано нижче." : "No performance comparison is available for this period; recorded sets for the muscle are shown below."}</p>}
      </details>
      <OtherMuscleSetList groupReport={groupReport} anatomyId={anatomyId} exercises={assessment.exercises} uk={uk} />
    </>}
  </section>;
}
