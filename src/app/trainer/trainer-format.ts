// Text helpers of the trainer area. Pure: the current day is a parameter.
import { countWord, daysWord, workoutsWord } from "@/i18n/count-word";

export { countWord, daysWord, workoutsWord };

const DAY_MS = 86_400_000;
const utc = (date: string) => new Date(`${date}T12:00:00Z`);

/** "сьогодні", "вчора", "3 дні тому"; a day more than a week back is a date. */
export function relativeDay(date: string, today: string, uk: boolean): string {
  const ago = Math.round((utc(today).getTime() - utc(date).getTime()) / DAY_MS);
  if (ago === 0) return uk ? "сьогодні" : "today";
  if (ago === 1) return uk ? "вчора" : "yesterday";
  if (ago > 1 && ago <= 7) return uk ? `${ago} ${daysWord(ago, true)} тому` : `${ago} days ago`;
  return dayText(date, uk);
}

export function dayText(date: string, uk: boolean, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long" }): string {
  return new Intl.DateTimeFormat(uk ? "uk-UA" : "en-GB", { ...options, timeZone: "UTC" }).format(utc(date));
}

/** A known number, or a dash for an unknown one. Unknown is never shown as zero. */
export function numberText(value: number | null, uk: boolean, digits = 0): string {
  return value === null ? "—" : new Intl.NumberFormat(uk ? "uk-UA" : "en-GB", { maximumFractionDigits: digits }).format(value);
}

/** Monday of the week that holds the date. */
export function weekStart(date: string): string {
  const day = utc(date);
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}
