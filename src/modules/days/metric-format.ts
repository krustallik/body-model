import { DEFAULT_TIME_ZONE } from "@/model/time-zone";

export function formatMetric(value: number | null, locale = "uk-UA", maximumFractionDigits = 2): string {
  if (value === null || value === 0) return "—";
  const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
  return formatted === "-0" ? "0" : formatted;
}

const UK_UNIT_LABELS: Record<string, string> = {
  kg: "кг",
  kcal: "ккал",
  g: "г",
  cm: "см",
  km: "км",
  "km/h": "км/год",
  min: "хв",
  h: "год",
  bpm: "уд/хв",
  L: "л",
};

/** The unit as the reader's language writes it; `%` and unknown units stay as they are. */
export function unitLabel(unit: string, uk: boolean): string {
  return uk ? UK_UNIT_LABELS[unit] ?? unit : unit;
}

const UNIT_FRACTION_DIGITS: Record<string, number> = {
  "": 0,
  kcal: 0,
  g: 0,
  min: 0,
  bpm: 0,
  "%": 1,
  "km/h": 1,
  kg: 2,
  km: 2,
};

/** How many decimals a unit carries: a tenth of a calorie or of a gram is not a measurement. */
export function unitFractionDigits(unit = ""): number {
  return UNIT_FRACTION_DIGITS[unit] ?? 2;
}

/** `1 923 ккал`, `84,65 кг`, `16,9 %`; `—` when there is no value. */
export function formatWithUnit(value: number | null, unit: string, locale: string, uk: boolean): string {
  const formatted = formatMetric(value, locale, unitFractionDigits(unit));
  if (formatted === "—" || unit.length === 0) return formatted;
  if (unit === "%") return `${formatted}%`;
  return `${formatted} ${unitLabel(unit, uk)}`;
}

/** A calendar date (`YYYY-MM-DD`) in words: `24 груд. 2026 р.`, or `24 груд.` when `short`. */
export function formatCalendarDay(date: string, locale: string, style: "medium" | "short" = "medium"): string {
  const parsed = new Date(`${date}T12:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat(locale, style === "short"
    ? { day: "numeric", month: "short", timeZone: "UTC" }
    : { dateStyle: "medium", timeZone: "UTC" }).format(parsed);
}

export function formatDateTime(value: string | null, locale = "uk-UA"): string {
  if (value === null) return "—";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(new Date(value));
}

/** User-facing duration: `7 год 48 хв` / `7h 48m`, or `—` when null. */
export function formatDurationMinutes(
  totalMinutes: number | null | undefined,
  locale: "uk" | "en" = "uk",
): string {
  if (totalMinutes === null || totalMinutes === undefined || !Number.isFinite(totalMinutes)) {
    return "—";
  }
  const rounded = Math.round(totalMinutes);
  if (rounded <= 0) return "—";
  const hours = Math.floor(rounded / 60);
  const minutes = rounded % 60;
  if (locale === "uk") {
    if (hours === 0) return `${minutes} хв`;
    if (minutes === 0) return `${hours} год`;
    return `${hours} год ${minutes} хв`;
  }
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

/** Compact table duration `7:48` (H:MM), or `—`. */
export function formatDurationClock(totalMinutes: number | null | undefined): string {
  if (totalMinutes === null || totalMinutes === undefined || !Number.isFinite(totalMinutes)) {
    return "—";
  }
  const rounded = Math.round(totalMinutes);
  if (rounded <= 0) return "—";
  const hours = Math.floor(rounded / 60);
  const minutes = rounded % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}
