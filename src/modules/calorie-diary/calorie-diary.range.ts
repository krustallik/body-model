import { DEFAULT_TIME_ZONE } from "@/model/time-zone";
import type { DiaryEntryDto, DiaryTotals } from "./calorie-diary.schema";
import { diaryTotals, nutrients } from "./calorie-diary.totals";
import { MEAL_SLOTS, type MealSlot } from "./meal-slots";
import type { Unit } from "./units";

// Diary days are calendar days in the diary time zone; a stored entry already carries its day.
export const DIARY_TIMEZONE = DEFAULT_TIME_ZONE;
export const AGENT_DIARY_MAX_DAYS = 366;

const DAY_MS = 86_400_000;

/** Calendar days from `from` to `to`, both inclusive, as YYYY-MM-DD. Date arithmetic is in UTC on calendar strings only. */
export function calendarDays(from: string, to: string): string[] {
  const days: string[] = [];
  const end = Date.parse(`${to}T00:00:00.000Z`);
  for (let time = Date.parse(`${from}T00:00:00.000Z`); time <= end; time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
}

/** Number of calendar days from `from` to `to`, both inclusive. */
export function inclusiveDayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS) + 1;
}

// The entry fields an agent reads. Per-100 nutrition, barcodes and internal identifiers stay in the app.
export type AgentDiaryEntry = {
  id: number;
  name: string;
  brand: string | null;
  mealSlot: MealSlot;
  amount: number;
  unit: Unit;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  quick: boolean;
  aiAssisted: boolean;
  portionLabel: string | null;
  portionCount: number | null;
};

export type AgentDiaryDay = {
  date: string;
  // A day without entries has no data: its totals are null, never zero.
  hasData: boolean;
  entries: AgentDiaryEntry[];
  totals: DiaryTotals | null;
  // Only the meal slots that have entries on this day are present; a slot without entries is missing, not zero.
  bySlot: Partial<Record<MealSlot, DiaryTotals>>;
};

export type AgentDiaryRange = {
  from: string;
  to: string;
  timezone: string;
  days: AgentDiaryDay[];
  summary: {
    daysWithData: number;
    daysWithoutData: number;
    // Averages over the logged days only; a nutrient unknown on a logged day is left out of its own average.
    averagePerLoggedDay: DiaryTotals;
  };
};

function agentEntry(entry: DiaryEntryDto): AgentDiaryEntry {
  return {
    id: entry.id, name: entry.name, brand: entry.brand, mealSlot: entry.mealSlot, amount: entry.amount, unit: entry.unit,
    caloriesKcal: entry.caloriesKcal, proteinG: entry.proteinG, fatG: entry.fatG, carbsG: entry.carbsG,
    quick: entry.quick, aiAssisted: entry.aiAssisted, portionLabel: entry.portionLabel, portionCount: entry.portionCount,
  };
}

/** Groups the entries of a range by their diary day and gives every day of the range a row, logged or not. */
export function buildDiaryRange(input: { from: string; to: string; entries: DiaryEntryDto[] }): AgentDiaryRange {
  const byDate = new Map<string, DiaryEntryDto[]>();
  for (const entry of input.entries) {
    const list = byDate.get(entry.date);
    if (list) list.push(entry);
    else byDate.set(entry.date, [entry]);
  }
  const days: AgentDiaryDay[] = calendarDays(input.from, input.to).map((date) => {
    const dayEntries = byDate.get(date) ?? [];
    if (dayEntries.length === 0) return { date, hasData: false, entries: [], totals: null, bySlot: {} };
    const bySlot: Partial<Record<MealSlot, DiaryTotals>> = {};
    for (const slot of MEAL_SLOTS) {
      const slotEntries = dayEntries.filter((entry) => entry.mealSlot === slot);
      if (slotEntries.length > 0) bySlot[slot] = diaryTotals(slotEntries);
    }
    return { date, hasData: true, entries: dayEntries.map(agentEntry), totals: diaryTotals(dayEntries), bySlot };
  });
  const logged = days.filter((day) => day.hasData);
  const averagePerLoggedDay = Object.fromEntries(nutrients.map((key) => {
    const known = logged.flatMap((day) => (day.totals && day.totals[key] !== null ? [day.totals[key] as number] : []));
    return [key, known.length === 0 ? null : Math.round((known.reduce((sum, value) => sum + value, 0) / known.length) * 10) / 10];
  })) as DiaryTotals;
  return {
    from: input.from,
    to: input.to,
    timezone: DIARY_TIMEZONE,
    days,
    summary: { daysWithData: logged.length, daysWithoutData: days.length - logged.length, averagePerLoggedDay },
  };
}
