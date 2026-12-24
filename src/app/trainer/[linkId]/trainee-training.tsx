"use client";

import { useMemo, useState } from "react";
import { formatClock, formatLoadKg, resistanceLoadValueLabel, trainingSessionTitle } from "@/app/training/training-labels";
import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { RESISTANCE } from "@/modules/training/training.constants";
import type { SharedStepperWorkout, SharedTraining, SharedTrainingExercise, SharedTrainingSession, SharedTrainingSet } from "@/modules/training/training-share";
import { countWord, dayText, numberText, workoutsWord } from "../trainer-format";
import { useTrainerRead } from "../use-trainer-read";
import styles from "../trainer.module.css";

type Workout = { kind: "strength"; date: string; startAt: string | null; session: SharedTrainingSession } | { kind: "stepper"; date: string; startAt: string | null; stepper: SharedStepperWorkout };

function lastDayOf(month: string): string {
  return addCalendarDays(`${addCalendarDays(`${month}-28`, 7).slice(0, 7)}-01`, -1);
}

/** The load as the diary words it. An unrecorded load is said so, never shown as zero. */
export function setLoadText(exercise: SharedTrainingExercise, set: SharedTrainingSet, uk: boolean): string {
  const locale = uk ? "uk-UA" : "en-GB";
  const kg = uk ? "кг" : "kg";
  switch (exercise.resistanceType) {
    case RESISTANCE.EXTERNAL_WEIGHT:
      return set.weightKg === null ? (uk ? "вага не записана" : "weight not recorded") : `${formatLoadKg(set.weightKg, locale)} ${kg}`;
    case RESISTANCE.RESISTANCE_BAND:
      return set.bandResistanceKg === null ? (uk ? "опір не записано" : "resistance not recorded") : resistanceLoadValueLabel(set.bandResistanceKg, uk, exercise.stableKey, exercise.name);
    case RESISTANCE.ASSISTANCE:
      return set.assistanceKg === null ? (uk ? "допомога не записана" : "assistance not recorded") : `${uk ? "допомога" : "assistance"} ${formatLoadKg(set.assistanceKg, locale)} ${kg}`;
    default:
      return `${uk ? "власна вага" : "bodyweight"}${set.additionalLoadKg !== null && set.additionalLoadKg > 0 ? ` +${formatLoadKg(set.additionalLoadKg, locale)} ${kg}` : ""}`;
  }
}

function planText(exercise: SharedTrainingExercise, uk: boolean): string {
  if (exercise.plannedSets <= 0) return "";
  const { plannedRepsMin: min, plannedRepsMax: max, plannedRir } = exercise;
  const reps = min === null && max === null ? "" : ` × ${min !== null && max !== null && min !== max ? `${min}–${max}` : min ?? max}`;
  return `${uk ? "план" : "plan"} ${exercise.plannedSets}${reps}${plannedRir === null ? "" : `, RIR ${plannedRir}`}`;
}

