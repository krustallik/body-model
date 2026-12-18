import { AgentFoodSearchBody, searchAgentCatalog } from "@/modules/food-catalog/agent-food-search";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { agentEntryId, agentOperations, type AgentOutcome } from "./agent-operations";
import { AgentEntryPatchSchema, AgentQuickEntrySchema, MealSlotSchema } from "./calorie-diary.schema";
import { AgentBatchBodySchema } from "./agent-batch-rules";
import { runAgentBatch } from "./agent-batch.service";
import type { McpServerDefinition, McpTool, McpToolResult } from "./mcp-protocol";

export type CalorieMcpContext = { profileId: number; now: () => Date };

// The rules every agent must follow. They are the server instructions and are repeated, short, in the tool descriptions.
export const CALORIE_MCP_INSTRUCTIONS = [
  "You keep the calorie diary of ONE person, through the tools of this server. Answer in the language the user writes in, briefly and plainly.",
  "",
  "Tools: get_norms, read_diary, get_entry, search_products, add_entry, add_entries, update_entry, delete_entry.",
  "",
  "Rules:",
  "Language: the conversation decides the product-name rule. In a Ukrainian conversation, search, name and record by nameUa; never record a product without a Ukrainian nameUa, and give every new product a Ukrainian name. In any other language, any product name works and no Ukrainian name is required. The app is localized only in Ukrainian.",
  "For each food, search the catalog yourself using queries in the conversation language. Never ask whether to create a product or offer a choice between products. Use a found product only if all values including fibre are known, calories differ from your estimate by at most 10%, and each macro differs by at most 1 g. Otherwise automatically create a more precise product in add_entries with your estimates per 100 units and all values supplied; fibre is 0 only when truly absent. Never record an unknown value; estimate it yourself.",
  "For a photo of a specific packaged product or label, copy its printed name and brand exactly, without translation, rewording or abbreviation, and use both exact strings in the available name field. The batch API has no separate brand or photo field; do not invent either. This exact-name rule is exempt from the Ukrainian-name requirement.",
  "1. Nutrition values (caloriesKcal, proteinG, fatG, carbsG, fibreG) are for the WHOLE entry as eaten, never per 100 g.",
  "2. Fibre is mandatory. Estimate fibreG in grams the same way you estimate calories and macros, for every entry you add. Use 0 only when the food truly has no fibre. Never skip it and never send null: add_entry refuses an entry without it and stores nothing.",
  "3. null or 'no data' means unknown, never zero. A day without entries is 'no data', not 0 kcal. A total that includes an unknown value is partial: say so.",
  "4. Before add_entry, update_entry or delete_entry (also several at once) show a short plan: name, kcal, protein/fat/carbs, fibre, meal slot, date. Run it only after the user clearly says yes.",
  "5. To correct a mistake use update_entry, not delete_entry plus add_entry. A new meal is a new add_entry.",
  "6. Use delete_entry only when the user asked to delete, for an id you just read with read_diary or get_entry, and with confirm=true. A delete cannot be undone. Never guess an id.",
  "7. Never invent norms or targets. get_norms returns the owner's goals as set; null means not set. Fibre is the only computed norm, and it is null when the date of birth is missing.",
  "8. Estimates from a photo or description are approximate (about 15%). If the food or amount itself is unclear, ask one short question about the entry only; never ask about choosing or creating a product.",
  "9. On an error, do not retry in a loop. Explain briefly what was rejected and why, based on the message. Do not show search results, statuses or IDs. In the plan and confirmation name only the product being or already recorded; do not show names of other options. Do not say 'catalog', 'database', 'search' or 'status'. 429 means too many requests: wait the number of seconds given.",
  "10. Keep the idempotencyKey that add_entry returns: send it again only to repeat the SAME entry after a failure. A new meal gets a new key (leave it out and the server makes one).",
  "11. After a success, confirm briefly with the same fields as the plan: name, amount, kcal, protein/fat/carbs, fibre, meal slot and date.",
  "12. One entry is one food; the name is the food alone. Send several foods as separate entries in one add_entries call.",
  "13. Never put a size word (small, medium, large, extra-large) in the name; size belongs to the amount of that product.",
  "14. Estimate grams for THAT product in that size and send unit: 'g'. There is no universal gram table: a small banana and a small egg differ. Use a portion label only when it is in the product's availablePortions.",
  "15. Use ml only for an ml product; pc needs a portion label or the product's only portion. Never create a portion on an existing shared product; send grams instead.",
  "16. Names must have no +, /, x3-style counts or size words. add_entries can refuse these with name_not_specific and a reason; correct the name.",
  "17. On an error, read message and the code and act: unit_mismatch: use the product's unit; unit_needs_portion: use g or ml; portion_required: choose from availablePortions; portion_not_found: choose an available portion or use g or ml; product_not_found: search again privately.",
  "18. consistency: calories must match 4·protein + 4·carbs + 9·fat within 15%; check the values and send again. Do not write it as a one-off. For idempotency_key_payload_mismatch use a new key; for internal_error retry later.",
  "19. If the food or quantity is unclear, ask one short question before writing.",
].join("\n");

