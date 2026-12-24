import type { MatchStatus, ResistanceType } from "@/modules/training/training.constants";
import { bandResistanceMayBeUnspecified, DIARY_COMPLETENESS, MATCH_STATUS, RESISTANCE, SESSION_STATUS } from "@/modules/training/training.constants";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import {
  workoutEnergyProvenanceChip,
  type WorkoutEnergyProvenanceKind,
} from "@/modules/provenance/provenance-presentation";
import { EXERCISE_PICKER_METADATA_BY_STABLE_KEY } from "./exercise-picker-catalog";
import { trainingErrorText } from "./training-error-text";

export function trainingSessionTitle(programName: string | null, uk: boolean): string {
  return programName ?? (uk ? "Вільне тренування" : "Free workout");
}

export function usesCableResistanceEquipment(
  stableKey: string | null | undefined,
  exerciseName?: string | null,
): boolean {
  if (stableKey) {
    const metadata = EXERCISE_PICKER_METADATA_BY_STABLE_KEY[stableKey];
    if (metadata) return metadata.equipment.includes("cable");
    if (/(?:^|_)(?:cable|pulley)(?:_|$)/i.test(stableKey)) return true;
  }
  if (!exerciseName) return false;
  const normalizedName = exerciseName.trim().toLocaleLowerCase("uk-UA");
  const identity = CANONICAL_EXERCISE_IDENTITIES.find((item) =>
    item.displayName.toLocaleLowerCase("uk-UA") === normalizedName);
  if (identity) return usesCableResistanceEquipment(identity.stableKey);
  return /cable|pulley|блок|блоц/i.test(normalizedName);
}

export function resistanceEquipmentLabel(uk: boolean, stableKey?: string | null, exerciseName?: string | null): string {
  return usesCableResistanceEquipment(stableKey, exerciseName)
    ? (uk ? "Блок" : "Cable")
    : (uk ? "Резинки" : "Resistance bands");
}

export function resistanceInputLabel(uk: boolean, stableKey?: string | null, exerciseName?: string | null): string {
  const optional = bandResistanceMayBeUnspecified(stableKey)
    ? (uk ? " (необов’язково)" : " (optional)")
    : "";
  return `${resistanceEquipmentLabel(uk, stableKey, exerciseName)}, ${uk ? "кг" : "kg"}${optional}`;
}

export function unspecifiedBandResistanceLabel(uk: boolean, stableKey?: string | null, exerciseName?: string | null): string {
  const equipment = resistanceEquipmentLabel(uk, stableKey, exerciseName);
  return `${equipment} · ${uk ? "опір не вказано" : "resistance not recorded"}`;
}

export function resistanceLoadValueLabel(value: number, uk: boolean, stableKey?: string | null, exerciseName?: string | null): string {
  return `${resistanceEquipmentLabel(uk, stableKey, exerciseName)} · ${value} ${uk ? "кг" : "kg"}`;
}

export function resistanceRequiredMessage(uk: boolean, stableKey?: string | null, exerciseName?: string | null): string {
  if (uk) return usesCableResistanceEquipment(stableKey, exerciseName)
    ? "Вкажіть опір блока (кг)."
    : "Вкажіть значення резинок (кг).";
  return usesCableResistanceEquipment(stableKey, exerciseName)
    ? "Enter cable resistance (kg)."
    : "Enter resistance band value (kg).";
}

export function resistanceLabel(type: ResistanceType, uk: boolean, stableKey?: string | null, exerciseName?: string | null): string {
  if (type === RESISTANCE.EXTERNAL_WEIGHT) return uk ? "Зовнішня вага" : "External weight";
  if (type === RESISTANCE.RESISTANCE_BAND) return resistanceEquipmentLabel(uk, stableKey, exerciseName);
  if (type === RESISTANCE.ASSISTANCE) return uk ? "Допомога" : "Assistance";
  return uk ? "Власна вага" : "Bodyweight";
}

export function formatLoadKg(value: number, intlLocale: string): string {
  const useScientificNotation = value !== 0 && (Math.abs(value) < 0.000001 || Math.abs(value) >= 1e21);
  return new Intl.NumberFormat(intlLocale, {
    maximumSignificantDigits: 21,
    ...(useScientificNotation ? { notation: "scientific" as const } : {}),
    useGrouping: false,
  }).format(value);
}

