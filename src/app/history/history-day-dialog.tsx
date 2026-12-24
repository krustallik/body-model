"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { DashboardDatePicker } from "@/components/dashboard/dashboard-date-picker";
import { useI18n } from "@/i18n/i18n-provider";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { formatCalendarDay } from "@/modules/days/metric-format";
import type { DailyMetricDto, DailyMetricField } from "@/modules/days/day.types";
import styles from "./history.module.css";

export type HistoryFormValues = Record<DailyMetricField, string> & { date: string };

export type HistoryMetricFieldDef = {
  key: DailyMetricField;
  label: string;
  shortLabel: string;
  placeholder?: string;
};

type HistoryDayDialogProps = {
  initialDate: string;
  fields: HistoryMetricFieldDef[];
  allFields: HistoryMetricFieldDef[];
  showTrainingEntry?: boolean;
  localizedMetricLabel: (key: DailyMetricField, uk: boolean) => string;
  readResponseError: (response: Response, uk?: boolean) => Promise<string>;
  onClose: () => void;
  onSaved: (savedDay: DailyMetricDto) => Promise<void> | void;
  onDeleted?: (deletedDate: string) => Promise<void> | void;
};

const FOOD_FIELDS: ReadonlySet<DailyMetricField> = new Set(["caloriesKcal", "proteinG", "fatG", "carbsG"]);

function hasFood(day: DailyMetricDto | null): boolean {
  return day !== null && [...FOOD_FIELDS].some((key) => day[key] !== null);
}

function valuesFromDay(date: string, day: DailyMetricDto | null, allFields: HistoryMetricFieldDef[]): HistoryFormValues {
  return Object.fromEntries([
    ["date", date],
    ...allFields.map(({ key }) => [key, day && day[key] !== null ? String(day[key]) : ""]),
  ]) as HistoryFormValues;
}

