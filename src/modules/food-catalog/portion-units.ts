// Household and piece units of a catalog product (its "portions"), as the source datasets name them.
// Pure: no I/O, no clock. Two rules live here: American-only measures are never stored or shown, and a
// known unit is shown in the app language (English or Ukrainian) while the stored label stays as the source wrote it.

// Measures that exist only in US customary units. They are dropped from the catalog, never converted.
// USDA writes fluid ounces as "OZA", "fl", "FL OZ"; ounces as "ONZ", "OZS", "OZZ"; open-food-facts entries add misspellings
// such as "OZI", "ozes", "ozzie". Any word starting with oz/onz is an ounce here. Pints are "PT", gallons "GAL".
// "gyoza" and "mozzarella" do not match (whole words only). A letter from any language is part of a word, so
// "flødeboller" (Danish) and "flûtes" (French) do not match "fl". The boundaries are Unicode-aware, as in
// normalize_food_data.py, so the read-time filter and the write-time filter agree.
const US_ONLY_MEASURE =
  /(?<![\p{L}\p{N}_])(?:fl\.?\s*oz[a-z]*|fluid\s+(?:oz[a-z]*|ounces?)|oz[a-z]*|ounces?|onz[a-z]*|lbs?|pounds?|gallons?|gal|quarts?|qts?|pints?|pts?|fl)(?![\p{L}\p{N}_])/iu;

export function isUsOnlyPortionLabel(label: string): boolean {
  return US_ONLY_MEASURE.test(label);
}

// The English phrase (lower case, no count, no parenthesis) and its Ukrainian name.
const UNIT_NAMES: ReadonlyArray<readonly [english: string, ukrainian: string]> = [
  ["small", "малий"],
  ["medium", "середній"],
  ["large", "великий"],
  ["extra large", "дуже великий"],
  ["jumbo", "джамбо"],
  ["small egg", "маленьке яйце"],
  ["medium egg", "середнє яйце"],
  ["large egg", "велике яйце"],
  ["extra large egg", "дуже велике яйце"],
  ["jumbo egg", "джамбо-яйце"],
  ["cup", "склянка"],
  ["cups", "склянка"],
  ["tbsp", "ст. л."],
  ["tablespoon", "ст. л."],
  ["tsp", "ч. л."],
  ["teaspoon", "ч. л."],
  ["piece", "шт."],
  ["pieces", "шт."],
  ["pc", "шт."],
  ["slice", "скибка"],
  ["slices", "скибка"],
  ["can", "банка"],
  ["bottle", "пляшка"],
  ["pouch", "пакетик"],
  ["package", "упаковка"],
  ["packet", "упаковка"],
  ["pack", "упаковка"],
  ["container", "контейнер"],
  ["bar", "батончик"],
  ["cookie", "печиво"],
  ["cookies", "печиво"],
  ["bowl", "миска"],
  ["stick", "паличка"],
  ["serving", "порція"],
  ["bun", "булочка"],
  ["link", "ковбаска"],
];

const NAMES = new Map(UNIT_NAMES.map(([english, ukrainian]) => [english, ukrainian] as const));

export type PortionUnitParts = {
  // A leading quantity such as "2" or "1/2"; null when the label starts with the unit itself.
  count: string | null;
  // The known unit phrase in lower case, or null when the label is not one we name.
  phrase: string | null;
};

// Splits a stored label such as "2 large" or "1 cup (240 ml)" into its count and its known unit phrase.
export function parsePortionLabel(label: string): PortionUnitParts {
  const trimmed = label.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const match = /^(\d+(?:[.,]\d+)?(?:\/\d+)?)\s+(.*)$/.exec(trimmed);
  const count = match ? match[1] : null;
  const rest = (match ? match[2] : trimmed).toLowerCase().replace(/[.,;:]+$/, "").trim();
  return { count, phrase: NAMES.has(rest) ? rest : null };
}

// The label in the app language. A known unit gets its own name; anything else is returned as the source wrote it.
export function localizePortionLabel(label: string, uk: boolean): string {
  if (!uk) return label;
  const { count, phrase } = parsePortionLabel(label);
  if (phrase === null) return label;
  return [count, NAMES.get(phrase)].filter(Boolean).join(" ");
}

// The unit alone, without its count: "великий" for "1 large", "склянка" for "1 cup (240 ml)". A label that names no known
// unit keeps its text, without the leading count.
export function portionUnitName(label: string, uk: boolean): string {
  const { phrase } = parsePortionLabel(label);
  if (phrase === null) return label.replace(/^\d+(?:[.,]\d+)?(?:\/\d+)?\s+/, "");
  return uk ? (NAMES.get(phrase) ?? phrase) : phrase;
}
