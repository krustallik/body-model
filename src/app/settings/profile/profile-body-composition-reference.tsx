"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { MODEL_INPUT_LIMITS } from "@/model/constants";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import type { BodyCompositionReferenceMeasurementDto } from "@/modules/body-composition/reference-measurement.schema";
import styles from "./profile.module.css";

type MeasurementForm = {
  measuredOn: string;
  deviceModel: string;
  weightKg: string;
  bodyFatPercent: string;
};

const emptyForm: MeasurementForm = {
  measuredOn: "",
  deviceModel: "InBody 580",
  weightKg: "",
  bodyFatPercent: "",
};

function isThreeDecimalPlaces(value: number): boolean {
  return Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-7;
}

function numberFromField(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatValue(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

function measurementError(status: number, body: { error?: string; details?: Array<{ path?: Array<string | number>; message?: string }> }, uk: boolean): string {
  if (status === 409 || body.error === "reference_measurement_conflict") {
    return uk
      ? "Для цієї дати й приладу вже є інший запис. Історичні вимірювання не перезаписуються."
      : "A different measurement already exists for this date and device. Saved references are not overwritten.";
  }
  if (status === 403 && body.error === "read_only") {
    return uk ? "У деморежимі вимірювання доступні лише для перегляду." : "Measurements are read-only in demo mode.";
  }
  if (body.details?.length) {
    return uk ? "Перевірте дату, вагу та відсоток жиру." : "Check the date, weight, and body-fat percentage.";
  }
  return uk ? `Не вдалося зберегти вимірювання (${status}).` : `Could not save the measurement (${status}).`;
}

export function ProfileBodyCompositionReference({ locale }: { locale: "uk" | "en" }) {
  const uk = locale === "uk";
  const [form, setForm] = useState<MeasurementForm>(emptyForm);
  const [measurements, setMeasurements] = useState<BodyCompositionReferenceMeasurementDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/profile/body-composition-reference-measurements", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити записи InBody." : "Could not load InBody references.");
        return response.json() as Promise<{ measurements: BodyCompositionReferenceMeasurementDto[] }>;
      })
      .then((body) => setMeasurements(body.measurements))
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(caught instanceof Error ? caught.message : (uk ? "Помилка завантаження." : "Loading failed."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [uk]);

  const weight = numberFromField(form.weightKg);
  const bodyFatPercent = numberFromField(form.bodyFatPercent);
  const derived = useMemo(() => {
    if (weight === null || bodyFatPercent === null || weight <= 0 || bodyFatPercent < 0 || bodyFatPercent > 100) return null;
    const fatMassKg = weight * bodyFatPercent / 100;
    return { fatMassKg, fatFreeMassKg: weight - fatMassKg };
  }, [weight, bodyFatPercent]);

  function updateField(field: keyof MeasurementForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setError(null);
    setSaved(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || loading) return;
    const weightKg = numberFromField(form.weightKg);
    const bodyFat = numberFromField(form.bodyFatPercent);
    if (!form.measuredOn || form.measuredOn > todayInCalendarTimeZone()) {
      setError(uk ? "Оберіть фактичну дату вимірювання, не пізнішу за сьогодні." : "Choose the actual measurement date, no later than today.");
      return;
    }
    if (weightKg === null || weightKg <= MODEL_INPUT_LIMITS.weightKg.minimumExclusive
        || weightKg > MODEL_INPUT_LIMITS.weightKg.maximumInclusive || !isThreeDecimalPlaces(weightKg)) {
      setError(uk ? "Введіть вагу в межах підтримуваного діапазону з точністю до трьох знаків." : "Enter a supported weight with up to three decimal places.");
      return;
    }
    if (bodyFat === null || bodyFat < 0 || bodyFat > 100 || !isThreeDecimalPlaces(bodyFat)) {
      setError(uk ? "Введіть відсоток жиру від 0 до 100 з точністю до трьох знаків." : "Enter a body-fat percentage from 0 to 100 with up to three decimal places.");
      return;
    }
    if (!form.deviceModel.trim()) {
      setError(uk ? "Вкажіть модель приладу з результату." : "Enter the device model shown on the report.");
      return;
    }

    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const response = await fetch("/api/v1/profile/body-composition-reference-measurements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          measuredOn: form.measuredOn,
          source: "INBODY",
          deviceModel: form.deviceModel.trim(),
          protocolNotes: null,
          weightKg,
          bodyFatPercent: bodyFat,
          weightUncertaintyKg: null,
          bodyFatUncertaintyPercentagePoints: null,
          uncertaintyBasis: "unquantified",
        }),
        cache: "no-store",
      });
      const body = await response.json() as {
        measurement?: BodyCompositionReferenceMeasurementDto;
        error?: string;
        details?: Array<{ path?: Array<string | number>; message?: string }>;
      };
      if (!response.ok || !body.measurement) throw new Error(measurementError(response.status, body, uk));
      setMeasurements((current) => [...current.filter((item) => item.id !== body.measurement!.id), body.measurement!]
        .sort((left, right) => left.measuredOn.localeCompare(right.measuredOn)
          || left.enteredAt.localeCompare(right.enteredAt)
          || left.id - right.id));
      setForm(emptyForm);
      setSaved(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : (uk ? "Не вдалося зберегти вимірювання." : "Could not save the measurement."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={`${styles.card} ${styles.referenceCard}`} aria-labelledby="inbody-reference-title">
      <div className={styles.cardHeading}>
        <div>
          <p className={styles.eyebrow}>InBody · INBODY</p>
          <h2 id="inbody-reference-title">{uk ? "Вимірювання складу тіла" : "Body-composition measurements"}</h2>
        </div>
        <p>{uk ? "Окремі датовані записи вашого профілю" : "Dated references owned by your profile"}</p>
      </div>

      <div className={styles.referenceBody}>
        <p className={styles.referenceHint}>
          {uk
            ? "Внесіть значення зі звіту InBody. Вага й відсоток жиру — показники звіту; масу жиру та безжирову масу обчислено з них. Запис зберігається окремо й не змінює щоденні сирі вимірювання."
            : "Enter values from the InBody report. Weight and body-fat percentage are report values; fat mass and fat-free mass are derived from them. The reference is stored separately and does not change daily raw measurements."}
        </p>
        <p className={styles.referenceUncertainty}>
          {uk
            ? "У звіті не вказано стандартне відхилення похибки; невизначеність збережено як кількісно не встановлену."
            : "The report does not provide a standard deviation for measurement error; uncertainty is recorded as unquantified."}
        </p>

        <form className={styles.referenceForm} onSubmit={(event) => void handleSubmit(event)}>
          <label className={styles.field}>
            <span>{uk ? "Дата вимірювання *" : "Measurement date *"}</span>
            <input type="date" required max={todayInCalendarTimeZone()} disabled={loading || saving} value={form.measuredOn} onChange={(event) => updateField("measuredOn", event.target.value)} />
          </label>
          <label className={styles.field}>
            <span>{uk ? "Модель приладу *" : "Device model *"}</span>
            <input type="text" required maxLength={80} disabled={loading || saving} value={form.deviceModel} onChange={(event) => updateField("deviceModel", event.target.value)} />
          </label>
          <label className={styles.field}>
            <span>{uk ? "Вага зі звіту, кг *" : "Report weight, kg *"}</span>
            <input
              type="number"
              inputMode="decimal"
              min={MODEL_INPUT_LIMITS.weightKg.minimumExclusive + 0.001}
              max={MODEL_INPUT_LIMITS.weightKg.maximumInclusive}
              step="0.001"
              required
              disabled={loading || saving}
              value={form.weightKg}
              onChange={(event) => updateField("weightKg", event.target.value)}
            />
          </label>
          <label className={styles.field}>
            <span>{uk ? "Відсоток жиру зі звіту, % *" : "Report body-fat percentage, % *"}</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              max="100"
              step="0.001"
              required
              disabled={loading || saving}
              value={form.bodyFatPercent}
              onChange={(event) => updateField("bodyFatPercent", event.target.value)}
            />
          </label>

          <div className={styles.referenceDerived} aria-live="polite" aria-label={uk ? "Похідні значення" : "Derived values"}>
            <p className={styles.referenceDerivedTitle}>{uk ? "Обчислено з показників звіту" : "Calculated from report values"}</p>
            {derived ? (
              <dl>
                <div><dt>{uk ? "Маса жиру" : "Fat mass"}</dt><dd>{formatValue(derived.fatMassKg, uk ? "uk-UA" : "en-GB")} kg</dd></div>
                <div><dt>{uk ? "Безжирова маса" : "Fat-free mass"}</dt><dd>{formatValue(derived.fatFreeMassKg, uk ? "uk-UA" : "en-GB")} kg</dd></div>
              </dl>
            ) : <p className={styles.referenceEmpty}>{uk ? "Введіть вагу та відсоток жиру, щоб побачити похідні значення." : "Enter weight and body-fat percentage to see derived values."}</p>}
          </div>

          <div className={`${styles.actions} ${styles.referenceActions}`}>
            <button type="submit" disabled={loading || saving}>{saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти вимірювання" : "Save measurement")}</button>
            <div className={styles.referenceStatus} aria-live="polite">
              {saved && <p className={styles.success} role="status">{uk ? "Вимірювання збережено." : "Measurement saved."}</p>}
              {error && <p className={styles.error} role="alert">{error}</p>}
            </div>
          </div>
        </form>

        <section className={styles.referenceHistory} aria-labelledby="inbody-history-title">
          <h3 id="inbody-history-title">{uk ? "Збережені вимірювання" : "Saved measurements"}</h3>
          {loading ? <p className={styles.referenceEmpty} role="status">{uk ? "Завантаження вимірювань…" : "Loading measurements…"}</p>
            : loadError ? <p className={styles.error} role="alert">{loadError}</p>
              : measurements.length === 0 ? <p className={styles.referenceEmpty}>{uk ? "Поки немає збережених вимірювань." : "No saved measurements yet."}</p>
                : (
                  <ul className={styles.referenceList}>
                    {measurements.map((measurement) => {
                      const fatMassKg = measurement.weightKg * measurement.bodyFatPercent / 100;
                      return (
                        <li key={measurement.id}>
                          <div className={styles.referenceListHeading}>
                            <strong>{measurement.measuredOn}</strong>
                            <span>{measurement.deviceModel}</span>
                          </div>
                          <dl>
                            <div><dt>{uk ? "Вага · зі звіту" : "Weight · report"}</dt><dd>{formatValue(measurement.weightKg, uk ? "uk-UA" : "en-GB")} kg</dd></div>
                            <div><dt>{uk ? "Жир · зі звіту" : "Body fat · report"}</dt><dd>{formatValue(measurement.bodyFatPercent, uk ? "uk-UA" : "en-GB")}%</dd></div>
                            <div><dt>{uk ? "Маса жиру · похідна" : "Fat mass · derived"}</dt><dd>{formatValue(fatMassKg, uk ? "uk-UA" : "en-GB")} kg</dd></div>
                            <div><dt>{uk ? "Безжирова маса · похідна" : "Fat-free mass · derived"}</dt><dd>{formatValue(measurement.weightKg - fatMassKg, uk ? "uk-UA" : "en-GB")} kg</dd></div>
                          </dl>
                          <small>{uk ? "Похибка кількісно не встановлена · джерело InBody" : "Uncertainty unquantified · source: InBody"}</small>
                        </li>
                      );
                    })}
                  </ul>
                )}
        </section>
      </div>
    </section>
  );
}