export function sessionStatusLabel(status: string, uk: boolean): string {
  switch (status) {
    case SESSION_STATUS.ACTIVE: return uk ? "Триває" : "In progress";
    case SESSION_STATUS.COMPLETED: return uk ? "Завершено" : "Completed";
    case SESSION_STATUS.CANCELLED: return uk ? "Скасовано" : "Cancelled";
    default: return status;
  }
}

export function matchStatusLabel(status: MatchStatus, uk: boolean): string {
  switch (status) {
    case MATCH_STATUS.PENDING:
      return uk ? "Очікує Garmin" : "Pending Garmin";
    case MATCH_STATUS.MATCHED:
      return uk ? "Зіставлено" : "Matched";
    case MATCH_STATUS.AMBIGUOUS:
      return uk ? "Неоднозначно" : "Ambiguous";
    case MATCH_STATUS.UNMATCHED:
      return uk ? "Без зіставлення" : "Unmatched";
    default:
      return status;
  }
}

/** CSS module class key for match-status badges (BodyCast secondary chips). */
export function matchStatusBadgeTone(
  status: MatchStatus,
): "ok" | "warn" | "muted" | "neutral" | "info" | "danger" {
  switch (status) {
    case MATCH_STATUS.MATCHED:
      return "ok";
    case MATCH_STATUS.AMBIGUOUS:
      return "warn";
    case MATCH_STATUS.PENDING:
      return "info";
    case MATCH_STATUS.UNMATCHED:
      return "warn";
    default:
      return "muted";
  }
}

export function diaryCompletenessBadgeTone(
  value: (typeof DIARY_COMPLETENESS)[keyof typeof DIARY_COMPLETENESS],
): "neutral" | "muted" | "warn" | "ok" {
  switch (value) {
    case DIARY_COMPLETENESS.NO_DIARY:
      return "warn";
    case DIARY_COMPLETENESS.DIARY_EMPTY:
      return "neutral";
    case DIARY_COMPLETENESS.DIARY_PARTIAL:
      return "warn";
    case DIARY_COMPLETENESS.DIARY_WITH_SETS:
      return "ok";
    default:
      return "muted";
  }
}

export async function readApiError(response: Response, uk: boolean): Promise<string> {
  try {
    const body = await response.json() as { error?: string; message?: string };
    const known = trainingErrorText(body.error, uk);
    // The server writes its messages in English, so a Ukrainian reader gets the text of the code.
    if (uk && known !== null) return known;
    if (typeof body.message === "string" && body.message.trim()) return body.message;
    if (known !== null) return known;
    if (typeof body.error === "string" && body.error.trim()) return `${uk ? "Помилка" : "Error"} ${response.status} (${body.error})`;
  } catch {
    // ignore parse failures
  }
  return uk ? `Помилка ${response.status}` : `Error ${response.status}`;
}

/** Names the stepper workout that already takes this time, or null for another refusal. */
export async function stepperOverlapMessage(response: Response, uk: boolean, intlLocale: string): Promise<string | null> {
  const body = await response.clone().json().catch(() => null) as { error?: string; startAt?: string; endAt?: string } | null;
  if (body?.error !== "stepper_time_overlap") return null;
  const time = `${formatClock(body.startAt ?? null, intlLocale)}–${formatClock(body.endAt ?? null, intlLocale)}`;
  return uk
    ? `На цей час уже записано степер: ${time}. Змініть час або відредагуйте той запис, інакше калорії порахуються двічі.`
    : `A stepper workout already takes this time: ${time}. Change the time or edit that entry, or the calories count twice.`;
}

/** Null start means a RETROSPECTIVE session that never had live web times. */
export function formatDurationMinutes(
  startIso: string | null,
  endIso: string | null,
  intlLocale: string,
  uk: boolean,
): string {
  if (!startIso) return "—";
  if (!endIso) return uk ? "триває" : "in progress";
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const minutes = Math.round(ms / 60_000);
  return `${new Intl.NumberFormat(intlLocale).format(minutes)} ${uk ? "хв" : "min"}`;
}

