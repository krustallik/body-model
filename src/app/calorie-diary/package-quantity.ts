// Package sizes come from the source datasets in mixed units ("2 lbs", "16 oz", "1 L", "500g").
// The diary works in metric, so sizes are shown in grams or millilitres; anything unrecognised is shown as it came.

const TO_METRIC: Record<string, { unit: "g" | "ml"; factor: number }> = {
  g: { unit: "g", factor: 1 },
  gr: { unit: "g", factor: 1 },
  gram: { unit: "g", factor: 1 },
  grams: { unit: "g", factor: 1 },
  kg: { unit: "g", factor: 1000 },
  oz: { unit: "g", factor: 28.3495 },
  lb: { unit: "g", factor: 453.592 },
  lbs: { unit: "g", factor: 453.592 },
  ml: { unit: "ml", factor: 1 },
  cl: { unit: "ml", factor: 10 },
  l: { unit: "ml", factor: 1000 },
  liter: { unit: "ml", factor: 1000 },
  liters: { unit: "ml", factor: 1000 },
  "fl oz": { unit: "ml", factor: 29.5735 },
};

const SHORT_LABEL: Record<"g" | "ml" | "kg" | "l", { uk: string; en: string }> = {
  g: { uk: "г", en: "g" },
  kg: { uk: "кг", en: "kg" },
  ml: { uk: "мл", en: "ml" },
  l: { uk: "л", en: "l" },
};

export function metricPackageQuantity(raw: string, uk: boolean, intlLocale = uk ? "uk-UA" : "en-GB"): string {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([a-zA-Z][a-zA-Z ]*?)\.?\s*$/.exec(raw);
  if (!match) return raw;
  const amount = Number(match[1].replace(",", "."));
  const rule = TO_METRIC[match[2].trim().toLowerCase().replace(/\s+/g, " ")];
  if (!rule || !Number.isFinite(amount) || amount <= 0) return raw;
  const base = amount * rule.factor;
  const big = 1000;
  const format = (value: number) => new Intl.NumberFormat(intlLocale, { maximumFractionDigits: value < 10 ? 2 : 0 }).format(value);
  const labelKey = rule.unit === "g" ? (base >= big ? "kg" : "g") : (base >= big ? "l" : "ml");
  const value = labelKey === "kg" || labelKey === "l" ? base / big : base;
  const label = SHORT_LABEL[labelKey as keyof typeof SHORT_LABEL][uk ? "uk" : "en"];
  return `${format(value)} ${label}`;
}
