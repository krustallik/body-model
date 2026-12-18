const HTTP_DELETE = "DELETE" as const;
export const AGENT_API_DOCUMENTATION = {
  authentication: "Authorization: Bearer <agent key>. Never disclose the key.",
  consent: "Every REST operation including policy POST requires the named consent HTTP header with the current version. Every MCP tool call except get_agent_policy requires the named consent argument. GET policy is the bootstrap exception.",
  policy: {
    read: "GET /api/v1/agent/policy",
    accept: "POST /api/v1/agent/policy",
    body: { version: "version from GET", challenge: "challenge from GET" },
    note: "Accept the current version after reading. Other operations require acceptance.",
  },
  operations: [
    { method: "POST", path: "/api/v1/agent/food-catalog/search", body: { queries: ["food name"] }, result: "results: query and products with id, name, nameUa, nutrients and portions" },
    { method: "GET", path: "/api/v1/agent/food-catalog/products/{id}", result: "product with version and portions" },
    { method: "PATCH", path: "/api/v1/agent/food-catalog/products/{id}", body: "expectedVersion plus changed caloriesKcal, proteinG, fatG, carbsG, fibreG or portions [{label,amount} or {sortOrder,amount}]", result: "updated product; 409 if version changed; 422 if invalid" },
    { method: "POST", path: "/api/v1/agent/calorie-diary/batch", body: "entries (1–30), optional default date; each entry has mealSlot and date unless a default is supplied. Choose productId + amount + optional displayName (translation of the same generic food), product + amount, or unidentified_dish quickReason + name + whole-entry nutrients.", header: "Idempotency-Key: UUID", result: "per-entry results; retry the identical body with the same key" },
    { method: "GET", path: "/api/v1/agent/calorie-diary", query: "from and to, YYYY-MM-DD, inclusive, at most 366 days" },
    { method: "POST", path: "/api/v1/agent/calorie-diary", body: "quick entry with name, mealSlot, quickReason=unidentified_dish, caloriesKcal, proteinG, fatG, carbsG, fibreG and optional date", header: "Idempotency-Key: UUID" },
    { method: "GET", path: "/api/v1/agent/calorie-diary/entries/{id}", result: "one entry belonging to the authenticated profile" },
    { method: "PATCH", path: "/api/v1/agent/calorie-diary/entries/{id}", body: "whole-entry name, date, mealSlot, caloriesKcal, proteinG, fatG, carbsG, fibreG; amount only for a plain g or ml entry" },
    { method: HTTP_DELETE, path: "/api/v1/agent/calorie-diary/entries/{id}", note: "Only after the user explicitly requests deletion of this entry." },
    { method: "GET", path: "/api/v1/agent/calorie-diary/norms", result: "profile nutrition goals and calculated fibre norm" },
  ],
  formats: {
    mealSlot: ["breakfast", "lunch", "dinner", "snack"],
    amount: "{unit: g|ml|pc|sv, value: positive number, portion: optional exact portion label for pc or sv}",
    product: "{name, brand?, labelSource?: package, barcode?: checksum-valid string from a clearly readable package, unit?: g|ml, caloriesPer100, proteinPer100, fatPer100, carbsPer100, fibrePer100, portions?: [{label,amount}]}",
    nutrients: "Calories in kcal; protein, fat, carbs and fibre in grams. Zero is known, null is unknown.",
  },
  mcp: "Use get_agent_policy and accept_agent_policy first. Other tools: search_products, get_product, correct_product, read_diary, get_entry, add_entries, add_entry, update_entry, delete_entry, get_norms.",
} as const;
