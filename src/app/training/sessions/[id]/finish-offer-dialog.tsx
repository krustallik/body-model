"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { sessionPlanCompletion } from "@/modules/training/session-plan-completion";
import styles from "../../training.module.css";

/** The question "finish this workout?": when it opens, and where the focus goes when it closes. */
export function useFinishOffer() {
  const [open, setOpen] = useState(false);
  const offeredRef = useRef(false);
  const keepTrainingRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (open) {
      restoreFocusRef.current = false;
      const activeElement = document.activeElement;
      openerRef.current = activeElement instanceof HTMLElement
        && activeElement !== document.body
        && activeElement !== document.documentElement
        && !activeElement.matches(":disabled")
        ? activeElement
        : null;
      keepTrainingRef.current?.focus();
      return;
    }
    if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      if (openerRef.current?.isConnected) openerRef.current.focus();
      else document.querySelector<HTMLElement>("[data-finish-focus-target]")?.focus();
      openerRef.current = null;
    }
  }, [open]);

  return {
    open,
    keepTrainingRef,
    offer: () => setOpen(true),
    /** Offered by itself after the last planned set, once per visit. */
    offerOnce: () => {
      if (offeredRef.current) return;
      offeredRef.current = true;
      setOpen(true);
    },
    close: () => {
      if (open) restoreFocusRef.current = true;
      setOpen(false);
    },
  };
}

export function FinishOfferDialog({ completion, busy, uk, keepTrainingRef, onKeepTraining, onFinish }: {
  completion: ReturnType<typeof sessionPlanCompletion>;
  busy: boolean;
  uk: boolean;
  keepTrainingRef: RefObject<HTMLButtonElement | null>;
  onKeepTraining: () => void;
  onFinish: () => void;
}) {
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onKeepTraining();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = event.currentTarget;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest("[hidden]"));
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;
    if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className={styles.workoutFinishDialog} role="presentation" onKeyDown={handleKeyDown}>
      <div className={styles.workoutFinishCard} role="dialog" aria-modal="true" aria-labelledby="finish-offer-title" tabIndex={-1}>
        <h2 id="finish-offer-title">
          {uk ? "Завершити тренування?" : "Finish this workout?"}
        </h2>
        <p>
          {completion.percent == null
            ? (uk ? "Немає запланованих підходів." : "No planned sets.")
            : (uk
              ? `Виконано ${completion.percent}% плану (${completion.loggedSets} / ${completion.plannedSets} підходів).`
              : `${completion.percent}% of the plan (${completion.loggedSets} / ${completion.plannedSets} sets).`)}
        </p>
        {completion.incompleteExercises.length > 0 && (
          <>
            <p>{uk ? "Є вправи з меншою кількістю підходів, ніж у плані:" : "Some exercises have fewer sets than planned:"}</p>
            <ul>
              {completion.incompleteExercises.map((item) => (
                <li key={item.name}>{item.name}: {item.loggedSets}/{item.plannedSets}</li>
              ))}
            </ul>
          </>
        )}
        <div className={styles.workoutFinishActions}>
          <button
            ref={keepTrainingRef}
            className={styles.liveSecondary}
            type="button"
            onClick={onKeepTraining}
          >
            {uk ? "Ще потренуюсь" : "Keep training"}
          </button>
          <button
            className={styles.liveSave}
            type="button"
            disabled={busy}
            onClick={onFinish}
          >
            {uk ? "Завершити" : "Finish"}
          </button>
        </div>
      </div>
    </div>
  );
}
