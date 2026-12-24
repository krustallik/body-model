"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { MODEL_INPUT_LIMITS } from "@/model/constants";
import { deriveInBodyReportValues, type InBodyReportData } from "@/model/body-composition/inbody-report-data";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import type { BodyCompositionReferenceMeasurementDto } from "@/modules/body-composition/reference-measurement.schema";
import { unitLabel } from "@/modules/days/metric-format";
import styles from "./profile.module.css";

const PAGE_SIZE = 4;

type MeasurementForm = {
  measuredOn: string;
  deviceModel: string;
  weightKg: string;
  bodyFatPercent: string;
  fatMassKg: string;
  totalBodyWaterL: string;
  intracellularWaterL: string;
  extracellularWaterL: string;
};

function emptyForm(): MeasurementForm {
  return {
    measuredOn: "", deviceModel: "InBody 580", weightKg: "", bodyFatPercent: "",
    fatMassKg: "", totalBodyWaterL: "", intracellularWaterL: "", extracellularWaterL: "",
  };
}

function numberFromField(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function optionalNumber(value: string): number | undefined {
  return value.trim() ? numberFromField(value) ?? undefined : undefined;
}

function hasValues(value: Record<string, unknown>): boolean {
  return Object.values(value).some((item) => item !== undefined && item !== null
    && (typeof item !== "object" || Object.keys(item as object).length > 0));
}

function reportDataFromForm(form: MeasurementForm): InBodyReportData | null {
  const bodyComposition = {
    totalBodyWaterL: optionalNumber(form.totalBodyWaterL),
    fatMassKg: optionalNumber(form.fatMassKg),
  };
  const water = {
    intracellularWaterL: optionalNumber(form.intracellularWaterL),
    extracellularWaterL: optionalNumber(form.extracellularWaterL),
    segmentalEcwToTbw: {},
  };
  if (!hasValues(bodyComposition) && !hasValues(water)) return null;
  return {
    ...(hasValues(bodyComposition) ? { bodyComposition } : {}),
    ...(hasValues(water) ? { water } : {}),
  } as InBodyReportData;
}

function formatValue(value: number, locale: string, digits = 2): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
}

function forecastReadout(
  measurement: BodyCompositionReferenceMeasurementDto,
  locale: string,
  uk: boolean,
): Array<[string, string]> {
  const data = measurement.reportData;
  const composition = data?.bodyComposition;
  const derived = deriveInBodyReportValues({ ...measurement, reportData: data });
  const entries: Array<[string, number | null | undefined, string]> = [
    [uk ? "Жирова маса" : "Fat mass", derived.fatMassKg, "kg"],
    [uk ? "Загальна вода" : "Total body water", composition?.totalBodyWaterL, uk ? "л" : "L"],
    [uk ? "Внутрішньоклітинна вода" : "Intracellular water", data?.water?.intracellularWaterL, uk ? "л" : "L"],
    [uk ? "Позаклітинна вода" : "Extracellular water", data?.water?.extracellularWaterL, uk ? "л" : "L"],
  ];
  return entries.flatMap(([label, value, unit]) => value === undefined || value === null
    ? [] : [[label, `${formatValue(value, locale)} ${unitLabel(unit, uk)}`]]);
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
  if (body.details?.some(({ path }) => path?.includes("water"))) {
    return uk
      ? "Вода не сходиться: загальна має дорівнювати сумі внутрішньоклітинної та позаклітинної. Перевірте ці числа у звіті."
      : "The water values do not add up: the total must equal intracellular plus extracellular. Check them against the report.";
  }
  if (body.details?.length) {
    return uk ? "Перевірте дату, основні значення та узгодженість показників звіту." : "Check the date, required values, and report consistency.";
  }
  return uk ? `Не вдалося зберегти вимірювання (${status}).` : `Could not save the measurement (${status}).`;
}

