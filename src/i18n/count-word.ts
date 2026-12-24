/** The Ukrainian word form for a count (one, few, many) or the English singular and plural. */
export function countWord(
  count: number,
  uk: boolean,
  ukrainian: readonly [one: string, few: string, many: string],
  english: readonly [one: string, many: string],
): string {
  if (!uk) return count === 1 ? english[0] : english[1];
  const rule = new Intl.PluralRules("uk").select(count);
  return rule === "one" ? ukrainian[0] : rule === "few" ? ukrainian[1] : ukrainian[2];
}

export const workoutsWord = (count: number, uk: boolean) => countWord(count, uk, ["тренування", "тренування", "тренувань"], ["workout", "workouts"]);
export const daysWord = (count: number, uk: boolean) => countWord(count, uk, ["день", "дні", "днів"], ["day", "days"]);
export const exercisesWord = (count: number, uk: boolean) => countWord(count, uk, ["вправа", "вправи", "вправ"], ["exercise", "exercises"]);