export function HistoryDayDialog({
  initialDate,
  fields,
  allFields,
  showTrainingEntry = true,
  localizedMetricLabel,
  readResponseError,
  onClose,
  onSaved,
  onDeleted,
}: HistoryDayDialogProps) {
  const { locale, intlLocale } = useI18n();
  const uk = locale === "uk";
  const today = todayInCalendarTimeZone();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const dayLabel = formatCalendarDay(selectedDate, intlLocale);
  const [existingRecord, setExistingRecord] = useState(false);
  const [loadingDay, setLoadingDay] = useState(true);
  // Food belongs to the diary. Here it can only be corrected, on a day whose numbers came from the phone.
  const [phoneFood, setPhoneFood] = useState(false);
  const [values, setValues] = useState<HistoryFormValues>(() => valuesFromDay(initialDate, null, allFields));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const query = new URLSearchParams({
      from: selectedDate,
      to: selectedDate,
      limit: "1",
      includeTrainingDays: "false",
    });

    fetch(`/api/v1/days?${query}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readResponseError(response, uk));
        const body = await response.json() as { days?: DailyMetricDto[] };
        const found = (body.days ?? []).find((item) => item.date === selectedDate && item.hasHealthRecord !== false) ?? null;
        if (!active) return;
        setExistingRecord(found !== null);
        setPhoneFood(hasFood(found));
        setValues(valuesFromDay(selectedDate, found, allFields));
        setFormError(null);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setExistingRecord(false);
        setPhoneFood(false);
        setValues(valuesFromDay(selectedDate, null, allFields));
        setFormError(error instanceof Error ? error.message : (uk ? "Не вдалося завантажити показники за цей день." : "Could not load metrics for this day."));
      })
      .finally(() => {
        if (active) setLoadingDay(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [allFields, readResponseError, selectedDate, uk]);

  function handleDateSelect(nextDate: string) {
    if (nextDate === selectedDate) return;
    setLoadingDay(true);
    setFormError(null);
    setSelectedDate(nextDate);
  }

  const shownFields = phoneFood ? fields : fields.filter(({ key }) => !FOOD_FIELDS.has(key));
  const diaryLink = !loadingDay && !phoneFood && shownFields.length < fields.length;

  function setValue(key: keyof HistoryFormValues, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (shownFields.length === 0) return;
    setSaving(true);
    setFormError(null);

    // Send only the currently enabled fields so hidden switched-off metrics are preserved untouched in the DB.
    const metrics = Object.fromEntries(
      shownFields.map(({ key }) => [key, values[key].trim() || null]),
    );
    const isCreate = !existingRecord;
    const response = await fetch(
      isCreate ? "/api/v1/days" : `/api/v1/days/${encodeURIComponent(selectedDate)}`,
      {
        method: isCreate ? "POST" : "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(isCreate ? { date: selectedDate, ...metrics } : { ...metrics }),
      },
    );

    if (!response.ok) {
      setFormError(await readResponseError(response, uk));
      setSaving(false);
      return;
    }

    const body = await response.json() as { day?: DailyMetricDto };
    if (!body.day) {
      setFormError(uk ? "Запис збережено, але сервер не повернув його для оновлення історії." : "Saved, but the server did not return the day to refresh History.");
      setSaving(false);
      return;
    }
    await onSaved(body.day);
  }

  async function handleDelete() {
    if (!existingRecord) return;
    if (!window.confirm(uk ? `Видалити запис за ${dayLabel}?` : `Delete the record for ${dayLabel}?`)) return;
    setDeleting(true);
    setFormError(null);
    try {
      const response = await fetch(`/api/v1/days/${encodeURIComponent(selectedDate)}`, { method: "DELETE" });
      if (!response.ok) {
        setFormError(await readResponseError(response, uk));
        setDeleting(false);
        return;
      }
      await onDeleted?.(selectedDate);
    } catch {
      setFormError(uk ? "Не вдалося видалити запис. Перевірте з’єднання та спробуйте ще раз." : "Could not delete the record. Check your connection and try again.");
      setDeleting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      onCancel={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onClose={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <div className={styles.dialogHeader}>
          <div>
            <p className={styles.eyebrow}>{existingRecord ? (uk ? "Ручне виправлення" : "Manual correction") : (uk ? "Новий запис" : "New record")}</p>
            <h2>{uk ? `Редагувати ${dayLabel}` : `Edit ${dayLabel}`}</h2>
          </div>
          <div className={styles.dialogHeaderRight}>
            <DashboardDatePicker
              selectedDate={selectedDate}
              todayDate={today}
              intlLocale={intlLocale}
              uk={uk}
              onSelectDate={handleDateSelect}
            />
            <button className={styles.closeButton} type="button" aria-label={uk ? "Закрити" : "Close"} onClick={onClose}>×</button>
          </div>
        </div>

        {formError && <div className={styles.formError} role="alert">{formError}</div>}

        <div className={styles.formGrid} data-loading={loadingDay ? "true" : undefined}>
          {shownFields.map(({ key, placeholder }) => (
            <label className={styles.field} key={key}>
              <span>{localizedMetricLabel(key, uk)}</span>
              <input
                type="text"
                inputMode={key === "steps" ? "numeric" : "decimal"}
                value={values[key]}
                disabled={loadingDay || saving || deleting}
                placeholder={loadingDay ? "…" : (placeholder ?? (uk ? "Необов’язково" : "Optional"))}
                onChange={(event) => setValue(key, event.target.value)}
              />
            </label>
          ))}
        </div>

        {diaryLink && (
          <p className={styles.formHint}>
            {uk ? "Їжу записуйте у щоденнику: " : "Log food in the diary: "}
            <a href={`/calorie-diary?date=${encodeURIComponent(selectedDate)}`}>{uk ? "відкрити цей день" : "open this day"}</a>
          </p>
        )}
        {phoneFood && shownFields.some(({ key }) => FOOD_FIELDS.has(key)) && (
          <p className={styles.formHint}>{uk ? "Калорії та БЖВ цього дня надійшли з телефона. Тут їх можна виправити." : "This day’s calories and macros came from the phone. You can correct them here."}</p>
        )}

        {showTrainingEntry && (
          <section className={styles.workoutEditor} aria-labelledby="manual-training-title">
            <div className={styles.workoutEditorHeader}>
              <div>
                <strong id="manual-training-title">{uk ? "Запис тренування" : "Training entry"}</strong>
                <p>{uk ? "Збережеться лише вибрана дата; невідомі час і тривалість не вигадуються." : "Only the selected date is stored; unknown time and duration are not inferred."}</p>
              </div>
            </div>
            <div className={styles.dialogActions}>
              <a className={styles.secondaryButton} href={`/training/manual-retrospective?date=${encodeURIComponent(selectedDate)}&mode=program`}>
                {uk ? "Записати за програмою" : "Record by program"}
              </a>
              <a className={styles.secondaryButton} href={`/training/manual-retrospective?date=${encodeURIComponent(selectedDate)}&mode=none`}>
                {uk ? "Записати без програми" : "Record without a program"}
              </a>
            </div>
          </section>
        )}

        <p className={styles.formHint}>
          {fields.length === 0
            ? (uk ? "Усі редаговані метрики вимкнено в налаштуваннях профілю." : "All editable metric fields are turned off in Profile settings.")
            : (uk ? "Порожнє поле або 0 означає, що запису немає." : "An empty field or 0 means no record.")}
        </p>
        <div className={styles.dialogActions}>
          {existingRecord && (
            <button
              className={styles.deleteOutlineButton}
              type="button"
              onClick={() => void handleDelete()}
              disabled={loadingDay || saving || deleting}
            >
              {deleting ? (uk ? "Видалення…" : "Deleting…") : (uk ? "Видалити день" : "Delete day")}
            </button>
          )}
          <div className={styles.dialogActionGroup}>
            <button className={styles.secondaryButton} type="button" onClick={onClose} disabled={saving || deleting}>{uk ? "Скасувати" : "Cancel"}</button>
            <button className={styles.primaryButton} type="submit" disabled={loadingDay || saving || deleting || shownFields.length === 0}>
              {saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти день" : "Save day")}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
