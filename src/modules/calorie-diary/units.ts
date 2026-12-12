// Measures a food is logged or created in. Grams and millilitres are per 100 of that measure;
// a piece and a serving are per 1 piece or 1 serving. The amount of an entry is in the same measure.
export const UNITS = ["g", "ml", "pc", "sv"] as const;
export type Unit = (typeof UNITS)[number];

export function isUnit(value: string): value is Unit {
  return (UNITS as readonly string[]).includes(value);
}

// The amount the nutrition values are stored for: 100 grams or millilitres, or 1 piece or 1 serving.
export function unitBasis(unit: Unit): 100 | 1 {
  return unit === "pc" || unit === "sv" ? 1 : 100;
}

const SHORT_LABEL: Record<Unit, { uk: string; en: string }> = {
  g: { uk: "г", en: "g" },
  ml: { uk: "мл", en: "ml" },
  pc: { uk: "шт", en: "pc" },
  sv: { uk: "порц.", en: "serving" },
};

const NAME: Record<Unit, { uk: string; en: string }> = {
  g: { uk: "грамів", en: "grams" },
  ml: { uk: "мілілітрів", en: "milliliters" },
  pc: { uk: "штук", en: "pieces" },
  sv: { uk: "порцій", en: "servings" },
};

export function unitLabel(unit: Unit, uk: boolean): string {
  return SHORT_LABEL[unit][uk ? "uk" : "en"];
}

export function unitName(unit: Unit, uk: boolean): string {
  return NAME[unit][uk ? "uk" : "en"];
}

type Values = { caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null };

// Nutrition for an amount: the stored values are per unitBasis(unit). Unknown values stay unknown.
export function scaleNutrients(per: Values, amount: number | null, basis: number): Values {
  const scale = (value: number | null) => value === null || amount === null ? null : value * amount / basis;
  return { caloriesKcal: scale(per.caloriesKcal), proteinG: scale(per.proteinG), fatG: scale(per.fatG), carbsG: scale(per.carbsG) };
}
