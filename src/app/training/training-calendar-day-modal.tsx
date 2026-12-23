"use client";

import { memo, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { StepperWorkoutDto, StrengthSessionSummaryDto } from "@/modules/training/training.types";
import {
  TRAINING_CALENDAR_NOTE_MAX_LENGTH,
  type TrainingCalendarNoteDto,
} from "@/modules/training/training-calendar-note.schema";
import type { WorkIntervalDto } from "@/modules/work-intervals/work-interval.types";
import { isOccupationalCategory } from "@/model/occupational-activity";
import { occupationalCategoryCopy } from "@/modules/work-intervals/occupational-category-copy";
import {
  formatDateTime,
  formatDurationMinutes,
  formatSelectedActiveEnergyText,
  matchStatusBadgeTone,
  matchStatusLabel,
  planCompletionPillClass,
  trainingSessionTitle,
} from "./training-labels";
import { currentTrainingHref } from "./training-url-state";
import styles from "./training.module.css";

function matchBadgeClass(status: StrengthSessionSummaryDto["matchStatus"]): string {
  switch (matchStatusBadgeTone(status)) {
    case "ok": return styles.badgeSuccess;
    case "warn": return styles.badgeWarning;
    case "info": return styles.badgeInfo;
    case "danger": return styles.badgeDanger;
    case "neutral": return styles.badgeNeutral;
    default: return styles.badgeMuted;
  }
}

function formatDayHeading(date: string, intlLocale: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return date;
  const formatted = new Intl.DateTimeFormat(intlLocale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));
  return formatted.charAt(0).toUpperCase() + formatted.slice(1);
}

