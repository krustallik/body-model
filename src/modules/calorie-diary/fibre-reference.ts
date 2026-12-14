export const FIBRE_REFERENCE_VERSION = "fibre-intake-reference-v1";

export type FibreReference = {
  version: typeof FIBRE_REFERENCE_VERSION;
  /** Adequate intake of total fibre, grams per day. */
  grams: number;
  ageYears: number;
};

type Sex = "male" | "female";

/**
 * Adequate Intake (AI) of total fibre by age and sex: Institute of Medicine, Dietary Reference Intakes for Energy,
 * Carbohydrate, Fiber, Fat, Fatty Acids, Cholesterol, Protein, and Amino Acids (National Academies Press, 2002/2005).
 * The values rest on about 14 g per 1000 kcal. There is no AI for infants under one year, and the report sets no upper
 * limit. EFSA (2010) gives 25 g a day for adults, which matches the adult female value; pregnancy and lactation values
 * are not applied because the profile does not record them.
 *
 * This is a versioned source: a change to the figures is a new version, never an edit of this one.
 */
const BANDS: ReadonlyArray<{ fromAge: number; male: number; female: number }> = [
  { fromAge: 1, male: 19, female: 19 },
  { fromAge: 4, male: 25, female: 25 },
  { fromAge: 9, male: 31, female: 26 },
  { fromAge: 14, male: 38, female: 26 },
  { fromAge: 19, male: 38, female: 25 },
  { fromAge: 51, male: 30, female: 21 },
];

const MAX_PLAUSIBLE_AGE = 120;

/** Whole years completed on `today`, both as `YYYY-MM-DD`; null for an unreadable date or a birth date in the future. */
export function ageInYears(dateOfBirth: string, today: string): number | null {
  const born = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth);
  const now = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  if (!born || !now) return null;
  let years = Number(now[1]) - Number(born[1]);
  if (Number(now[2]) < Number(born[2]) || (Number(now[2]) === Number(born[2]) && Number(now[3]) < Number(born[3]))) years -= 1;
  return years < 0 || years > MAX_PLAUSIBLE_AGE ? null : years;
}

/**
 * The fibre norm for a profile, computed from sex and date of birth. Null (not zero) when it cannot be stated: no birth
 * date, a child under one year, or, from age nine, no sex.
 */
export function fibreReferenceV1(input: { sex: Sex | null; dateOfBirth: string | null; today: string }): FibreReference | null {
  if (!input.dateOfBirth) return null;
  const age = ageInYears(input.dateOfBirth, input.today);
  if (age === null || age < 1) return null;
  const band = [...BANDS].reverse().find((candidate) => age >= candidate.fromAge);
  if (!band) return null;
  if (age >= 9 && input.sex === null) return null;
  const grams = input.sex === "female" ? band.female : input.sex === "male" ? band.male : band.male;
  return { version: FIBRE_REFERENCE_VERSION, grams, ageYears: age };
}
