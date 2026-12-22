"use client";

import type { FormEvent } from "react";
import type { StepperWorkoutDto } from "@/modules/training/training.types";
import type { StoredStepperCreateOperation } from "./set-create-operation-store";
import styles from "./training.module.css";

export type DeviceWornChoice = "" | "yes" | "no";

export function TrainingStepperDrawer({
  uk,
  open,
  embeddedInModal = false,
  editingStepper,
  stepperStartAt,
  stepperDuration,
  stepperSteps,
  stepperDeviceWorn,
  stepperBusy,
  pendingStepperCreate,
  stepperCreateQueue,
  tombstonedStepperCreates,
  rejectedStepperCreates,
  stepperRecoveryError,
  onStartAtChange,
  onDurationChange,
  onStepsChange,
  onDeviceWornChange,
  onSubmit,
  onBeginFreshIntent,
  onRetryRecovery,
  onClose,
}: {
  uk: boolean;
  open: boolean;
  embeddedInModal?: boolean;
  editingStepper: StepperWorkoutDto | null;
  stepperStartAt: string;
  stepperDuration: string;
  stepperSteps: string;
  stepperDeviceWorn: DeviceWornChoice;
  stepperBusy: boolean;
  pendingStepperCreate: StoredStepperCreateOperation | null;
  stepperCreateQueue: StoredStepperCreateOperation[];
  tombstonedStepperCreates: StoredStepperCreateOperation[];
  rejectedStepperCreates: StoredStepperCreateOperation[];
  stepperRecoveryError: boolean;
  onStartAtChange: (value: string) => void;
  onDurationChange: (value: string) => void;
  onStepsChange: (value: string) => void;
  onDeviceWornChange: (value: DeviceWornChoice) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onBeginFreshIntent: () => void;
  onRetryRecovery: () => void;
  onClose: () => void;
}) {
  const hasBanners = stepperRecoveryError
    || stepperCreateQueue.length > 0
    || tombstonedStepperCreates.length > 0
    || rejectedStepperCreates.length > 0;

  if (!hasBanners && !open) return null;

  return (
    <div className={styles.stepperDrawerStack}>
      {stepperRecoveryError && (
        <div role="alert" className={styles.cardMeta}>
          <span>{uk ? "Чернетки не перевірені. Створення заблоковано до успішного відновлення." : "Saved drafts could not be checked. Creating is disabled until recovery succeeds."}</span>
          <button className={styles.secondaryButton} type="button" disabled={stepperBusy} onClick={onRetryRecovery}>
            {uk ? "Повторити відновлення" : "Retry draft recovery"}
          </button>
        </div>
      )}
      {stepperCreateQueue.length > 0 && (
        <p className={styles.cardMeta} role="status">
          {uk ? `Збережено незавершених намірів: ${stepperCreateQueue.length}. Вони будуть перевірені послідовно.` : `${stepperCreateQueue.length} saved unresolved intents will be reconciled in order.`}
        </p>
      )}
      {tombstonedStepperCreates.length > 0 && (
        <p className={styles.cardMeta} role="status">
          {uk ? `Є підтверджені видалені наміри зі збереженими чернетками: ${tombstonedStepperCreates.length}.` : `${tombstonedStepperCreates.length} confirmed deleted intents remain archived with their drafts.`}
        </p>
      )}
      {rejectedStepperCreates.length > 0 && (
        <p className={styles.cardMeta} role="status">
          {uk ? `Є відхилені до запису наміри зі збереженими чернетками: ${rejectedStepperCreates.length}. Нове створення потребує окремого підтвердження.` : `${rejectedStepperCreates.length} pre-write rejected intents remain archived with their drafts. A fresh create requires separate confirmation.`}
        </p>
      )}
      {open && (
        <form className={embeddedInModal ? styles.stepperModalForm : `${styles.exerciseRow} ${styles.stepperForm}`} onSubmit={onSubmit}>
          {!embeddedInModal && (
            <div className={styles.exerciseRowHeader}>
              <strong>{editingStepper ? (uk ? "Редагувати запис степера" : "Edit stepper workout") : (uk ? "Нове тренування на степері" : "New stepper workout")}</strong>
              <button className={styles.textButton} type="button" onClick={onClose}>
                {uk ? "Закрити" : "Close"}
              </button>
            </div>
          )}
          <p className={styles.cardMeta}>
            {uk
              ? "Дата, час і тривалість обов’язкові. Кроки — необов’язково: калорії степера BodyCast рахує за кроками й вашою масою."
              : "Date, time, and duration are required. Steps are optional: BodyCast computes the stepper calories from steps and your body mass."}
          </p>
          <div className={`${styles.exerciseFields} ${styles.stepperFields}`}>
            <label className={styles.field}>
              <span>{uk ? "Дата й час · Europe/Bratislava" : "Date and time · Europe/Bratislava"}</span>
              <input
                aria-label={uk ? "Дата й час степера" : "Stepper date and time"}
                type="datetime-local"
                required
                disabled={pendingStepperCreate !== null}
                value={stepperStartAt}
                onChange={(event) => onStartAtChange(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>{uk ? "Тривалість · хвилини" : "Duration · minutes"}</span>
              <input
                aria-label={uk ? "Тривалість степера" : "Stepper duration"}
                type="number"
                min="1"
                max="1440"
                step="1"
                required
                disabled={pendingStepperCreate !== null}
                value={stepperDuration}
                onChange={(event) => onDurationChange(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span>{uk ? "Кроки MS100 · необов’язково" : "MS100 steps · optional"}</span>
              <input
                aria-label={uk ? "Кроки степера" : "Stepper steps"}
                type="number"
                min="0"
                max="2147483647"
                step="1"
                disabled={pendingStepperCreate !== null}
                value={stepperSteps}
                onChange={(event) => onStepsChange(event.target.value)}
              />
            </label>
            <fieldset className={styles.choiceGroup} disabled={pendingStepperCreate !== null}>
              <legend>{uk ? "Чи носив(ла) пристрій, що рахує калорії?" : "Did you wear a device that counts calories?"}</legend>
              <div className={styles.choiceOptions}>
                <label className={styles.choiceOption}>
                  <input
                    type="radio"
                    name="stepper-device-worn"
                    value="yes"
                    required
                    checked={stepperDeviceWorn === "yes"}
                    onChange={() => onDeviceWornChange("yes")}
                  />
                  {" "}{uk ? "Так" : "Yes"}
                </label>
                <label className={styles.choiceOption}>
                  <input
                    type="radio"
                    name="stepper-device-worn"
                    value="no"
                    required
                    checked={stepperDeviceWorn === "no"}
                    onChange={() => onDeviceWornChange("no")}
                  />
                  {" "}{uk ? "Ні" : "No"}
                </label>
              </div>
              <small>
                {uk
                  ? "Якщо так, ці кроки віднімаються від кроків за день (годинник або телефон порахував приблизно 80 % з них). Калорії степера рахує BodyCast."
                  : "If yes, these steps are subtracted from the day's steps (your watch or phone counted roughly 80% of them). BodyCast computes the stepper calories."}
              </small>
            </fieldset>
          </div>
          <div className={styles.rowActions}>
            {!editingStepper && pendingStepperCreate === null && (tombstonedStepperCreates.length > 0 || rejectedStepperCreates.length > 0) ? (
              <button className={styles.primaryButton} type="button" disabled={stepperBusy} onClick={onBeginFreshIntent}>
                {uk ? "Підтвердити новий намір із чернетки" : "Confirm new intent from draft"}
              </button>
            ) : (
              <button className={styles.primaryButton} type="submit" disabled={stepperBusy}>
                {stepperBusy
                  ? (uk ? "Збереження…" : "Saving…")
                  : pendingStepperCreate
                    ? (uk ? "Перевірити / повторити запис" : "Verify / retry save")
                    : (uk ? "Зберегти" : "Save")}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