const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Calendar day YYYY-MM-DD in the diary's time zone." };
const NUTRIENT = (label: string) => ({ type: "number", minimum: 0, maximum: 100000, description: `${label} for the WHOLE entry as eaten (not per 100 g).` });
const MEAL_SLOT = { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"], description: "Meal slot." };
const ENTRY_ID = { type: "integer", minimum: 1, description: "Entry id, from read_diary or get_entry. Never guess it." };

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

/** An agent outcome as a tool result: the API's own body on success, the status and the body as a tool error otherwise. */
function toolResult(outcome: AgentOutcome, extra: Record<string, unknown> = {}): McpToolResult {
  const body = typeof outcome.body === "object" && outcome.body !== null && !Array.isArray(outcome.body) ? outcome.body as Record<string, unknown> : { value: outcome.body };
  // The REST answer for a call without fibre is a 200 that says nothing was written; for a tool it is an error.
  const failed = outcome.status >= 400 || body.written === false;
  const messages: Record<string, string> = {
    validation_error: "The request is invalid; correct the details and try again.",
    invalid_idempotency_key: "The idempotency key is invalid; send a UUID key.",
    not_found: "The entry was not found; check the entry ID and try again.",
    idempotency_key_payload_mismatch: "The key was used with different data; use a new key.",
    internal_error: "The entry could not be saved; try again later.",
  };
  const message = typeof body.error === "string" && typeof body.message !== "string"
    ? { message: messages[body.error] ?? "The request failed; check the error and try again." } : {};
  const payload = failed ? { httpStatus: outcome.status, ...body, ...message, ...extra } : { ...body, ...extra };
  return { isError: failed || undefined, content: [{ type: "text", text: JSON.stringify(payload) }] };
}

function invalidArguments(error: z.ZodError): McpToolResult {
  return toolResult({ status: 400, body: { error: "validation_error", details: error.issues.map(({ path, message, code }) => ({ path, message, code })) } });
}

const IdSchema = z.union([z.number(), z.string()]).transform((value) => agentEntryId(value));

const ReadArgs = z.object({ from: z.string(), to: z.string() }).strict();
const GetArgs = z.object({ id: IdSchema }).strict();
const AddArgs = z.object({
  ...AgentQuickEntrySchema.shape,
  // The slot is required here: the agent says which meal it is.
  mealSlot: MealSlotSchema,
  idempotencyKey: z.string().optional(),
  force: z.boolean().optional(),
}).strict();
const DeleteArgs = z.object({ id: IdSchema, confirm: z.unknown().optional() }).strict();

const tools: ReadonlyArray<McpTool<CalorieMcpContext>> = [
  {
    name: "search_products",
    title: "Search food products",
    description: "Search the food catalog for up to 20 queries.",
    inputSchema: { type: "object", properties: { queries: { type: "array", items: { type: "string", minLength: 1, maxLength: 200 }, minItems: 1, maxItems: 20 } }, required: ["queries"], additionalProperties: false },
    annotations: { ...READ_ONLY },
    run: async (args, context) => {
      const parsed = AgentFoodSearchBody.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      try {
        return toolResult({ status: 200, body: { results: await searchAgentCatalog(context.profileId, parsed.data.queries) } });
      } catch {
        return toolResult({ status: 500, body: { error: "internal_error" } });
      }
    },
  },
  {
    name: "get_norms",
    title: "Get the owner's daily norms",
    description: "Read-only. Returns the owner's daily calorie, protein, fat and carb goals exactly as they set them (null when not set: never invent a target) and the computed fibre norm (null without a date of birth, with a note). Call it before answering 'how am I doing today'.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { ...READ_ONLY },
    run: async (_args, context) => toolResult(await agentOperations.norms(context.profileId)),
  },
  {
    name: "read_diary",
    title: "Read the diary for a period",
    description: "Read-only. Returns the diary for the days from `from` to `to`, both inclusive, at most 366 days, from <= to (ask only for the days you need: a long period returns a long answer): per day the entries, the totals and the totals by meal slot, plus a summary. A day without entries has hasData=false and no totals: that is 'no data', not 0 kcal. null in a value means unknown; a total that includes an unknown value is partial. fibreUntracked=true on an entry means it was written before fibre was counted: its null fibre is 'not counted'.",
    inputSchema: { type: "object", properties: { from: DATE, to: DATE }, required: ["from", "to"], additionalProperties: false },
    annotations: { ...READ_ONLY },
    run: async (args, context) => {
      const parsed = ReadArgs.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      return toolResult(await agentOperations.range(context.profileId, parsed.data));
    },
  },
  {
    name: "get_entry",
    title: "Read one diary entry",
    description: "Read-only. Returns one entry of the owner with its day, however it was written. 404 not_found when the id does not exist for this owner. Read the entry (or the day) before you update or delete it.",
    inputSchema: { type: "object", properties: { id: ENTRY_ID }, required: ["id"], additionalProperties: false },
    annotations: { ...READ_ONLY },
    run: async (args, context) => {
      const parsed = GetArgs.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      return toolResult(await agentOperations.get(context.profileId, parsed.data.id));
    },
  },
  {
    name: "add_entry",
    title: "Add a diary entry",
    description: "Adds ONE food entry as eaten to the diary. WRITES DATA: first show the user the plan (name, kcal, protein/fat/carbs, fibre, meal slot, date) and call this only after a clear yes. All nutrition values are for the WHOLE entry, and ALL are required, fibreG included: estimate fibre in grams like the macros, 0 only if the food truly has none; without it nothing is stored. `date` defaults to today. Optional `idempotencyKey` (a UUID): leave it out for a new meal (the server makes one and returns it); repeat the SAME key only to retry the SAME entry. The same key with different values is rejected (409). An identical entry (same name, meal, day and values) written in the last 2 minutes is refused as a double send (409 duplicate_entry) unless `force` is true, which you set only when the user really ate it twice. Returns {written:true, entry, idempotencyKey}.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1, maxLength: 200, description: "What was eaten, e.g. 'Oatmeal'." },
        mealSlot: MEAL_SLOT,
        date: { ...DATE, description: "Calendar day YYYY-MM-DD in the diary's time zone. Default: today." },
        caloriesKcal: NUTRIENT("Energy in kcal"),
        proteinG: NUTRIENT("Protein in grams"),
        fatG: NUTRIENT("Fat in grams"),
        carbsG: NUTRIENT("Carbohydrates in grams"),
        fibreG: NUTRIENT("Dietary fibre in grams (0 only if the food has none; never omit)"),
        idempotencyKey: { type: "string", format: "uuid", description: "UUID. Leave out for a new entry; reuse only to retry the same entry." },
        force: { type: "boolean", description: "true only when the user really ate the same thing twice within 2 minutes." },
      },
      required: ["name", "mealSlot", "caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (args, context) => {
      const parsed = AddArgs.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      const { idempotencyKey, force, ...entry } = parsed.data;
      // Models often send "" for an optional text field: that means no key.
      const key = idempotencyKey?.trim() ? idempotencyKey.trim() : randomUUID();
      const outcome = await agentOperations.add(context.profileId, entry, {
        idempotencyKey: key,
        duplicateGuard: { now: context.now(), force: force === true },
      });
      // Returned whatever the outcome, so a retry after a failure can repeat the same entry under the same key.
      return toolResult(outcome, { idempotencyKey: key });
    },
  },
  {
    name: "add_entries",
    title: "Add several diary entries for one day",
    description: "Adds up to 30 entries of ONE day in one call, one food per entry. WRITES DATA: show the user the whole plan first and call this only after a clear yes. Search products yourself in the conversation language; do not ask whether to create a product or offer choices. Use a found product only when all values including fibre are known, kcal are within 10% of your estimate and each macro is within 1 g; otherwise automatically create a more precise product with your estimates per 100 units and all values supplied. For Ukrainian conversations use only products with nameUa and name new products in Ukrainian; for other languages any name works. For a photo of a specific package or label, use its printed name and brand exactly together in the available name field; the API has no separate brand or photo field. Each entry is one of: {productId,mealSlot,amount:{unit:'g','ml' or 'pc',value}} for a suitable found product; {product:{name,caloriesPer100,proteinPer100,fatPer100,carbsPer100,fibrePer100,portions?},mealSlot,amount} for a product to create; {name,mealSlot,caloriesKcal,proteinG,fatG,carbsG,fibreG} for a one-off intake. Returns {date,results}, one result per entry in order: created, linked or error. Optional idempotencyKey (UUID): repeat it only to retry the same batch.",
    inputSchema: {
      type: "object",
      properties: {
        date: { ...DATE, description: "Calendar day YYYY-MM-DD in the diary's time zone." },
        entries: { type: "array", minItems: 1, maxItems: 30, items: { type: "object" }, description: "The entries of the day, each in one of the three shapes described above." },
        idempotencyKey: { type: "string", format: "uuid", description: "UUID. Leave out for a new batch; reuse only to retry the same batch." },
      },
      required: ["date", "entries"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: async (args, context) => {
      const meta = z.object({ idempotencyKey: z.string().optional() }).safeParse(args);
      if (!meta.success) return invalidArguments(meta.error);
      const parsed = AgentBatchBodySchema.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      // Models often send "" for an optional text field: that means no key.
      const text = meta.data.idempotencyKey?.trim() ?? "";
      const key = text ? text : randomUUID();
      if (!z.string().uuid().safeParse(key).success) return toolResult({ status: 400, body: { error: "invalid_idempotency_key" } });
      try {
        const outcome = await runAgentBatch({ profileId: context.profileId, batchKey: key, body: parsed.data });
        if (outcome.status === "in_progress") return toolResult({ status: 409, body: { error: "idempotency_key_in_progress", message: "The batch is in progress; retry the same request later." } }, { idempotencyKey: key });
        if (outcome.status === "conflict") return toolResult({ status: 409, body: { error: "idempotency_key_payload_mismatch" } }, { idempotencyKey: key });
        return toolResult({ status: 201, body: { date: outcome.date, results: outcome.results } }, { idempotencyKey: key });
      } catch {
        return toolResult({ status: 500, body: { error: "internal_error" } }, { idempotencyKey: key });
      }
    },
  },
  {
    name: "update_entry",
    title: "Update a diary entry",
    description: "Changes any entry of the owner (also one made in the app). WRITES DATA: read the entry first, show the user the plan of what changes, and call this only after a clear yes. Send any of name, date, mealSlot, caloriesKcal, proteinG, fatG, carbsG, fibreG, amount (at least one). Nutrition values are the final values for the WHOLE entry, so repeating the call changes nothing more. `amount` works only for a plain grams or millilitres entry; for a quick entry or a portion entry it answers 422 (quick_entry_amount_locked / portion_entry_amount_locked): change its calories, macros and fibre instead. Setting fibre on an old entry makes it a counted value. Prefer this over delete_entry plus add_entry.",
    inputSchema: {
      type: "object",
      properties: {
        id: ENTRY_ID,
        name: { type: "string", minLength: 1, maxLength: 200 },
        date: DATE,
        mealSlot: MEAL_SLOT,
        caloriesKcal: NUTRIENT("Energy in kcal"),
        proteinG: NUTRIENT("Protein in grams"),
        fatG: NUTRIENT("Fat in grams"),
        carbsG: NUTRIENT("Carbohydrates in grams"),
        fibreG: NUTRIENT("Dietary fibre in grams"),
        amount: { type: "number", exclusiveMinimum: 0, maximum: 1000000, description: "New amount, only for a plain grams or millilitres entry." },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: async (args, context) => {
      // Strict on its own keys too: the id plus exactly the fields the Agent API's patch accepts.
      const parsed = z.object({ id: IdSchema, ...AgentEntryPatchSchema.shape }).strict().safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      const { id, ...patch } = parsed.data;
      return toolResult(await agentOperations.update(context.profileId, id, patch));
    },
  },
  {
    name: "delete_entry",
    title: "Delete a diary entry",
    description: "PERMANENTLY deletes one entry of the owner. It cannot be undone. Call it only when the user explicitly asked to delete, for an id you just read with read_diary or get_entry, after showing which entry will go (name, kcal, meal, date), and with confirm=true (without it nothing is deleted). Never delete to fix a mistake: use update_entry. A second delete of the same id answers 404.",
    inputSchema: {
      type: "object",
      properties: {
        id: ENTRY_ID,
        confirm: { type: "boolean", const: true, description: "Must be true. Set it only after the user explicitly agreed to delete this entry." },
      },
      required: ["id", "confirm"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: async (args, context) => {
      const parsed = DeleteArgs.safeParse(args);
      if (!parsed.success) return invalidArguments(parsed.error);
      if (parsed.data.confirm !== true) {
        return toolResult({ status: 400, body: { error: "confirm_required", message: "Nothing was deleted. Set confirm=true, but only after the user explicitly agreed to delete this entry." } });
      }
      return toolResult(await agentOperations.remove(context.profileId, parsed.data.id));
    },
  },
];

export const calorieMcpServer: McpServerDefinition<CalorieMcpContext> = {
  name: "bodycast-calorie-diary",
  title: "BodyCast calorie diary",
  version: "1.0.0",
  instructions: CALORIE_MCP_INSTRUCTIONS,
  tools,
};
