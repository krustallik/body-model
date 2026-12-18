const text = { type: "string", minLength: 1, maxLength: 200 };
const number = { type: "number", minimum: 0 };
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const mealSlot = { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"] };
const amount = {
  type: "object", properties: { unit: { type: "string", enum: ["g", "ml", "pc", "sv"] }, value: { type: "number", exclusiveMinimum: 0 }, portion: text },
  required: ["unit", "value"], additionalProperties: false,
};
const product = {
  type: "object",
  properties: {
    name: text, brand: text, barcode: { type: "string", pattern: "^([0-9]{8}|[0-9]{12,14})$" }, labelSource: { const: "package" }, unit: { type: "string", enum: ["g", "ml"] },
    caloriesPer100: number, proteinPer100: number, fatPer100: number, carbsPer100: number, fibrePer100: number,
    portions: { type: "array", maxItems: 10, items: { type: "object", properties: { label: text, amount: { type: "number", exclusiveMinimum: 0 } }, required: ["label", "amount"], additionalProperties: false } },
  },
  required: ["name", "caloriesPer100", "proteinPer100", "fatPer100", "carbsPer100", "fibrePer100"], additionalProperties: false,
};
const entry = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object", properties: { date, mealSlot, ...properties }, required: ["mealSlot", ...required], additionalProperties: false,
});
export const AGENT_BATCH_ENTRY_JSON_SCHEMA = {
  oneOf: [
    entry({ productId: text, displayName: text, amount }, ["productId", "amount"]),
    entry({ product, amount }, ["product", "amount"]),
    entry({ name: text, quickReason: { const: "unidentified_dish" }, caloriesKcal: number, proteinG: number, fatG: number, carbsG: number, fibreG: number },
      ["name", "quickReason", "caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG"]),
  ],
} as const;