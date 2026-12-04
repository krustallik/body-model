"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useI18n } from "@/i18n/i18n-provider";
import type { DailyMetricDto } from "@/modules/days/day.types";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import { displayWorkoutType } from "@/modules/days/day-workout-presentation";
import { formatDateTime, formatMetric } from "@/modules/days/metric-format";
import {
  workoutEnergyProvenanceChip,
  workoutFeedProvenanceChip,
} from "@/modules/provenance/provenance-presentation";
import styles from "./history.module.css";

const EMPTY_HEART_RATE = { sampleCount: 0, minBpm: null, maxBpm: null, avgBpm: null, latestBpm: null, latestTimestamp: null, samples: [] };

function formatClock(iso: string | null, locale: string): string {
  if (iso === null) return "—";
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(new Date(iso));
}

function formatLongDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00Z`));
}

export function WorkoutDetailsDialog({
  day,
  onClose,
}: {
  day: DailyMetricDto;
  onClose: () => void;
}) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const titleDate = formatLongDate(day.date, intlLocale);
  const feed = workoutFeedProvenanceChip(day.workoutFeedObserved, locale);
  const eventCount = day.trainingDayFact?.eventCount
    ?? (day.workoutSource === "workouts" ? day.workouts.length : 0);
  const durationMinutes = day.trainingDayFact
    ? day.trainingDayFact.durationMinutes
    : eventCount === 0 ? 0 : day.totalWorkoutMinutes;
  return (
    <dialog ref={dialogRef} className={styles.dialog} onCancel={onClose} onClose={onClose}>
      <div className={styles.dialogHeader}>
        <div>
          <p className={styles.eyebrow}>{uk ? "Деталі дня" : "Day details"}</p>
          <h2>{uk ? `Тренування за ${titleDate}` : `Workouts on ${titleDate}`}</h2>
        </div>
        <button className={styles.closeButton} type="button" aria-label={uk ? "Закрити" : "Close"} onClick={onClose}>×</button>
      </div>

      {feed && <p className={styles.provenanceChip} data-tone={feed.tone} title={feed.detail}>
        <span>{feed.label}</span>
        <small>{feed.detail}</small>
      </p>}
      <p className={styles.provenanceChip} data-tone="info">
        <span>{uk ? `Подій тренування: ${eventCount}` : `Training events: ${eventCount}`}</span>
        <small>{uk
          ? `Тривалість: ${durationMinutes == null ? "невідома" : `${formatMetric(durationMinutes, intlLocale)} хв`}.`
          : `Duration: ${durationMinutes == null ? "unknown" : `${formatMetric(durationMinutes, intlLocale)} min`}.`}</small>
      </p>

      <div className={styles.workoutDetailList}>
        {day.workouts.length === 0 && (
          <p className={styles.heartRateEmpty}>
            {(day.trainingDayFact?.hiddenEventCount ?? 0) > 0
              ? (uk ? "Деталі події приховані налаштуванням історії." : "Event details are hidden by history visibility.")
              : (uk ? "Події тренування відсутні." : "No training events recorded.")}
          </p>
        )}
          {day.workouts.map((workout) => {
            const energy = workoutEnergyProvenanceChip(workout.activeEnergyKcal, locale, workout.energySource);
            const isStrength = workout.classification === "traditional-strength-training";
            const cardHref = isStrength
              ? (workout.linkedTrainingSessionId != null
                ? `/training/sessions/${workout.linkedTrainingSessionId}`
                : workout.id != null
                  ? `/training/backfill/from/${workout.id}`
                  : null)
              : null;
            return (
            <article
              className={
                cardHref
                  ? `${styles.workoutDetailCard} ${styles.workoutDetailCardInteractive}`
                  : styles.workoutDetailCard
              }
              key={`${workout.startAt}-${workout.type}`}
            >
              {cardHref ? (
                <Link
                  className={styles.workoutCardHit}
                  href={cardHref}
                  aria-label={displayWorkoutType(workout)}
                >
                  <span aria-hidden="true" />
                </Link>
              ) : null}
              <strong>{displayWorkoutType(workout)}</strong>
              <p>
                {workout.startAt === null
                  ? (uk ? "Дата без зафіксованого часу" : "Date recorded; time unavailable")
                  : `${formatClock(workout.startAt, intlLocale)}${workout.endAt === null ? "" : ` – ${formatClock(workout.endAt, intlLocale)}`}`}
              </p>
              {workout.executionStatus === "partial" && (
                <p className={styles.provenanceChip} data-tone="info">
                  <span>{uk ? "Частково виконано" : "Partially completed"}</span>
                  <small>{uk ? "Збережені сети до скасування тренування." : "Sets were logged before the workout was cancelled."}</small>
                </p>
              )}
              {workout.diaryOnly && (
                <p className={styles.provenanceChip} data-tone="info">
                  <span>{workout.dateOnly
                    ? (uk ? "Внесено заднім числом" : "Entered retrospectively")
                    : (uk ? "Без синхронізації Garmin" : "No Garmin sync")}</span>
                  <small>{workout.dateOnly
                    ? (uk ? "Збережено вибрану дату; час і тривалість невідомі." : "Selected date only; time and duration unavailable.")
                    : (uk ? "Час узято зі щоденника тренування." : "Time comes from the training diary.")}</small>
                </p>
              )}
              {workout.exerciseDetailAvailability && (
                <p className={styles.provenanceChip} data-tone={workout.exerciseDetailAvailability === "logged-sets" ? "observed" : "info"}>
                  <span>{workout.exerciseDetailAvailability === "logged-sets"
                    ? (uk ? `Записано підходів: ${workout.loggedSetCount ?? 0}` : `Logged sets: ${workout.loggedSetCount ?? 0}`)
                    : workout.exerciseDetailAvailability === "no-logged-sets"
                      ? (uk ? "Підходи не записані; фактичну роботу не визначено." : "No sets logged; performed work is not established.")
                      : (uk ? "Деталізація вправ недоступна." : "Exercise detail is unavailable.")}</span>
                </p>
              )}
              <dl className={styles.workoutDetailMeta}>
                <div>
                  <dt>{uk ? "Тривалість" : "Duration"}</dt>
                  <dd>{workout.durationMinutes === null
                    ? "—"
                    : `${formatMetric(workout.durationMinutes, intlLocale)} ${uk ? "хв" : "min"}`}</dd>
                </div>
                <div>
                  <dt>{uk ? "Активні ккал" : "Active kcal"}</dt>
                  <dd>{energy.tone === "unavailable"
                    ? "—"
                    : `${formatMetric(workout.activeEnergyKcal, intlLocale)} ${uk ? "активних ккал" : "active kcal"}`}</dd>
                </div>
              </dl>
              <p className={styles.provenanceChip} data-tone={energy.tone} title={energy.detail}>
                <span>{energy.label}</span>
                <small>{energy.detail}</small>
              </p>
              {workout.classification === "traditional-strength-training" && (
                <p>
                  {workout.linkedTrainingSessionId != null ? (
                    <Link
                      className={styles.workoutLink}
                      href={`/training/sessions/${workout.linkedTrainingSessionId}/edit`}
                    >
                      {uk ? "Редагувати запис тренування" : "Edit training diary entry"}
                      {workout.linkedTrainingProgramName ? ` · ${workout.linkedTrainingProgramName}` : ""}
                    </Link>
                  ) : workout.id != null ? (
                    <Link
                      className={styles.workoutLink}
                      href={`/training/backfill/from/${workout.id}`}
                    >
                      {uk ? "Додати запис тренування" : "Add training diary entry"}
                    </Link>
                  ) : null}
                </p>
              )}
              {workout.classification !== "traditional-strength-training"
                && workout.linkedTrainingSessionId != null && (
                <p>
                  <Link className={styles.workoutLink} href={`/training/sessions/${workout.linkedTrainingSessionId}`}>
                    {uk ? "Запис тренування" : "Training diary entry"}
                    {workout.linkedTrainingProgramName ? ` · ${workout.linkedTrainingProgramName}` : ""}
                  </Link>
                </p>
              )}
              {workout.classification === "stair-climbing" && workout.id != null && (
                <p><Link className={styles.workoutLink} href={`/training/workouts/${workout.id}/stepper-diagnostic`}>
                  {uk ? "Відкрити діагностику степера" : "Open stepper diagnostic"}
                </Link></p>
              )}
            </article>
            );
          })}
      </div>

      <section className={styles.heartRateDetails}>
        <HeartRateSummary title={uk ? "Пульс" : "Heart rate"} data={day.heartRate ?? EMPTY_HEART_RATE} uk={uk} intlLocale={intlLocale} />
        {(day.heartRate ?? EMPTY_HEART_RATE).sampleCount === 0 ? <p className={styles.heartRateEmpty}>{uk ? "Немає даних пульсу" : "No heart rate data"}</p> : (
          <div className={styles.heartRateChart}><ResponsiveContainer width="100%" height="100%"><LineChart data={(day.heartRate ?? EMPTY_HEART_RATE).samples}><XAxis dataKey="timestamp" tickFormatter={(value) => formatClock(String(value), intlLocale)} /><YAxis domain={["auto", "auto"]} /><Tooltip labelFormatter={(value) => formatClock(String(value), intlLocale)} formatter={(value) => [`${value} bpm`, uk ? "Пульс" : "Heart rate"]} /><Line type="monotone" dataKey="bpm" stroke="var(--primary)" strokeWidth={2.5} dot={{ r: 2 }} isAnimationActive={false} /></LineChart></ResponsiveContainer></div>
        )}
      </section>

      {day.updatedAt && <p className={styles.updatedMeta}>
        {uk ? "Оновлено" : "Updated"}: {formatDateTime(day.updatedAt, intlLocale)}
      </p>}

      <div className={styles.dialogActions}>
        <button className={styles.secondaryButton} type="button" onClick={onClose}>{uk ? "Закрити" : "Close"}</button>
      </div>
    </dialog>
  );
}

function wholeBpm(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return String(Math.round(value));
}

function HeartRateSummary({ title, data, uk }: { title: string; data: NonNullable<DailyMetricDto["heartRate"]>; uk: boolean; intlLocale: string }) {
  return <article className={styles.heartRateSummary}><strong>{title}</strong>{data.sampleCount === 0 ? <p>{uk ? "Недоступно" : "Unavailable"}</p> : <dl className={styles.workoutDetailMeta}><div><dt>{uk ? "Середній" : "Mean"}</dt><dd>{wholeBpm(data.avgBpm)}</dd></div><div><dt>{uk ? "Максимальний" : "Maximum"}</dt><dd>{wholeBpm(data.maxBpm)}</dd></div><div><dt>{uk ? "Мінімальний" : "Minimum"}</dt><dd>{wholeBpm(data.minBpm)}</dd></div></dl>}</article>;
}
