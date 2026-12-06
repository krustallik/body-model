"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { MODEL_INPUT_LIMITS } from "@/model/constants";
import { deriveInBodyReportValues, type InBodyReportData } from "@/model/body-composition/inbody-report-data";
import { todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import type { BodyCompositionReferenceMeasurementDto } from "@/modules/body-composition/reference-measurement.schema";
import styles from "./profile.module.css";

const segments = ["rightArm", "leftArm", "trunk", "rightLeg", "leftLeg"] as const;
const frequencies = [5, 50, 250, 500] as const;
type Segment = (typeof segments)[number];
type SegmentForm = Record<Segment, string>;
type SegmentGroup = "leanMass" | "leanPercent" | "fatMass" | "fatPercent" | "ecwRatio" | "phaseAngle";
type ProfileReferenceContext = { heightCm: number | null; sex: string | null; dateOfBirth: string | null } | null;

type MeasurementForm = {
  measuredOn: string;
  reportTime: string;
  deviceModel: string;
  weightKg: string;
  bodyFatPercent: string;
  fatMassKg: string;
  fatFreeMassKg: string;
  bodyCellMassKg: string;
  bmi: string;
  reportHeightCm: string;
  reportAgeYears: string;
  reportSex: "" | "male" | "female";
  totalBodyWaterL: string;
  intracellularWaterL: string;
  extracellularWaterL: string;
  ecwToTbw: string;
  proteinKg: string;
  mineralsKg: string;
  softLeanMassKg: string;
  skeletalMuscleMassKg: string;
  boneMineralContentKg: string;
  visceralFatAreaCm2: string;
  bmrKcalPerDay: string;
  smiKgPerM2: string;
  waistHipRatio: string;
  obesityDegreePercent: string;
  inBodyScore: string;
  targetWeightKg: string;
  weightControlKg: string;
  fatControlKg: string;
  muscleControlKg: string;
  bodyBalanceAssessment: string;
  wholeBodyPhaseAngle: string;
  segmental: Record<SegmentGroup, SegmentForm>;
  impedanceReadings: Record<string, string>;
};

function emptySegments(): SegmentForm {
  return { rightArm: "", leftArm: "", trunk: "", rightLeg: "", leftLeg: "" };
}

function emptyForm(): MeasurementForm {
  return {
    measuredOn: "", reportTime: "", deviceModel: "InBody 580", weightKg: "", bodyFatPercent: "",
    fatMassKg: "", fatFreeMassKg: "", bodyCellMassKg: "", bmi: "",
    reportHeightCm: "", reportAgeYears: "", reportSex: "", totalBodyWaterL: "",
    intracellularWaterL: "", extracellularWaterL: "", ecwToTbw: "", proteinKg: "", mineralsKg: "",
    softLeanMassKg: "", skeletalMuscleMassKg: "", boneMineralContentKg: "", visceralFatAreaCm2: "",
    bmrKcalPerDay: "", smiKgPerM2: "", waistHipRatio: "", obesityDegreePercent: "", inBodyScore: "",
    targetWeightKg: "", weightControlKg: "", fatControlKg: "", muscleControlKg: "",
    bodyBalanceAssessment: "", wholeBodyPhaseAngle: "",
    segmental: {
      leanMass: emptySegments(), leanPercent: emptySegments(), fatMass: emptySegments(),
      fatPercent: emptySegments(), ecwRatio: emptySegments(), phaseAngle: emptySegments(),
    },
    impedanceReadings: {},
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

function segmentValues(values: SegmentForm): Partial<Record<Segment, number>> {
  return Object.fromEntries(segments.flatMap((segment) => {
    const value = optionalNumber(values[segment]);
    return value === undefined ? [] : [[segment, value]];
  })) as Partial<Record<Segment, number>>;
}

function hasValues(value: Record<string, unknown>): boolean {
  return Object.values(value).some((item) => item !== undefined && item !== null
    && (typeof item !== "object" || Object.keys(item as object).length > 0));
}

function reportDataFromForm(form: MeasurementForm): InBodyReportData | null {
  const data: Record<string, unknown> = {};
  const demographics = {
    heightCm: optionalNumber(form.reportHeightCm),
    ageYears: optionalNumber(form.reportAgeYears),
    sex: form.reportSex || undefined,
  };
  if (hasValues(demographics)) data.demographics = demographics;

  const bodyComposition = {
    totalBodyWaterL: optionalNumber(form.totalBodyWaterL),
    fatMassKg: optionalNumber(form.fatMassKg),
    fatFreeMassKg: optionalNumber(form.fatFreeMassKg),
    bodyCellMassKg: optionalNumber(form.bodyCellMassKg),
    bmi: optionalNumber(form.bmi),
    proteinKg: optionalNumber(form.proteinKg),
    mineralsKg: optionalNumber(form.mineralsKg),
    softLeanMassKg: optionalNumber(form.softLeanMassKg),
    skeletalMuscleMassKg: optionalNumber(form.skeletalMuscleMassKg),
    boneMineralContentKg: optionalNumber(form.boneMineralContentKg),
    visceralFatAreaCm2: optionalNumber(form.visceralFatAreaCm2),
  };
  if (hasValues(bodyComposition)) data.bodyComposition = bodyComposition;

  const water = {
    intracellularWaterL: optionalNumber(form.intracellularWaterL),
    extracellularWaterL: optionalNumber(form.extracellularWaterL),
    ecwToTbw: optionalNumber(form.ecwToTbw),
    segmentalEcwToTbw: segmentValues(form.segmental.ecwRatio),
  };
  if (hasValues(water) || hasValues(water.segmentalEcwToTbw)) data.water = water;

  const segmentalLean = {
    massKg: segmentValues(form.segmental.leanMass),
    referencePercent: segmentValues(form.segmental.leanPercent),
  };
  if (hasValues(segmentalLean.massKg) || hasValues(segmentalLean.referencePercent)) data.segmentalLean = segmentalLean;
  const segmentalFat = {
    massKg: segmentValues(form.segmental.fatMass),
    referencePercent: segmentValues(form.segmental.fatPercent),
  };
  if (hasValues(segmentalFat.massKg) || hasValues(segmentalFat.referencePercent)) data.segmentalFat = segmentalFat;

  const phases = {
    wholeBody: optionalNumber(form.wholeBodyPhaseAngle),
    segments: segmentValues(form.segmental.phaseAngle),
  };
  if (phases.wholeBody !== undefined || hasValues(phases.segments)) data.phaseAngleDegrees = phases;

  const metrics = {
    bmrKcalPerDay: optionalNumber(form.bmrKcalPerDay),
    smiKgPerM2: optionalNumber(form.smiKgPerM2),
    waistHipRatio: optionalNumber(form.waistHipRatio),
    obesityDegreePercent: optionalNumber(form.obesityDegreePercent),
    inBodyScore: optionalNumber(form.inBodyScore),
    targetWeightKg: optionalNumber(form.targetWeightKg),
    weightControlKg: optionalNumber(form.weightControlKg),
    fatControlKg: optionalNumber(form.fatControlKg),
    muscleControlKg: optionalNumber(form.muscleControlKg),
    bodyBalanceAssessment: form.bodyBalanceAssessment.trim() || undefined,
  };
  if (hasValues(metrics)) data.metrics = metrics;

  const impedanceReadings = Object.entries(form.impedanceReadings).flatMap(([key, text]) => {
    const impedanceOhms = optionalNumber(text);
    if (impedanceOhms === undefined) return [];
    const [frequency, segment] = key.split(":");
    return [{ frequencyKHz: Number(frequency), segment, impedanceOhms }];
  });
  if (impedanceReadings.length > 0) data.impedanceReadings = impedanceReadings;
  if (form.reportTime.trim()) data.reportTime = form.reportTime.trim();
  return hasValues(data) ? data as InBodyReportData : null;
}

function ageAtDate(dateOfBirth: string | null, onDate: string): number | null {
  if (!dateOfBirth || !/^\d{4}-\d{2}-\d{2}$/.test(onDate)) return null;
  const [birthYear, birthMonth, birthDay] = dateOfBirth.split("-").map(Number);
  const [year, month, day] = onDate.split("-").map(Number);
  if (!birthYear || !birthMonth || !birthDay || !year || !month || !day) return null;
  return year - birthYear - (month < birthMonth || (month === birthMonth && day < birthDay) ? 1 : 0);
}

function formatValue(value: number, locale: string, digits = 2): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
}

function segmentLabel(segment: Segment, uk: boolean): string {
  const labels: Record<Segment, readonly [string, string]> = {
    rightArm: ["Права рука", "Right arm"], leftArm: ["Ліва рука", "Left arm"],
    trunk: ["Тулуб", "Trunk"], rightLeg: ["Права нога", "Right leg"], leftLeg: ["Ліва нога", "Left leg"],
  };
  return labels[segment][uk ? 0 : 1];
}

function readoutGroups(
  measurement: BodyCompositionReferenceMeasurementDto,
  profileHeightCm: number | null,
  locale: string,
  uk: boolean,
): Array<{ title: string; entries: Array<[string, string]> }> {
  const data = measurement.reportData;
  const derived = deriveInBodyReportValues({ ...measurement, profileHeightCm, reportData: data });
  const groups: Array<{ title: string; entries: Array<[string, string]> }> = [];
  const addGroup = (title: string, entries: Array<[string, string | null | undefined]>) => {
    const filtered = entries.filter((entry): entry is [string, string] => Boolean(entry[1]));
    if (filtered.length) groups.push({ title, entries: filtered });
  };
  const numberEntry = (label: string, value: number | null | undefined, unit: string, digits = 2): [string, string | undefined] =>
    [label, value === null || value === undefined ? undefined : `${formatValue(value, locale, digits)} ${unit}`.trim()];
  const demographics = data?.demographics;
  addGroup(uk ? "Дані у звіті" : "Report details", [
    numberEntry(uk ? "Зріст у звіті" : "Report height", demographics?.heightCm, "cm"),
    numberEntry(uk ? "Вік у звіті" : "Report age", demographics?.ageYears, uk ? "років" : "years", 0),
    [uk ? "Стать у звіті" : "Report sex", demographics?.sex === "male" ? (uk ? "Чоловіча" : "Male")
      : demographics?.sex === "female" ? (uk ? "Жіноча" : "Female") : undefined],
    [uk ? "Час звіту" : "Report time", data?.reportTime ?? undefined],
  ]);
  const composition = data?.bodyComposition;
  addGroup(uk ? "Склад тіла · зі звіту" : "Body composition · report", [
    numberEntry(uk ? "Загальна вода" : "Total body water", composition?.totalBodyWaterL, "L"),
    numberEntry(uk ? "Відсоток загальної води · обчислено" : "Total body water · derived", derived.totalBodyWaterPercent, "%"),
    numberEntry(uk ? "Внутрішньоклітинна вода" : "Intracellular water", data?.water?.intracellularWaterL, "L"),
    numberEntry(uk ? "Позаклітинна вода" : "Extracellular water", data?.water?.extracellularWaterL, "L"),
    numberEntry(uk ? "ECW/TBW · зі звіту" : "ECW/TBW · report", derived.reportedEcwToTbw, "", 3),
    numberEntry(uk ? "ECW/TBW · обчислено" : "ECW/TBW · derived", derived.ecwToTbw, "", 3),
    numberEntry(uk ? "Білок" : "Protein", composition?.proteinKg, "kg"),
    numberEntry(uk ? "Мінерали" : "Minerals", composition?.mineralsKg, "kg"),
    numberEntry(uk ? "Мінерали кісток" : "Bone mineral content", composition?.boneMineralContentKg, "kg"),
    numberEntry(uk ? "М’яка безжирова маса" : "Soft lean mass", composition?.softLeanMassKg, "kg"),
    numberEntry(uk ? "Скелетна м’язова маса" : "Skeletal muscle mass", composition?.skeletalMuscleMassKg, "kg"),
    numberEntry(composition?.fatMassKg === undefined ? (uk ? "Жирова маса · обчислено" : "Fat mass · derived") : (uk ? "Жирова маса · зі звіту" : "Fat mass · report"), derived.fatMassKg, "kg"),
    ...(composition?.fatMassKg === undefined ? [] : [numberEntry(uk ? "Жирова маса з відсотка · перевірка" : "Fat mass from percentage · check", derived.calculatedFatMassKg, "kg")]),
    numberEntry(composition?.fatFreeMassKg === undefined ? (uk ? "Безжирова маса · обчислено" : "Fat-free mass · derived") : (uk ? "Безжирова маса · зі звіту" : "Fat-free mass · report"), derived.fatFreeMassKg, "kg"),
    numberEntry(uk ? "Вісцеральна жирова площа" : "Visceral fat area", composition?.visceralFatAreaCm2, "cm²"),
    numberEntry(composition?.bmi === undefined ? (uk ? "BMI · обчислено" : "BMI · derived") : (uk ? "BMI · зі звіту" : "BMI · report"), derived.bmi, "", 1),
    ...(composition?.bmi === undefined ? [] : [numberEntry(uk ? "BMI з ваги та зросту · перевірка" : "BMI from weight and height · check", derived.calculatedBmi, "", 1)]),
    numberEntry(data?.metrics?.smiKgPerM2 === undefined ? (uk ? "SMI · обчислено" : "SMI · derived") : (uk ? "SMI · зі звіту" : "SMI · report"), derived.smiKgPerM2, "kg/m²", 1),
    numberEntry(composition?.bodyCellMassKg === undefined ? (uk ? "Клітинна маса · ICW + білок · обчислено" : "Body cell mass · ICW + protein · derived") : (uk ? "Клітинна маса · зі звіту" : "Body cell mass · report"), derived.bodyCellMassKg, "kg"),
    ...(composition?.bodyCellMassKg === undefined ? [] : [numberEntry(uk ? "Клітинна маса · ICW + білок · перевірка" : "Body cell mass · ICW + protein · check", derived.calculatedBodyCellMassKg, "kg")]),
  ]);
  for (const [groupKey, title, massUnit, percentUnit] of [
    ["segmentalLean", uk ? "Сегментна безжирова маса" : "Segmental lean mass", "kg", "%"],
    ["segmentalFat", uk ? "Сегментна жирова маса" : "Segmental fat mass", "kg", "%"],
  ] as const) {
    const group = data?.[groupKey];
    addGroup(title, segments.flatMap((segment) => [
      numberEntry(`${segmentLabel(segment, uk)} · ${massUnit}`, group?.massKg[segment], massUnit),
      numberEntry(`${segmentLabel(segment, uk)} · ${uk ? "від еталона" : "reference"}`, group?.referencePercent[segment], percentUnit, 1),
    ]));
  }
  addGroup(uk ? "Водний баланс за сегментами · зі звіту" : "Segmental water balance · report", segments.map((segment) =>
    numberEntry(segmentLabel(segment, uk), data?.water?.segmentalEcwToTbw[segment], "ECW/TBW", 3)));
  addGroup(uk ? "Фазовий кут · зі звіту" : "Phase angle · report", [
    numberEntry(uk ? "Усе тіло" : "Whole body", data?.phaseAngleDegrees?.wholeBody, "°"),
    ...segments.map((segment) => numberEntry(segmentLabel(segment, uk), data?.phaseAngleDegrees?.segments[segment], "°")),
  ]);
  const metrics = data?.metrics;
  addGroup(uk ? "Інші показники · зі звіту" : "Other report metrics", [
    numberEntry(uk ? "Базальний метаболізм" : "Basal metabolic rate", metrics?.bmrKcalPerDay, "kcal/day", 0),
    numberEntry("SMI", metrics?.smiKgPerM2, "kg/m²", 1),
    numberEntry(uk ? "Талія/стегна" : "Waist/hip ratio", metrics?.waistHipRatio, "", 2),
    numberEntry(uk ? "Ступінь ожиріння" : "Obesity degree", metrics?.obesityDegreePercent, "%", 1),
    numberEntry(uk ? "Оцінка InBody" : "InBody score", metrics?.inBodyScore, "/100", 0),
    numberEntry(uk ? "Цільова вага" : "Target weight", metrics?.targetWeightKg, "kg"),
    numberEntry(uk ? "Контроль ваги" : "Weight control", metrics?.weightControlKg, "kg"),
    numberEntry(uk ? "Контроль жиру" : "Fat control", metrics?.fatControlKg, "kg"),
    numberEntry(uk ? "Контроль м’язів" : "Muscle control", metrics?.muscleControlKg, "kg"),
    [uk ? "Баланс тіла" : "Body balance", metrics?.bodyBalanceAssessment ?? undefined],
  ]);
  addGroup(uk ? "Імпеданс · зі звіту" : "Impedance · report", (data?.impedanceReadings ?? []).map((reading) => [
    `${reading.frequencyKHz} kHz · ${segmentLabel(reading.segment, uk)}`,
    `${formatValue(reading.impedanceOhms, locale, 1)} Ω`,
  ]));
  return groups;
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
    return uk ? "Перевірте дату, основні значення та узгодженість показників звіту." : "Check the date, required values, and report consistency.";
  }
  return uk ? `Не вдалося зберегти вимірювання (${status}).` : `Could not save the measurement (${status}).`;
}

export function ProfileBodyCompositionReference({
  locale,
  profile,
}: {
  locale: "uk" | "en";
  profile: ProfileReferenceContext;
}) {
  const uk = locale === "uk";
  const [form, setForm] = useState<MeasurementForm>(emptyForm);
  const [measurements, setMeasurements] = useState<BodyCompositionReferenceMeasurementDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const numberLocale = uk ? "uk-UA" : "en-GB";
  const reportData = useMemo(() => reportDataFromForm(form), [form]);
  const weight = numberFromField(form.weightKg);
  const bodyFatPercent = numberFromField(form.bodyFatPercent);
  const derived = useMemo(() => weight === null || bodyFatPercent === null
    ? null
    : deriveInBodyReportValues({ weightKg: weight, bodyFatPercent, reportData, profileHeightCm: profile?.heightCm }),
  [weight, bodyFatPercent, reportData, profile?.heightCm]);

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

  function updateField<K extends Exclude<keyof MeasurementForm, "segmental" | "impedanceReadings">>(field: K, value: MeasurementForm[K]) {
    setForm((current) => ({ ...current, [field]: value }));
    setError(null);
    setSaved(false);
  }

  function updateSegment(field: SegmentGroup, segment: Segment, value: string) {
    setForm((current) => ({
      ...current,
      segmental: { ...current.segmental, [field]: { ...current.segmental[field], [segment]: value } },
    }));
    setError(null);
    setSaved(false);
  }

  function updateImpedance(frequency: number, segment: Segment, value: string) {
    const key = `${frequency}:${segment}`;
    setForm((current) => ({ ...current, impedanceReadings: { ...current.impedanceReadings, [key]: value } }));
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
          disabled={options.disabled ?? (loading || saving)}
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
            disabled={loading || saving}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          {unit && <span>{unit}</span>}
        </div>
      </label>
    );
  }

  function segmentGroup(title: string, field: SegmentGroup, unit: string) {
    return (
      <fieldset className={styles.referenceGroup} key={field}>
        <legend>{title}</legend>
        <div className={styles.referenceSegmentGrid}>
          {segments.map((segment) => numberField(
            segmentLabel(segment, uk),
            form.segmental[field][segment],
            (value) => updateSegment(field, segment, value),
            unit,
            { min: 0, max: field.endsWith("Percent") || field === "ecwRatio" ? 500 : 300 },
          ))}
        </div>
      </fieldset>
    );
  }

  const profileAge = ageAtDate(profile?.dateOfBirth ?? null, form.measuredOn);
  const demographicWarnings = [
    reportData?.demographics?.heightCm !== undefined && profile?.heightCm !== null && profile?.heightCm !== undefined
      && Math.abs(reportData.demographics.heightCm - profile.heightCm) > 0.1
      ? (uk ? "Зріст у звіті відрізняється від профілю." : "Report height differs from the profile.") : null,
    reportData?.demographics?.sex && profile?.sex && reportData.demographics.sex !== profile.sex
      ? (uk ? "Стать у звіті відрізняється від профілю." : "Report sex differs from the profile.") : null,
    reportData?.demographics?.ageYears !== undefined && profileAge !== null && reportData.demographics.ageYears !== profileAge
      ? (uk ? "Вік у звіті відрізняється від віку профілю на дату вимірювання." : "Report age differs from the profile age on the measurement date.") : null,
  ].filter((warning): warning is string => warning !== null);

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
      setMeasurements((current) => [...current.filter((item) => item.id !== body.measurement!.id), body.measurement!]
        .sort((left, right) => left.measuredOn.localeCompare(right.measuredOn)
          || left.enteredAt.localeCompare(right.enteredAt)
          || left.id - right.id));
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
            ? "Збережіть показники звіту окремо від щоденних вимірювань. Вага та відсоток жиру використовуються як опорні значення прогнозу; ECW калібрує позаклітинну воду. Інші показники звіту не підміняють змінні моделі."
            : "Report values are stored separately from daily observations. Weight and body-fat percentage anchor forecasts; ECW calibrates extracellular fluid. Other report values do not substitute for model variables."}
        </p>

        <form className={styles.referenceForm} onSubmit={(event) => void handleSubmit(event)}>
          <fieldset className={styles.referenceGroup}>
            <legend>{uk ? "Дата й основні показники" : "Date and core measurements"}</legend>
            <div className={styles.formGrid}>
              {textField(uk ? "Дата вимірювання" : "Measurement date", form.measuredOn, (value) => updateField("measuredOn", value), { type: "date", required: true })}
              {textField(uk ? "Час у звіті" : "Report time", form.reportTime, (value) => updateField("reportTime", value), { type: "time" })}
              {textField(uk ? "Модель приладу" : "Device model", form.deviceModel, (value) => updateField("deviceModel", value), { required: true, maxLength: 80 })}
              {numberField(uk ? "Вага зі звіту" : "Report weight", form.weightKg, (value) => updateField("weightKg", value), "kg", { min: 0.001, max: MODEL_INPUT_LIMITS.weightKg.maximumInclusive, required: true })}
              {numberField(uk ? "Відсоток жиру зі звіту" : "Report body-fat percentage", form.bodyFatPercent, (value) => updateField("bodyFatPercent", value), "%", { min: 0, max: 100, required: true })}
            </div>
          </fieldset>

          <fieldset className={styles.referenceGroup}>
            <legend>{uk ? "Звірка профільних даних" : "Profile cross-check"}</legend>
            <p className={styles.referenceHint}>
              {uk ? "Зріст, вік і стать із профілю залишаються незмінними. За потреби внесіть лише значення, надруковані у звіті, щоб порівняти їх." : "Height, age, and sex in the profile remain unchanged. Enter only values printed on the report to compare them."}
            </p>
            <div className={styles.formGrid}>
              {numberField(uk ? "Зріст у звіті" : "Report height", form.reportHeightCm, (value) => updateField("reportHeightCm", value), "cm", { min: 1, max: 250 })}
              {numberField(uk ? "Вік у звіті" : "Report age", form.reportAgeYears, (value) => updateField("reportAgeYears", value), uk ? "років" : "years", { min: 3, max: 120, wholeNumber: true })}
              <label className={styles.field}>
                <span>{uk ? "Стать у звіті" : "Report sex"}</span>
                <select disabled={loading || saving} value={form.reportSex} onChange={(event) => updateField("reportSex", event.target.value as MeasurementForm["reportSex"])}>
                  <option value="">—</option><option value="male">{uk ? "Чоловіча" : "Male"}</option><option value="female">{uk ? "Жіноча" : "Female"}</option>
                </select>
              </label>
            </div>
            {profile && <p className={styles.referenceProfileNote}>
              {uk ? "Профіль" : "Profile"}: {profile.heightCm === null ? "—" : `${formatValue(profile.heightCm, numberLocale)} cm`}; {profileAge === null ? "—" : `${profileAge} ${uk ? "років" : "years"}`}; {profile.sex ?? "—"}. {uk ? "Профіль не змінюється цим записом." : "This report does not change the profile."}
            </p>}
            {demographicWarnings.length > 0 && <p className={styles.referenceWarning} role="status">{demographicWarnings.join(" ")} {uk ? "Перевірте звіт; дані профілю не перезаписані." : "Check the report; profile data has not been overwritten."}</p>}
          </fieldset>

          {derived && <div className={styles.referenceDerived} aria-live="polite">
            <p className={styles.referenceDerivedTitle}>{uk ? "Значення звіту й обчислення" : "Report values and calculations"}</p>
            <dl>
              <div><dt>{reportData?.bodyComposition?.fatMassKg === undefined ? (uk ? "Маса жиру · обчислено" : "Fat mass · derived") : (uk ? "Маса жиру · зі звіту" : "Fat mass · report")}</dt><dd>{formatValue(derived.fatMassKg, numberLocale)} kg</dd></div>
              <div><dt>{reportData?.bodyComposition?.fatFreeMassKg === undefined ? (uk ? "Безжирова маса · обчислено" : "Fat-free mass · derived") : (uk ? "Безжирова маса · зі звіту" : "Fat-free mass · report")}</dt><dd>{formatValue(derived.fatFreeMassKg, numberLocale)} kg</dd></div>
              {derived.totalBodyWaterPercent !== null && <div><dt>{uk ? "Загальна вода / вага" : "Total water / weight"}</dt><dd>{formatValue(derived.totalBodyWaterPercent, numberLocale)}%</dd></div>}
              {derived.ecwToTbw !== null && <div><dt>ECW/TBW</dt><dd>{formatValue(derived.ecwToTbw, numberLocale, 3)}</dd></div>}
              {derived.reportedEcwToTbw !== null && <div><dt>{uk ? "ECW/TBW · зі звіту" : "ECW/TBW · report"}</dt><dd>{formatValue(derived.reportedEcwToTbw, numberLocale, 3)}</dd></div>}
              {derived.bmi !== null && <div><dt>BMI {reportData?.bodyComposition?.bmi !== undefined
                ? (uk ? "· зі звіту" : "· InBody report")
                : derived.bmiHeightSource === "report"
                  ? (uk ? "· обчислено за зростом зі звіту" : "· calculated using report height")
                  : (uk ? "· обчислено за зростом профілю" : "· calculated using profile height")}</dt><dd>{formatValue(derived.bmi, numberLocale, 1)}</dd></div>}
              {derived.bodyCellMassKg !== null && <div><dt>{reportData?.bodyComposition?.bodyCellMassKg !== undefined
                ? (uk ? "Клітинна маса · зі звіту" : "Body cell mass · InBody report")
                : (uk ? "Клітинна маса · ICW + білок · обчислено" : "Body cell mass · calculated from ICW + protein")}</dt><dd>{formatValue(derived.bodyCellMassKg, numberLocale)} kg</dd></div>}
              {derived.smiKgPerM2 !== null && <div><dt>{uk ? "SMI · зі звіту" : "SMI · InBody report"}</dt><dd>{formatValue(derived.smiKgPerM2, numberLocale, 1)} kg/m²</dd></div>}
            </dl>
          </div>}

          <details className={styles.referenceDetails} open>
            <summary>{uk ? "Склад тіла й вода" : "Body composition and water"}</summary>
            <div className={styles.referenceGroupsGrid}>
              <fieldset className={styles.referenceGroup}><legend>{uk ? "Склад тіла · зі звіту" : "Body composition · report"}</legend><div className={styles.formGrid}>
                {numberField(uk ? "Загальна вода" : "Total body water", form.totalBodyWaterL, (value) => updateField("totalBodyWaterL", value), "L", { max: 250 })}
                {numberField(uk ? "Внутрішньоклітинна вода" : "Intracellular water", form.intracellularWaterL, (value) => updateField("intracellularWaterL", value), "L", { max: 200 })}
                {numberField(uk ? "Позаклітинна вода" : "Extracellular water" , form.extracellularWaterL, (value) => updateField("extracellularWaterL", value), "L", { max: 100 })}
                {numberField(uk ? "ECW/TBW усього тіла" : "Whole-body ECW/TBW", form.ecwToTbw, (value) => updateField("ecwToTbw", value), "", { min: 0, max: 1, step: "0.001" })}
                {numberField(uk ? "Жирова маса" : "Fat mass", form.fatMassKg, (value) => updateField("fatMassKg", value), "kg", { max: 300 })}
                {numberField(uk ? "Безжирова маса" : "Fat-free mass", form.fatFreeMassKg, (value) => updateField("fatFreeMassKg", value), "kg", { max: 300 })}
                {numberField("BMI", form.bmi, (value) => updateField("bmi", value), "kg/m²", { max: 150 })}
                {numberField(uk ? "Клітинна маса тіла" : "Body cell mass", form.bodyCellMassKg, (value) => updateField("bodyCellMassKg", value), "kg", { max: 300 })}
                {numberField(uk ? "Білок" : "Protein", form.proteinKg, (value) => updateField("proteinKg", value), "kg", { max: 100 })}
                {numberField(uk ? "Загальні мінерали" : "Total minerals", form.mineralsKg, (value) => updateField("mineralsKg", value), "kg", { max: 30 })}
                {numberField(uk ? "Мінеральна маса кісток" : "Bone mineral content", form.boneMineralContentKg, (value) => updateField("boneMineralContentKg", value), "kg", { max: 30 })}
                {numberField(uk ? "М’яка безжирова маса" : "Soft lean mass", form.softLeanMassKg, (value) => updateField("softLeanMassKg", value), "kg", { max: 300 })}
                {numberField(uk ? "Скелетна м’язова маса" : "Skeletal muscle mass", form.skeletalMuscleMassKg, (value) => updateField("skeletalMuscleMassKg", value), "kg", { max: 200 })}
                {numberField(uk ? "Вісцеральна жирова площа" : "Visceral fat area", form.visceralFatAreaCm2, (value) => updateField("visceralFatAreaCm2", value), "cm²", { max: 1_000 })}
              </div></fieldset>
              <fieldset className={styles.referenceGroup}><legend>ECW/TBW</legend><div className={styles.formGrid}>
                {segments.map((segment) => numberField(segmentLabel(segment, uk), form.segmental.ecwRatio[segment], (value) => updateSegment("ecwRatio", segment, value), "", { min: 0, max: 1, step: "0.001" }))}
              </div></fieldset>
            </div>
          </details>

          <details className={styles.referenceDetails}>
            <summary>{uk ? "Сегментні показники та фазовий кут" : "Segmental values and phase angle"}</summary>
            {segmentGroup(uk ? "Безжирова маса · кг" : "Lean mass · kg", "leanMass", "kg")}
            {segmentGroup(uk ? "Безжирова маса · % від еталона" : "Lean mass · % of reference", "leanPercent", "%")}
            {segmentGroup(uk ? "Жирова маса · кг" : "Fat mass · kg", "fatMass", "kg")}
            {segmentGroup(uk ? "Жирова маса · % від еталона" : "Fat mass · % of reference", "fatPercent", "%")}
            {numberField(uk ? "Фазовий кут усього тіла" : "Whole-body phase angle", form.wholeBodyPhaseAngle, (value) => updateField("wholeBodyPhaseAngle", value), "°", { min: 0, max: 30 })}
            {segmentGroup(uk ? "Сегментний фазовий кут · °" : "Segmental phase angle · °", "phaseAngle", "°")}
          </details>

          <details className={styles.referenceDetails}>
            <summary>{uk ? "Інші показники звіту" : "Other report metrics"}</summary>
            <div className={styles.formGrid}>
              {numberField("BMR", form.bmrKcalPerDay, (value) => updateField("bmrKcalPerDay", value), "kcal/day", { min: 1, max: 10_000 })}
              {numberField("SMI", form.smiKgPerM2, (value) => updateField("smiKgPerM2", value), "kg/m²", { min: 0.001, max: 100 })}
              {numberField("WHR", form.waistHipRatio, (value) => updateField("waistHipRatio", value), "", { min: 0.001, max: 3 })}
              {numberField(uk ? "Ступінь ожиріння" : "Obesity degree", form.obesityDegreePercent, (value) => updateField("obesityDegreePercent", value), "%", { min: 0.001, max: 500 })}
              {numberField(uk ? "Оцінка InBody" : "InBody score", form.inBodyScore, (value) => updateField("inBodyScore", value), "/100", { min: 0, max: 100, wholeNumber: true })}
              {numberField(uk ? "Цільова вага" : "Target weight", form.targetWeightKg, (value) => updateField("targetWeightKg", value), "kg", { min: 0.001, max: 300 })}
              {numberField(uk ? "Контроль ваги" : "Weight control", form.weightControlKg, (value) => updateField("weightControlKg", value), "kg", { min: -300, max: 300 })}
              {numberField(uk ? "Контроль жиру" : "Fat control", form.fatControlKg, (value) => updateField("fatControlKg", value), "kg", { min: -300, max: 300 })}
              {numberField(uk ? "Контроль м’язів" : "Muscle control", form.muscleControlKg, (value) => updateField("muscleControlKg", value), "kg", { min: -300, max: 300 })}
              {textField(uk ? "Оцінка балансу тіла" : "Body balance assessment", form.bodyBalanceAssessment, (value) => updateField("bodyBalanceAssessment", value), { maxLength: 100 })}
            </div>
          </details>

          <details className={styles.referenceDetails}>
            <summary>{uk ? "Числові значення імпедансу, якщо надруковані у звіті" : "Numeric impedance readings, if printed on the report"}</summary>
            <p className={styles.referenceHint}>{uk ? "Для InBody 580 доступні частоти 5, 50, 250 і 500 kHz на п’яти сегментах. Не зчитуйте приблизні значення з графіка; залиште поля порожні, якщо таблиці чисел немає." : "The InBody 580 uses 5, 50, 250, and 500 kHz across five segments. Do not estimate values from a plotted graph; leave these fields empty when no numeric table is provided."}</p>
            {frequencies.map((frequency) => <fieldset className={styles.referenceGroup} key={frequency}><legend>{frequency} kHz · Ω</legend><div className={styles.formGrid}>
              {segments.map((segment) => numberField(segmentLabel(segment, uk), form.impedanceReadings[`${frequency}:${segment}`] ?? "", (value) => updateImpedance(frequency, segment, value), "Ω", { min: 0.001, max: 10_000 }))}
            </div></fieldset>)}
          </details>

          <div className={`${styles.actions} ${styles.referenceActions}`}>
            <button type="submit" disabled={loading || saving}>{saving ? (uk ? "Збереження…" : "Saving…") : (uk ? "Зберегти звіт InBody" : "Save InBody report")}</button>
            <div className={styles.referenceStatus} aria-live="polite">
              {saved && <p className={styles.success} role="status">{uk ? "Звіт InBody збережено." : "InBody report saved."}</p>}
              {error && <p className={styles.error} role="alert">{error}</p>}
            </div>
          </div>
        </form>

        <section className={styles.referenceHistory} aria-labelledby="inbody-history-title">
          <h3 id="inbody-history-title">{uk ? "Збережені вимірювання" : "Saved measurements"}</h3>
          {loading ? <p className={styles.referenceEmpty} role="status">{uk ? "Завантаження вимірювань…" : "Loading measurements…"}</p>
            : loadError ? <p className={styles.error} role="alert">{loadError}</p>
              : measurements.length === 0 ? <p className={styles.referenceEmpty}>{uk ? "Поки немає збережених вимірювань." : "No saved measurements yet."}</p>
                : <ul className={styles.referenceList}>{measurements.map((measurement) => {
                  const detailGroups = readoutGroups(measurement, profile?.heightCm ?? null, numberLocale, uk);
                  return <li key={measurement.id}>
                    <div className={styles.referenceListHeading}><strong>{measurement.measuredOn}{measurement.reportData?.reportTime ? ` · ${measurement.reportData.reportTime}` : ""}</strong><span>{measurement.deviceModel}</span></div>
                    <dl>
                      <div><dt>{uk ? "Вага · зі звіту" : "Weight · report"}</dt><dd>{formatValue(measurement.weightKg, numberLocale)} kg</dd></div>
                      <div><dt>{uk ? "Відсоток жиру · зі звіту" : "Body fat · report"}</dt><dd>{formatValue(measurement.bodyFatPercent, numberLocale)}%</dd></div>
                    </dl>
                    {detailGroups.length > 0 && <details className={styles.referenceDetails}><summary>{uk ? "Усі збережені показники звіту" : "All saved report values"}</summary><div className={styles.referenceReportGroups}>{detailGroups.map((group) => <section className={styles.referenceReportGroup} key={group.title}><h4>{group.title}</h4><dl>{group.entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>)}</div></details>}
                    <small>{uk ? `Джерело: ${measurement.deviceModel}` : `Source: ${measurement.deviceModel}`}</small>
                  </li>;
                })}</ul>}
        </section>
      </div>
    </section>
  );
}
