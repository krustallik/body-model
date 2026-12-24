"use client";

import { memo, useEffect, useRef, type ReactNode } from "react";
import { exercisesWord } from "@/i18n/count-word";
import Link from "next/link";
import { MovementBarbellIcon } from "@/components/dashboard/dashboard-icons";
import type { StrengthSessionDto, TrainingProgramSummaryDto } from "@/modules/training/training.types";
import { StepperMotionIcon } from "./training-icons";
import styles from "./training.module.css";

export type StartModalStep = "type" | "program" | "stepper";

export const TrainingStartModal = memo(function TrainingStartModal({
  uk,
  step,
  stepperEnabled,
  stepperAddDisabled,
  isEditingStepper,
  error,
  programs,
  active,
  busyId,
  hubReturnHref,
  stepperFormContent,
  onStepChange,
  onClose,
  onStartProgram,
  onStartDynamic,
  onArchiveProgram,
  onChooseStepper,
}: {
  uk: boolean;
  step: StartModalStep;
  stepperEnabled: boolean;
  stepperAddDisabled: boolean;
  isEditingStepper: boolean;
  error: string | null;
  programs: TrainingProgramSummaryDto[];
  active: StrengthSessionDto | null;
  busyId: number | null;
  hubReturnHref: string;
  stepperFormContent: ReactNode;
  onStepChange: (nextStep: StartModalStep) => void;
  onClose: () => void;
  onStartProgram: (programId: number) => void;
  onStartDynamic: () => void;
  onArchiveProgram: (programId: number) => void;
  onChooseStepper: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
  }, []);

  const effectiveStep: StartModalStep =
    !stepperEnabled && (step === "type" || (step === "stepper" && !isEditingStepper))
      ? "program"
      : step;

  const canGoBack =
    stepperEnabled
    && (effectiveStep === "program" || (effectiveStep === "stepper" && !isEditingStepper));

  const eyebrow =
    effectiveStep === "type"
      ? (uk ? "Крок 1 з 2" : "Step 1 of 2")
      : effectiveStep === "program"
        ? (stepperEnabled
          ? (uk ? "Крок 2 з 2 · Силове тренування" : "Step 2 of 2 · Strength")
          : (uk ? "Силове тренування" : "Strength workout"))
        : isEditingStepper
          ? (uk ? "Редагування запису" : "Edit entry")
          : (uk ? "Крок 2 з 2 · Степер" : "Step 2 of 2 · Stepper");

  const heading =
    effectiveStep === "type"
      ? (uk ? "Оберіть тип тренування" : "Choose workout type")
      : effectiveStep === "program"
        ? (uk ? "Оберіть програму" : "Choose a program")
        : isEditingStepper
          ? (uk ? "Редагувати запис степера" : "Edit stepper workout")
          : (uk ? "Нове тренування на степері" : "New stepper workout");

  return (
    <dialog
      ref={dialogRef}
      className={`${styles.dayModal} ${styles.startModal}`}
      aria-labelledby="training-start-modal-title"
      onCancel={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onClose={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className={styles.dayModalBody}>
        <header className={styles.dayModalHeader}>
          <div className={styles.startModalTitleWrap}>
            {canGoBack && (
              <button
                type="button"
                className={styles.startModalBackBtn}
                onClick={() => onStepChange("type")}
              >
                ← {uk ? "Назад" : "Back"}
              </button>
            )}
            <p className={styles.eyebrow}>{eyebrow}</p>
            <h2 id="training-start-modal-title">{heading}</h2>
          </div>
          <button
            type="button"
            className={styles.dayModalClose}
            aria-label={uk ? "Закрити вікно старту" : "Close start dialog"}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className={styles.dayModalSections}>
          {error && <div className={styles.errorBanner} role="alert">{error}</div>}

          {effectiveStep === "type" ? (
            <div className={styles.startChoiceGrid} role="group" aria-label={uk ? "Тип тренування" : "Workout type"}>
              <button
                type="button"
                className={`${styles.startChoiceCard} ${styles.startChoiceStrength}`}
                onClick={() => onStepChange("program")}
              >
                <MovementBarbellIcon />
                <span className={styles.startChoiceBody}>
                  <strong>{uk ? "Силове тренування" : "Strength training"}</strong>
                  <span>
                    {uk
                      ? (programs.length > 0
                        ? `Обрати з ${programs.length} програм або почати вільну сесію`
                        : "Почати за програмою або без програми")
                      : (programs.length > 0
                        ? `Pick from ${programs.length} programs or start a free session`
                        : "Start from a program or a free session")}
                  </span>
                </span>
                <span className={styles.startChoiceArrow} aria-hidden="true">→</span>
              </button>

              <button
                type="button"
                className={`${styles.startChoiceCard} ${styles.startChoiceStepper}`}
                disabled={stepperAddDisabled}
                onClick={onChooseStepper}
              >
                <StepperMotionIcon compact />
                <span className={styles.startChoiceBody}>
                  <strong>{uk ? "Степер" : "Stepper"}</strong>
                  <span>
                    {uk
                      ? "Додати запис степера: час, тривалість і кроки MS100"
                      : "Log a stepper session: time, duration, and MS100 steps"}
                  </span>
                </span>
                <span className={styles.startChoiceArrow} aria-hidden="true">→</span>
              </button>
            </div>
          ) : effectiveStep === "stepper" ? (
            stepperFormContent
          ) : (
            <div className={styles.startProgramStep}>
              {active && (
                <div className={styles.startActiveNotice} role="status">
                  <span>{uk ? "У вас уже триває активна сесія." : "You already have an active session running."}</span>
                  <Link
                    className={styles.linkLike}
                    href={`/training/sessions/${active.id}?returnTo=${encodeURIComponent(hubReturnHref)}`}
                    onClick={onClose}
                  >
                    {uk ? "Продовжити" : "Resume"}
                  </Link>
                </div>
              )}

              {programs.length === 0 ? (
                <div className={styles.dayModalEmpty}>
                  <strong>{uk ? "Поки немає програм" : "No programs yet"}</strong>
                  <p>
                    {uk
                      ? "Створіть першу програму або почніть вільне тренування без програми."
                      : "Create your first program or start a free workout without a program."}
                  </p>
                </div>
              ) : (
                <div className={styles.list} role="list" aria-label={uk ? "Програми" : "Programs"}>
                  {programs.map((program) => (
                    <article className={`${styles.card} ${styles.cardOpenable}`} key={program.id}>
                      <div className={styles.cardTop}>
                        <div>
                          <strong>
                            <Link
                              className={styles.cardOpenLink}
                              href={`/training/programs/${program.id}/view?returnTo=${encodeURIComponent(hubReturnHref)}`}
                              onClick={onClose}
                            >
                              {program.name}
                            </Link>
                          </strong>
                          <p className={styles.cardMeta}>
                            {`${program.exerciseCount} ${exercisesWord(program.exerciseCount, uk)}`}
                          </p>
                        </div>
                      </div>
                      <div className={styles.denseCardActions}>
                        <button
                          className={styles.primaryButton}
                          type="button"
                          disabled={busyId === program.id || Boolean(active)}
                          aria-busy={busyId === program.id || undefined}
                          title={active
                            ? (uk ? "Спершу завершіть поточну активну сесію" : "Finish your active session first")
                            : (uk ? `Почати тренування за програмою «${program.name}»` : `Start workout from "${program.name}"`)}
                          onClick={() => onStartProgram(program.id)}
                        >
                          {uk ? "Почати" : "Start"}
                        </button>
                        <Link
                          className={styles.secondaryButton}
                          href={`/training/programs/${program.id}/view?returnTo=${encodeURIComponent(hubReturnHref)}`}
                          onClick={onClose}
                        >
                          {uk ? "Переглянути" : "View"}
                        </Link>
                        <Link
                          className={styles.secondaryButton}
                          href={`/training/programs/${program.id}?returnTo=${encodeURIComponent(hubReturnHref)}`}
                          onClick={onClose}
                        >
                          {uk ? "Редагувати" : "Edit"}
                        </Link>
                        <button
                          className={styles.archiveButton}
                          type="button"
                          disabled={busyId === program.id}
                          title={uk ? "Перенести програму в архів (історія сесій збережеться)" : "Archive program (past sessions stay preserved)"}
                          onClick={() => onArchiveProgram(program.id)}
                        >
                          {uk ? "Архів" : "Archive"}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}

              <div className={styles.startProgramFooter}>
                {!active && (
                  <button
                    className={styles.secondaryButton}
                    type="button"
                    disabled={busyId !== null}
                    aria-busy={busyId === -1 || undefined}
                    onClick={onStartDynamic}
                  >
                    {uk ? "Почати без програми" : "Start without a program"}
                  </button>
                )}
                <Link
                  className={styles.secondaryButton}
                  href={`/training/programs/new?returnTo=${encodeURIComponent(hubReturnHref)}`}
                  onClick={onClose}
                >
                  {uk ? "+ Нова програма" : "+ New program"}
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
});