function formatStepperTime(value: string, intlLocale: string): string {
  return new Intl.DateTimeFormat(intlLocale, {
    timeZone: "Europe/Bratislava",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function formatNetWorkHours(netMinutes: number, intlLocale: string, uk: boolean): string {
  const hours = Math.round((netMinutes / 60) * 10) / 10;
  const formatted = new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(hours);
  return uk ? `${formatted} год` : `${formatted} h`;
}

function stepperSelectedEnergyText(workout: StepperWorkoutDto, uk: boolean): string {
  return formatSelectedActiveEnergyText({
    status: workout.selectedActiveEnergyStatus,
    kcal: workout.selectedActiveEnergyKcal,
    source: workout.selectedActiveEnergySource,
    fullCoverage: workout.selectedActiveEnergyFullCoverage,
    uk,
    deviceKcalUnused: workout.activeEnergyKcal,
  });
}

export const TrainingCalendarDayModal = memo(function TrainingCalendarDayModal({
  date,
  sessions,
  steppers,
  workIntervals = [],
  netWorkMinutes = 0,
  note = null,
  uk,
  intlLocale,
  showMatchStatus,
  stepperEnabled = true,
  workEnabled = true,
  busySessionId,
  stepperBusy,
  reconBusyId,
  onClose,
  onDeleteSession,
  onAddStepperForDate,
  onEditStepper,
  onDeleteStepper,
  onConfirmReconciliation,
  onRejectReconciliation,
  onSaveNote,
  onDeleteNote,
  onEditWork,
}: {
  date: string;
  sessions: StrengthSessionSummaryDto[];
  steppers: StepperWorkoutDto[];
  workIntervals?: WorkIntervalDto[];
  netWorkMinutes?: number;
  note?: TrainingCalendarNoteDto | null;
  uk: boolean;
  intlLocale: string;
  showMatchStatus: boolean;
  stepperEnabled?: boolean;
  workEnabled?: boolean;
  busySessionId: number | null;
  stepperBusy: boolean;
  reconBusyId: number | null;
  onClose: () => void;
  onDeleteSession: (sessionId: number) => void;
  onAddStepperForDate: (date: string) => void;
  onEditStepper: (workout: StepperWorkoutDto) => void;
  onDeleteStepper: (workout: StepperWorkoutDto) => void;
  onConfirmReconciliation: (workout: StepperWorkoutDto) => void;
  onRejectReconciliation: (workout: StepperWorkoutDto) => void;
  onSaveNote?: (date: string, text: string) => Promise<void>;
  onDeleteNote?: (date: string) => Promise<void>;
  onEditWork?: (date: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnHref = currentTrainingHref();
  const savedText = note?.note ?? "";
  const [noteDraft, setNoteDraft] = useState(savedText);
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteStatus, setNoteStatus] = useState<"idle" | "saved" | "error">("idle");
  const [noteError, setNoteError] = useState<string | null>(null);

  useEffect(() => {
    setNoteDraft(savedText);
  }, [savedText]);

  useEffect(() => {
    setNoteStatus("idle");
    setNoteError(null);
  }, [date]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  }, []);

  const totalWorkouts = sessions.length + steppers.length;
  const hasWork = workIntervals.length > 0;
  const trimmedDraft = noteDraft.trim();
  const noteDirty = trimmedDraft !== savedText.trim();

  async function handleSaveNote() {
    if (!onSaveNote || noteSaving || !noteDirty) return;
    if (trimmedDraft.length === 0 && savedText.length > 0) {
      await handleDeleteNote();
      return;
    }
    setNoteSaving(true);
    setNoteError(null);
    setNoteStatus("idle");
    try {
      await onSaveNote(date, trimmedDraft);
      setNoteStatus("saved");
    } catch (err) {
      setNoteStatus("error");
      setNoteError(err instanceof Error ? err.message : (uk ? "Не вдалося зберегти коментар." : "Could not save note."));
    } finally {
      setNoteSaving(false);
    }
  }

  async function handleDeleteNote() {
    if (!onDeleteNote || noteSaving || !savedText) return;
    if (!window.confirm(uk ? "Видалити коментар за цей день?" : "Delete the note for this day?")) return;
    setNoteSaving(true);
    setNoteError(null);
    setNoteStatus("idle");
    try {
      await onDeleteNote(date);
      setNoteDraft("");
      setNoteStatus("idle");
    } catch (err) {
      setNoteStatus("error");
      setNoteError(err instanceof Error ? err.message : (uk ? "Не вдалося видалити коментар." : "Could not delete note."));
    } finally {
      setNoteSaving(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dayModal}
      aria-labelledby="training-day-modal-title"
      onCancel={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onClose={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className={styles.dayModalBody}>
        <header className={styles.dayModalHeader}>
          <div>
            <p className={styles.eyebrow}>{date}</p>
            <h2 id="training-day-modal-title">{formatDayHeading(date, intlLocale)}</h2>
          </div>
          <button
            type="button"
            className={styles.dayModalClose}
            aria-label={uk ? "Закрити день" : "Close day"}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className={styles.dayModalSections}>
          {totalWorkouts === 0 && !hasWork && (
            <div className={styles.dayModalEmpty}>
              <strong>{uk ? "За цей день тренувань немає" : "No workouts recorded on this day"}</strong>
              <p>{uk ? "Можна додати тренування, роботу або залишити коментар нижче." : "You can log a workout, add work hours, or leave a note below."}</p>
            </div>
          )}

          {sessions.length > 0 && (
            <section className={styles.dayModalGroup} aria-label={uk ? "Силові тренування" : "Strength sessions"}>
              <h3 className={styles.dayModalGroupTitle}>
                <span className={styles.markerStrength} aria-hidden="true" />
                {uk ? "Силові тренування" : "Strength sessions"}
                <span className={styles.dayModalCount}>{sessions.length}</span>
              </h3>
              <div className={styles.list}>
                {sessions.map((session) => (
                  <article className={styles.card} key={session.id}>
                    <div className={styles.cardTop}>
                      <div>
                        <strong>
                          <Link
                            className={styles.linkLike}
                            href={`/training/sessions/${session.id}?returnTo=${encodeURIComponent(returnHref)}`}
                          >
                            {trainingSessionTitle(session.programName, uk)}
                          </Link>
                        </strong>
                        <p className={styles.cardMeta}>
                          <span>
                            {session.occurrenceAt || session.webStartedAt
                              ? `${formatDateTime(session.occurrenceAt ?? session.webStartedAt, intlLocale)} · ${formatDurationMinutes(session.webStartedAt, session.webEndedAt, intlLocale, uk)}`
                              : `${session.trainingLocalDate ?? date} · ${uk ? "дата без часу" : "date only"}`}
                          </span>
                          {session.planCompletionPercent != null && (
                            <span
                              className={planCompletionPillClass(session.planCompletionPercent, styles)}
                              title={uk ? `Виконано ${session.planCompletionPercent}% запланованих підходів` : `Completed ${session.planCompletionPercent}% of planned sets`}
                            >
                              {uk ? `${session.planCompletionPercent}% плану` : `${session.planCompletionPercent}% of plan`}
                            </span>
                          )}
                        </p>
                      </div>
                      {showMatchStatus && (
                        <span className={matchBadgeClass(session.matchStatus)}>
                          {matchStatusLabel(session.matchStatus, uk)}
                        </span>
                      )}
                    </div>
                    <div className={styles.denseCardActions}>
                      <Link
                        className={styles.secondaryButton}
                        href={`/training/sessions/${session.id}?returnTo=${encodeURIComponent(returnHref)}`}
                      >
                        {uk ? "Переглянути" : "View"}
                      </Link>
                      {(session.status === "COMPLETED" || session.status === "CANCELLED") && (
                        <Link
                          className={styles.secondaryButton}
                          href={`/training/sessions/${session.id}/edit?returnTo=${encodeURIComponent(returnHref)}`}
                        >
                          {uk ? "Редагувати" : "Edit"}
                        </Link>
                      )}
                      {(session.status === "COMPLETED" || session.status === "CANCELLED") && (
                        <button
                          className={styles.dangerButton}
                          type="button"
                          disabled={busySessionId === session.id}
                          onClick={() => onDeleteSession(session.id)}
                        >
                          {busySessionId === session.id ? (uk ? "Видалення…" : "Deleting…") : (uk ? "Видалити" : "Delete")}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {steppers.length > 0 && (
            <section className={styles.dayModalGroup} aria-label={uk ? "Тренування на степері" : "Stepper workouts"}>
              <h3 className={styles.dayModalGroupTitle}>
                <span className={styles.markerStepper} aria-hidden="true" />
                {uk ? "Степер" : "Stepper"}
                <span className={styles.dayModalCount}>{steppers.length}</span>
              </h3>
              <div className={styles.list}>
                {steppers.map((workout) => (
                  <article className={styles.card} key={workout.id}>
                    <div className={styles.cardTop}>
                      <div>
                        <strong>{uk ? "Степер" : "Stepper"}</strong>
                        <p className={styles.cardMeta}>
                          <span>{formatStepperTime(workout.startAt, intlLocale)}</span>
                          <span>{formatDurationMinutes(workout.startAt, workout.endAt, intlLocale, uk)}</span>
                          {workout.manualStepCount != null && (
                            <span>{new Intl.NumberFormat(intlLocale).format(workout.manualStepCount)} {uk ? "кроків" : "steps"}</span>
                          )}
                        </p>
                        <p className={styles.energyLine}>{stepperSelectedEnergyText(workout, uk)}</p>
                        {showMatchStatus && (workout.reconciliationStatus === "pending" || workout.reconciliationStatus === "ambiguous") && (
                          <p className={styles.reconNotice} role="status">
                            {uk ? "Можливе дублювання з Garmin · кроки лишаються доданими" : "Possible Garmin duplicate · steps stay additive"}
                          </p>
                        )}
                      </div>
                      <span className={workout.source === "manual" ? styles.badgePrimary : styles.badgeInfo}>
                        {workout.source === "manual" ? (uk ? "Ручний запис" : "Manual entry") : "Apple Health"}
                      </span>
                    </div>
                    <div className={`${styles.denseCardActions} ${styles.stepperCardActions}`}>
                      <Link
                        className={styles.secondaryButton}
                        href={`/training/workouts/${workout.id}/stepper-diagnostic?returnTo=${encodeURIComponent(returnHref)}`}
                      >
                        {uk ? "Енергія · діагностика" : "Energy · diagnostics"}
                      </Link>
                      {showMatchStatus
                        && (workout.reconciliationStatus === "pending" || workout.reconciliationStatus === "ambiguous")
                        && workout.reconciliationPeerWorkoutId !== null
                        && workout.reconciliationRole === "manual" && (
                        <button
                          className={styles.secondaryButton}
                          type="button"
                          disabled={reconBusyId === workout.id || stepperBusy}
                          onClick={() => onConfirmReconciliation(workout)}
                        >
                          {uk ? "Підтвердити пару" : "Confirm pair"}
                        </button>
                      )}
                      {showMatchStatus
                        && (workout.reconciliationStatus === "pending" || workout.reconciliationStatus === "ambiguous")
                        && workout.reconciliationGroupId !== null && (
                        <button
                          className={styles.dangerButton}
                          type="button"
                          disabled={reconBusyId === workout.id || stepperBusy}
                          onClick={() => onRejectReconciliation(workout)}
                        >
                          {uk ? "Відхилити" : "Reject"}
                        </button>
                      )}
                      {workout.editable && (
                        <button
                          className={styles.secondaryButton}
                          type="button"
                          disabled={stepperBusy}
                          onClick={() => onEditStepper(workout)}
                        >
                          {uk ? "Редагувати" : "Edit"}
                        </button>
                      )}
                      {workout.editable && (
                        <button
                          className={styles.dangerButton}
                          type="button"
                          disabled={stepperBusy}
                          onClick={() => onDeleteStepper(workout)}
                        >
                          {uk ? "Видалити" : "Delete"}
                        </button>
                      )}
                      {!workout.editable && (
                        <span className={styles.cardMeta}>{uk ? "Зв’язано із записом щоденника" : "Linked to a training diary entry"}</span>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {hasWork && (
            <section className={styles.dayModalGroup} aria-label={uk ? "Робота" : "Work"}>
              <h3 className={styles.dayModalGroupTitle}>
                <span className={styles.markerWork} aria-hidden="true" />
                {uk ? "Робота" : "Work"}
                <span className={styles.dayModalWorkTotal}>{formatNetWorkHours(netWorkMinutes, intlLocale, uk)}</span>
              </h3>
              <article className={styles.card}>
                <div className={styles.dayWorkList}>
                  {workIntervals.map((interval) => {
                    const categoryLabel = isOccupationalCategory(interval.category)
                      ? occupationalCategoryCopy(interval.category, uk ? "uk" : "en").label
                      : interval.category;
                    return (
                      <div key={interval.id} className={styles.dayWorkItem}>
                        <strong>{interval.startTime}–{interval.endTime}</strong>
                        <span className={styles.cardMeta}>
                          {categoryLabel}
                          {interval.breakMinutes != null && interval.breakMinutes > 0
                            ? (uk ? ` · перерва ${interval.breakMinutes} хв` : ` · break ${interval.breakMinutes} min`)
                            : ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {onEditWork && workEnabled && (
                  <div className={styles.denseCardActions}>
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      onClick={() => onEditWork(date)}
                    >
                      {uk ? "Змінити роботу" : "Edit work"}
                    </button>
                  </div>
                )}
              </article>
            </section>
          )}

          {onSaveNote && (
            <section className={styles.dayNoteSection} aria-label={uk ? "Коментар до дня" : "Day note"}>
              <div className={styles.dayNoteHeader}>
                <label className={styles.dayModalGroupTitle} htmlFor="training-day-note-input">
                  <span className={styles.markerNote} aria-hidden="true" />
                  {uk ? "Коментар до дня" : "Day note"}
                </label>
                <span className={styles.dayNoteCounter}>
                  {noteDraft.length}/{TRAINING_CALENDAR_NOTE_MAX_LENGTH}
                </span>
              </div>
              <textarea
                id="training-day-note-input"
                className={styles.dayNoteTextarea}
                rows={2}
                maxLength={TRAINING_CALENDAR_NOTE_MAX_LENGTH}
                value={noteDraft}
                disabled={noteSaving}
                placeholder={uk
                  ? "Напр.: захворів, втома після дороги, день відпочинку…"
                  : "e.g. feeling sick, travel day, planned rest…"}
                onChange={(event) => {
                  setNoteDraft(event.target.value);
                  if (noteStatus !== "idle") setNoteStatus("idle");
                  if (noteError) setNoteError(null);
                }}
              />
              {noteError && <p className={styles.dayNoteError} role="alert">{noteError}</p>}
              <div className={styles.dayNoteActions}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={noteSaving || !noteDirty}
                  onClick={() => void handleSaveNote()}
                >
                  {noteSaving
                    ? (uk ? "Збереження…" : "Saving…")
                    : (uk ? "Зберегти коментар" : "Save note")}
                </button>
                {savedText && onDeleteNote && (
                  <button
                    type="button"
                    className={styles.dangerButton}
                    disabled={noteSaving}
                    onClick={() => void handleDeleteNote()}
                  >
                    {uk ? "Видалити" : "Delete"}
                  </button>
                )}
                {noteStatus === "saved" && (
                  <span className={styles.dayNoteSaved} role="status">
                    {uk ? "Збережено" : "Saved"}
                  </span>
                )}
              </div>
            </section>
          )}
        </div>

        <footer className={styles.dayModalFooter}>
          {stepperEnabled && (
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={stepperBusy}
              onClick={() => onAddStepperForDate(date)}
            >
              {uk ? "+ Додати степер" : "+ Add stepper"}
            </button>
          )}
          <Link
            className={styles.secondaryButton}
            href={`/training/manual-retrospective?date=${encodeURIComponent(date)}&mode=program&returnTo=${encodeURIComponent(returnHref)}`}
          >
            {uk ? "+ Записати силове" : "+ Log strength"}
          </Link>
          {workEnabled && !hasWork && onEditWork && (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => onEditWork(date)}
            >
              {uk ? "+ Додати роботу" : "+ Add work"}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
});