export function ProfileBodyCompositionReference({ locale }: { locale: "uk" | "en" }) {
  const uk = locale === "uk";
  const [form, setForm] = useState<MeasurementForm>(emptyForm);
  const [measurements, setMeasurements] = useState<BodyCompositionReferenceMeasurementDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  // Only the saved-measurements list waits for the server; the form stays usable while pages load.
  const [loading, setLoading] = useState(true);
  // The form stays locked until the first load ends, so a draft is never typed against a list that is still arriving. Paging does not lock it.
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const numberLocale = uk ? "uk-UA" : "en-GB";
  const reportData = useMemo(() => reportDataFromForm(form), [form]);
  const weight = numberFromField(form.weightKg);
  const bodyFatPercent = numberFromField(form.bodyFatPercent);
  const derivedFatMass = useMemo(() => {
    if (weight === null || bodyFatPercent === null) return null;
    return deriveInBodyReportValues({ weightKg: weight, bodyFatPercent, reportData }).fatMassKg;
  }, [weight, bodyFatPercent, reportData]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/v1/profile/body-composition-reference-measurements?page=${page}&pageSize=${PAGE_SIZE}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(uk ? "Не вдалося завантажити записи InBody." : "Could not load InBody references.");
        return response.json() as Promise<{ measurements: BodyCompositionReferenceMeasurementDto[]; total: number }>;
      })
      .then((body) => {
        setLoadError(null);
        setMeasurements(body.measurements);
        setTotal(body.total);
        // The last page can disappear (fewer records than before): fall back to the new last page.
        if (body.measurements.length === 0 && body.total > 0 && page > 1) {
          setPage(Math.ceil(body.total / PAGE_SIZE));
          return;
        }
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(caught instanceof Error ? caught.message : (uk ? "Помилка завантаження." : "Loading failed."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) { setLoading(false); setLoadedOnce(true); }
      });
    return () => controller.abort();
  }, [uk, page, reloadKey]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  function goToPage(next: number) {
    setLoading(true);
    setPage(Math.min(Math.max(next, 1), pageCount));
  }

  function updateField<K extends keyof MeasurementForm>(field: K, value: MeasurementForm[K]) {
    setForm((current) => ({ ...current, [field]: value }));
    setError(null);
    setSaved(false);
  }

  function textField(
    label: string,
    value: string,
    onChange: (value: string) => void,
    options: { type?: string; required?: boolean; maxLength?: number; disabled?: boolean } = {},
  ) {
    return (
      <label className={styles.field} key={label}>
        <span>{label}{options.required ? " *" : ""}</span>
        <input
          type={options.type ?? "text"}
          required={options.required}
          maxLength={options.maxLength}
          disabled={options.disabled ?? (saving || !loadedOnce)}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
    );
  }

  function numberField(
    label: string,
    value: string,
    onChange: (value: string) => void,
    unit: string,
    options: { min?: number; max?: number; step?: string; required?: boolean; wholeNumber?: boolean } = {},
  ) {
    return (
      <label className={styles.field} key={label}>
        <span>{label}{options.required ? " *" : ""}</span>
        <div className={styles.unitInput}>
          <input
            type="number"
            inputMode="decimal"
            min={options.min ?? 0}
            max={options.max}
            step={options.wholeNumber ? "1" : options.step ?? "0.001"}
            required={options.required}
            disabled={saving || !loadedOnce}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          {unit && <span>{unitLabel(unit, uk)}</span>}
        </div>
      </label>
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !loadedOnce) return;
    const weightKg = numberFromField(form.weightKg);
    const bodyFat = numberFromField(form.bodyFatPercent);
    if (!form.measuredOn || form.measuredOn > todayInCalendarTimeZone()) {
      setError(uk ? "Оберіть фактичну дату вимірювання, не пізнішу за сьогодні." : "Choose the actual measurement date, no later than today.");
      return;
    }
    if (weightKg === null || weightKg <= MODEL_INPUT_LIMITS.weightKg.minimumExclusive
        || weightKg > MODEL_INPUT_LIMITS.weightKg.maximumInclusive) {
      setError(uk ? "Введіть вагу в межах підтримуваного діапазону." : "Enter a weight within the supported range.");
      return;
    }
    if (bodyFat === null || bodyFat < 0 || bodyFat > 100) {
      setError(uk ? "Введіть відсоток жиру від 0 до 100." : "Enter a body-fat percentage from 0 to 100.");
      return;
    }
    if (!form.deviceModel.trim()) {
      setError(uk ? "Вкажіть модель приладу зі звіту." : "Enter the device model shown on the report.");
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
          reportData,
        }),
        cache: "no-store",
      });
      const body = await response.json() as {
        measurement?: BodyCompositionReferenceMeasurementDto;
        error?: string;
        details?: Array<{ path?: Array<string | number>; message?: string }>;
      };
      if (!response.ok || !body.measurement) throw new Error(measurementError(response.status, body, uk));
      // The list is newest first, so the new report may land on any page: reload from the first page.
      setLoading(true);
      setPage(1);
      setReloadKey((key) => key + 1);
      setForm(emptyForm());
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
        <div><p className={styles.eyebrow}>InBody · INBODY</p><h2 id="inbody-reference-title">{uk ? "Вимірювання складу тіла" : "Body-composition measurements"}</h2></div>
        <p>{uk ? "Датовані звіти вашого профілю" : "Dated reports owned by your profile"}</p>
      </div>

      <div className={styles.referenceBody}>
        <p className={styles.referenceHint}>
          {uk
            ? "Введіть лише значення, що використовуються прогнозом: вага й жирова маса задають опорний склад тіла, а вода з InBody калібрує прогноз води. Інші показники звіту не впливають на поточну модель."
            : "Enter only values used by forecasts: weight and fat mass anchor body composition, while InBody water values calibrate water projections. Other report metrics do not affect the current model."}
        </p>

        <form className={styles.referenceForm} onSubmit={(event) => void handleSubmit(event)}>
          <fieldset className={styles.referenceGroup}>
            <legend>{uk ? "Звіт і склад тіла" : "Report and body composition"}</legend>
            <div className={styles.formGrid}>
              {textField(uk ? "Дата вимірювання" : "Measurement date", form.measuredOn, (value) => updateField("measuredOn", value), { type: "date", required: true })}
              {textField(uk ? "Модель приладу" : "Device model", form.deviceModel, (value) => updateField("deviceModel", value), { required: true, maxLength: 80 })}
              {numberField(uk ? "Вага зі звіту" : "Report weight", form.weightKg, (value) => updateField("weightKg", value), "kg", { min: 0.001, max: MODEL_INPUT_LIMITS.weightKg.maximumInclusive, required: true })}
              {numberField(uk ? "Відсоток жиру зі звіту" : "Report body-fat percentage", form.bodyFatPercent, (value) => updateField("bodyFatPercent", value), "%", { min: 0, max: 100, required: true })}
              {numberField(uk ? "Жирова маса зі звіту · необов’язково" : "Report fat mass · optional", form.fatMassKg, (value) => updateField("fatMassKg", value), "kg", { max: 300 })}
            </div>
          </fieldset>

          <fieldset className={styles.referenceGroup}>
            <legend>{uk ? "Вода для прогнозу" : "Water values for forecasts"}</legend>
            <div className={styles.formGrid}>
              {numberField(uk ? "Загальна вода" : "Total body water", form.totalBodyWaterL, (value) => updateField("totalBodyWaterL", value), uk ? "л" : "L", { max: 250 })}
              {numberField(uk ? "Внутрішньоклітинна вода" : "Intracellular water", form.intracellularWaterL, (value) => updateField("intracellularWaterL", value), uk ? "л" : "L", { max: 200 })}
              {numberField(uk ? "Позаклітинна вода" : "Extracellular water", form.extracellularWaterL, (value) => updateField("extracellularWaterL", value), uk ? "л" : "L", { max: 100 })}
            </div>
          </fieldset>

          {derivedFatMass !== null && <div className={styles.referenceDerived} aria-live="polite">
            <p className={styles.referenceDerivedTitle}>{uk ? "Опорна жирова маса" : "Fat-mass reference"}</p>
            <dl><div><dt>{reportData?.bodyComposition?.fatMassKg === undefined ? (uk ? "Обчислено з ваги й відсотка жиру" : "Calculated from weight and body-fat percentage") : (uk ? "Зі звіту InBody" : "From InBody report")}</dt><dd>{formatValue(derivedFatMass, numberLocale)} kg</dd></div></dl>
          </div>}

          <div className={`${styles.actions} ${styles.referenceActions}`}>
            <button type="submit" disabled={saving || !loadedOnce}>{saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти звіт InBody" : "Save InBody report")}</button>
            <div className={styles.referenceStatus} aria-live="polite">
              {saved && <p className={styles.success} role="status">{uk ? "Звіт InBody збережено." : "InBody report saved."}</p>}
              {error && <p className={styles.error} role="alert">{error}</p>}
            </div>
          </div>
        </form>

        <section className={styles.referenceHistory} aria-labelledby="inbody-history-title">
          <h3 id="inbody-history-title">{uk ? "Збережені вимірювання" : "Saved measurements"}{total > 0 && <span className={styles.referenceCount}> · {total}</span>}</h3>
          {loading ? <p className={styles.referenceEmpty} role="status">{uk ? "Завантаження вимірювань…" : "Loading measurements…"}</p>
            : loadError ? <p className={styles.error} role="alert">{loadError}</p>
              : measurements.length === 0 ? <p className={styles.referenceEmpty}>{uk ? "Поки немає збережених вимірювань." : "No saved measurements yet."}</p>
                : <ul className={styles.referenceList}>{measurements.map((measurement) => {
                  const readout = forecastReadout(measurement, numberLocale, uk);
                  return <li key={measurement.id}>
                    <div className={styles.referenceListHeading}><strong>{measurement.measuredOn}</strong><span>{measurement.deviceModel}</span></div>
                    <dl>
                      <div><dt>{uk ? "Вага" : "Weight"}</dt><dd>{formatValue(measurement.weightKg, numberLocale)} kg</dd></div>
                      <div><dt>{uk ? "Відсоток жиру" : "Body fat"}</dt><dd>{formatValue(measurement.bodyFatPercent, numberLocale)}%</dd></div>
                      {readout.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                    </dl>
                    <small>{uk ? `Джерело: ${measurement.deviceModel}` : `Source: ${measurement.deviceModel}`}</small>
                  </li>;
                })}</ul>}
          {total > PAGE_SIZE && (
            <nav className={styles.referencePager} aria-label={uk ? "Сторінки вимірювань" : "Measurement pages"}>
              <button type="button" onClick={() => goToPage(page - 1)} disabled={page <= 1 || loading}>{uk ? "‹ Новіші" : "‹ Newer"}</button>
              <span aria-live="polite">{uk ? `Сторінка ${page} з ${pageCount}` : `Page ${page} of ${pageCount}`}</span>
              <button type="button" onClick={() => goToPage(page + 1)} disabled={page >= pageCount || loading}>{uk ? "Старіші ›" : "Older ›"}</button>
            </nav>
          )}
        </section>
      </div>
    </section>
  );
}