export function TraineeTraining({ base, uk }: { base: string; uk: boolean }) {
  const today = todayInCalendarTimeZone();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [day, setDay] = useState<string | null>(null);
  const firstDay = `${month}-01`;
  const lastDay = lastDayOf(month);
  const { data, error, loading, reload } = useTrainerRead<SharedTraining>(`${base}/training?from=${firstDay}&to=${lastDay}`);

  const workouts = useMemo<Workout[]>(() => [
    ...(data?.sessions ?? []).map((session) => ({ kind: "strength" as const, date: session.date, startAt: session.startAt, session })),
    ...(data?.steppers ?? []).map((stepper) => ({ kind: "stepper" as const, date: stepper.date, startAt: stepper.startAt, stepper })),
  ].sort((a, b) => b.date.localeCompare(a.date) || (b.startAt ?? "").localeCompare(a.startAt ?? "")), [data]);
  const kindsByDay = useMemo(() => {
    const days = new Map<string, Set<Workout["kind"]>>();
    for (const workout of workouts) days.set(workout.date, (days.get(workout.date) ?? new Set()).add(workout.kind));
    return days;
  }, [workouts]);
  const shown = day === null ? workouts : workouts.filter((workout) => workout.date === day);

  function showMonth(next: string) {
    setMonth(next);
    setDay(null);
  }

  const leadingBlanks = (new Date(`${firstDay}T12:00:00Z`).getUTCDay() + 6) % 7;
  const cells = Array.from({ length: Number(lastDay.slice(8)) }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
  const kindText = (kinds: ReadonlySet<Workout["kind"]>) => [...kinds].map((kind) => kind === "strength" ? (uk ? "силове" : "strength") : (uk ? "степер" : "stepper")).join(", ");

  return (
    <div className={styles.split}>
      <section className={styles.panel} aria-label={uk ? "Календар тренувань" : "Training calendar"}>
        <div className={styles.period}>
          <button type="button" onClick={() => showMonth(addCalendarDays(firstDay, -1).slice(0, 7))} aria-label={uk ? "Попередній місяць" : "Previous month"}>‹</button>
          <strong>{dayText(firstDay, uk, { month: "long", year: "numeric" })}</strong>
          <button type="button" disabled={month >= today.slice(0, 7)} onClick={() => showMonth(addCalendarDays(lastDay, 1).slice(0, 7))} aria-label={uk ? "Наступний місяць" : "Next month"}>›</button>
        </div>
        <div className={styles.weekdays} aria-hidden="true">{(uk ? ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"] : ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]).map((label) => <span key={label}>{label}</span>)}</div>
        <div className={styles.monthGrid}>
          {Array.from({ length: leadingBlanks }, (_, index) => <span key={`blank-${index}`} aria-hidden="true" />)}
          {cells.map((date) => {
            const kinds = kindsByDay.get(date);
            return (
              <button key={date} type="button" className={styles.dayCell} disabled={!kinds} data-today={date === today || undefined} aria-pressed={kinds ? day === date : undefined}
                aria-label={`${dayText(date, uk)}${kinds ? `: ${kindText(kinds)}` : ""}`} onClick={() => setDay((current) => current === date ? null : date)}>
                <span>{Number(date.slice(8))}</span>
                <span className={styles.marks} aria-hidden="true">{kinds && [...kinds].map((kind) => <i key={kind} data-kind={kind} />)}</span>
              </button>
            );
          })}
        </div>
        <p className={styles.legend}><i data-kind="strength" aria-hidden="true" /> {uk ? "силове" : "strength"} <i data-kind="stepper" aria-hidden="true" /> {uk ? "степер" : "stepper"}</p>
      </section>

      <section className={styles.list} aria-label={uk ? "Тренування" : "Workouts"} aria-busy={loading}>
        <div className={styles.listHeading}>
          <h2>{day ? dayText(day, uk) : data ? `${workouts.length} ${workoutsWord(workouts.length, uk)}` : (uk ? "Тренування" : "Workouts")}</h2>
          {day && <button type="button" className={styles.textButton} onClick={() => setDay(null)}>{uk ? "Показати весь місяць" : "Show the whole month"}</button>}
        </div>
        {loading && <p className={styles.status} role="status">{uk ? "Завантажуємо тренування…" : "Loading workouts…"}</p>}
        {error && <p className={styles.error} role="alert">{uk ? "Не вдалося завантажити тренування." : "Could not load the workouts."} <button type="button" className={styles.textButton} onClick={reload}>{uk ? "Повторити" : "Retry"}</button></p>}
        {data && workouts.length === 0 && <p className={styles.status}>{uk ? "Цього місяця тренувань не записано." : "No workouts recorded this month."}</p>}
        {shown.map((workout, index) => workout.kind === "strength"
          ? <SessionCard key={`s${workout.session.id}`} session={workout.session} uk={uk} open={day !== null || index === 0} />
          : <StepperCard key={`t${workout.stepper.id}`} stepper={workout.stepper} uk={uk} />)}
      </section>
    </div>
  );
}

function whenText(date: string, startAt: string | null, uk: boolean): string {
  return `${dayText(date, uk, { weekday: "short", day: "numeric", month: "long" })}${startAt ? `, ${formatClock(startAt, uk ? "uk-UA" : "en-GB")}` : ""}`;
}

function SessionCard({ session, uk, open }: { session: SharedTrainingSession; uk: boolean; open: boolean }) {
  const sets = session.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0);
  const facts = [
    `${session.exercises.length} ${countWord(session.exercises.length, uk, ["вправа", "вправи", "вправ"], ["exercise", "exercises"])}`,
    `${sets} ${countWord(sets, uk, ["підхід", "підходи", "підходів"], ["set", "sets"])}`,
    ...(session.durationMinutes === null ? [] : [`${session.durationMinutes} ${uk ? "хв" : "min"}`]),
  ].join(" · ");
  return (
    <details className={styles.workout} data-kind="strength" open={open}>
      <summary>
        <span className={styles.workoutTitle}><strong>{trainingSessionTitle(session.programName, uk)}</strong><span>{whenText(session.date, session.startAt, uk)}</span></span>
        <span className={styles.workoutFacts}>{facts}</span>
      </summary>
      {session.exercises.length === 0 && <p className={styles.status}>{uk ? "Вправ не записано." : "No exercises recorded."}</p>}
      <ol className={styles.exercises}>
        {session.exercises.map((exercise) => (
          <li key={exercise.id}>
            <p><strong>{exercise.name}</strong> <span>{planText(exercise, uk)}</span></p>
            {exercise.sets.length === 0
              ? <p className={styles.status}>{uk ? "Підходів не записано" : "No sets recorded"}</p>
              : <ul className={styles.sets}>
                {exercise.sets.map((set) => (
                  <li key={set.setNumber}>
                    <span><strong>{set.reps}</strong> × {setLoadText(exercise, set, uk)}{set.rir !== null && <small> RIR {set.rir}</small>}</span>
                    {set.comment && <em>{set.comment}</em>}
                  </li>
                ))}
              </ul>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function StepperCard({ stepper, uk }: { stepper: SharedStepperWorkout; uk: boolean }) {
  const facts = [
    ...(stepper.durationMinutes === null ? [] : [`${stepper.durationMinutes} ${uk ? "хв" : "min"}`]),
    ...(stepper.steps === null ? [] : [`${numberText(stepper.steps, uk)} ${countWord(stepper.steps, uk, ["крок", "кроки", "кроків"], ["step", "steps"])}`]),
  ].join(" · ");
  return (
    <article className={styles.workout} data-kind="stepper">
      <div className={styles.workoutRow}>
        <span className={styles.workoutTitle}><strong>{uk ? "Степер" : "Stepper"}</strong><span>{whenText(stepper.date, stepper.startAt, uk)}</span></span>
        <span className={styles.workoutFacts}>{facts}</span>
      </div>
    </article>
  );
}