export function formatElapsedClock(elapsedMs: number): string {
  const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
  const seconds = totalSec % 60;
  const minutes = Math.floor(totalSec / 60) % 60;
  const hours = Math.floor(totalSec / 3600);
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatClock(iso: string | null, intlLocale: string): string {
  if (!iso) return "—";
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return "—";
  return new Intl.DateTimeFormat(intlLocale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(instant);
}

/** Persisted set completion clock: completedAt, else createdAt. Never invents times. */
export function setCompletionTimestampIso(set: {
  completedAt: string | null;
  createdAt: string;
}): string | null {
  const iso = set.completedAt ?? set.createdAt;
  if (!iso) return null;
  if (Number.isNaN(new Date(iso).getTime())) return null;
  return iso;
}

export function formatSetCompletionClock(
  set: { completedAt: string | null; createdAt: string },
  intlLocale: string,
): string {
  return formatClock(setCompletionTimestampIso(set), intlLocale);
}

export function planCompletionTone(percent: number): "complete" | "good" | "low" {
  if (percent >= 100) return "complete";
  if (percent >= 70) return "good";
  return "low";
}

export function planCompletionPillClass(
  percent: number,
  styles: Readonly<Record<string, string>>,
): string {
  const tone = planCompletionTone(percent);
  const toneClass = tone === "complete"
    ? styles.planCompletionComplete
    : tone === "good"
      ? styles.planCompletionGood
      : styles.planCompletionLow;
  return `${styles.planCompletionPill} ${toneClass}`;
}

export function formatDateTime(iso: string | null, intlLocale: string): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat(intlLocale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: DEFAULT_TIME_ZONE,
  }).format(new Date(iso));
}

const KNOWN_ENERGY_SOURCES = new Set<WorkoutEnergyProvenanceKind>([
  "device-estimate",
  "shadow-diary-estimate",
  "bodycast-mechanical-estimate",
  "bodycast-strength-estimate",
  "bodycast-cardio-estimate",
  "bodycast-stepper-mechanical",
  "garmin-fallback",
  "manual-kcal",
  "forecast-scenario-strength-met",
  "unavailable",
]);

/** Human label for selected/canonical energy sources; never invent kcal. */
export function selectedActiveEnergySourceLabel(source: string, uk: boolean): string {
  const kind = KNOWN_ENERGY_SOURCES.has(source as WorkoutEnergyProvenanceKind)
    ? (source as WorkoutEnergyProvenanceKind)
    : undefined;
  if (!kind) return source;
  return workoutEnergyProvenanceChip(1, uk ? "uk" : "en", kind).label;
}

export function formatSelectedActiveEnergyText(input: {
  status?: "current" | "pending" | "unavailable";
  kcal: number | null | undefined;
  source: string | null | undefined;
  fullCoverage: boolean | null | undefined;
  uk: boolean;
  deviceKcalUnused?: number | null;
}): string {
  const { uk } = input;
  if (input.status === "pending") {
    return uk ? "Оновлення розрахунку" : "Calculation updating";
  }
  const kcalText = formatTrainingKcal(input.kcal, uk ? "uk" : "en");
  if (kcalText !== null) {
    const source = selectedActiveEnergySourceLabel(input.source ?? "unavailable", uk);
    const partial = input.fullCoverage === false
      ? (uk ? " · неповне покриття" : " · partial coverage")
      : "";
    return `${kcalText} ${uk ? "активних ккал" : "active kcal"} · ${source}${partial}`;
  }
  const deviceKcalText = formatTrainingKcal(input.deviceKcalUnused, uk ? "uk" : "en");
  if (deviceKcalText !== null) {
    return uk
      ? `Енергію не обрано · ${deviceKcalText} ккал пристрою не використано`
      : `Energy not selected · device ${deviceKcalText} kcal not used`;
  }
  return uk ? "Енергія недоступна" : "Energy unavailable";
}

/** Presentation-only whole-kcal formatting. Null, undefined and invalid values stay unavailable. */
export function formatTrainingKcal(value: number | null | undefined, intlLocale: string): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 0 }).format(value);
}
