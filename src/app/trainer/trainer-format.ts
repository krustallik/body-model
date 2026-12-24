// Text helpers of the trainer area. Pure: the current day is a parameter.

const DAY_MS = 86_400_000;
const utc = (date: string) => new Date(`${date}T12:00:00Z`);

/** The Ukrainian word form for a count (one, few, many) or the English singular and plural. */
export function countWord(count: number, uk: boolean, ukrainian: readonly [one: string, few: string, many: string], english: readonly [one: string, many: string]): string {
  if (!uk) return count === 1 ? english[0] : english[1];
  const rule = new Intl.PluralRules("uk").select(count);
  return rule === "one" ? ukrainian[0] : rule === "few" ? ukrainian[1] : ukrainian[2];
}

export const workoutsWord = (count: number, uk: boolean) => countWord(count, uk, ["тренування", "тренування", "тренувань"], ["workout", "workouts"]);
export const daysWord = (count: number, uk: boolean) => countWord(count, uk, ["день", "дні", "днів"], ["day", "days"]);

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
