"use client";

import { useEffect, useId, useRef, useState } from "react";
import styles from "./stop-garmin-wait-action.module.css";

type DialogState = "confirm" | "saving" | "success" | "error";

export function StopGarminWaitAction({
  sessionId,
  uk,
  disabled,
  busy,
  className,
  onBusyChange,
  onResolved,
}: {
  sessionId: number;
  uk: boolean;
  disabled: boolean;
  busy: boolean;
  className: string;
  onBusyChange: (sessionId: number | null) => void;
  onResolved: () => void;
}) {
  const [dialogState, setDialogState] = useState<DialogState | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogStateRef = useRef(dialogState);
  const requestInFlightRef = useRef(false);
  const dialogId = useId();

  useEffect(() => {
    dialogStateRef.current = dialogState;
    const dialog = dialogRef.current;
    if (dialogState !== null && dialog && !dialog.open) dialog.showModal();
  }, [dialogState]);

  const submit = async () => {
    if (dialogState !== "confirm" || disabled || requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    setDialogState("saving");
    setDialogError(null);
    onBusyChange(sessionId);
    try {
      const response = await fetch(`/api/v1/training/sessions/${sessionId}/match`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workoutId: null }),
      });
      if (!response.ok) throw new Error("match_update_failed");
      setDialogState("success");
    } catch {
      setDialogError(uk ? "Не вдалося припинити очікування Garmin. Спробуйте ще раз." : "Could not stop waiting for Garmin. Please try again.");
      setDialogState("error");
    } finally {
      requestInFlightRef.current = false;
      onBusyChange(null);
    }
  };

  const handleClose = () => {
    const completed = dialogStateRef.current === "success";
    setDialogState(null);
    setDialogError(null);
    if (completed) onResolved();
  };

  return (
    <>
      <button
        className={className}
        type="button"
        disabled={disabled}
        onClick={() => setDialogState("confirm")}
      >
        {busy ? (uk ? "Зберігаємо…" : "Saving…") : (uk ? "Не чекати Garmin" : "Stop waiting for Garmin")}
      </button>
      {dialogState !== null && <dialog
        ref={dialogRef}
        className={styles.dialog}
        aria-labelledby={`${dialogId}-title`}
        aria-describedby={`${dialogId}-description`}
        onClose={handleClose}
        onCancel={(event) => {
          if (dialogState === "saving") event.preventDefault();
        }}
      >
        <div className={styles.content}>
          <h2 id={`${dialogId}-title`}>
            {dialogState === "confirm"
              ? (uk ? "Ви впевнені?" : "Are you sure?")
              : dialogState === "saving"
                ? (uk ? "Зберігаємо зміни" : "Saving changes")
                : dialogState === "success"
                  ? (uk ? "Готово" : "Done")
                  : (uk ? "Не вдалося" : "Something went wrong")}
          </h2>
          <p id={`${dialogId}-description`}>
            {dialogState === "confirm"
              ? (uk
                ? "Припинити очікування Garmin для цього тренування? Уже записані підходи залишаться збереженими."
                : "Stop waiting for Garmin for this workout? Any recorded sets will remain saved.")
              : dialogState === "saving"
                ? (uk ? "Оновлюємо зіставлення тренування…" : "Updating the workout match…")
                : dialogState === "success"
                  ? (uk ? "Очікування Garmin припинено. Записані підходи збережено." : "Garmin wait stopped. Recorded sets are preserved.")
                  : dialogError}
          </p>
          <div className={styles.actions}>
            {dialogState === "confirm" ? <>
              <button className={styles.secondaryButton} type="button" onClick={() => dialogRef.current?.close()}>
                {uk ? "Скасувати" : "Cancel"}
              </button>
              <button className={styles.primaryButton} type="button" onClick={() => void submit()}>
                {uk ? "Так, припинити очікування" : "Yes, stop waiting"}
              </button>
            </> : dialogState === "saving" ? <button className={styles.primaryButton} type="button" disabled>
              {uk ? "Зберігаємо…" : "Saving…"}
            </button> : <button className={styles.primaryButton} type="button" onClick={() => dialogRef.current?.close()}>
              {uk ? "Готово" : "Done"}
            </button>}
          </div>
        </div>
      </dialog>}
    </>
  );
}
