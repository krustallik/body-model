import { reportInternalErrorQuietly } from "@/lib/http/internal-error";
import { withConsentToolSchema } from "./agent-consent";
import { AGENT_BATCH_ENTRY_JSON_SCHEMA } from "./agent-batch-json-schema";
import { AgentFoodSearchBody, searchAgentCatalog } from "@/modules/food-catalog/agent-food-search";
import { agentPolicyTools } from "./mcp-agent-policy-tools";
import { AGENT_POLICY } from "./agent-policy";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { agentEntryId, agentOperations, type AgentOutcome } from "./agent-operations";
import { AgentEntryPatchSchema, AgentQuickEntrySchema, MealSlotSchema } from "./calorie-diary.schema";
import { AgentBatchBodySchema } from "./agent-batch-rules";
import { runAgentBatch } from "./agent-batch.service";
import type { McpServerDefinition, McpTool, McpToolResult } from "./mcp-protocol";

export type CalorieMcpContext = { profileId: number; keyId?: string; now: () => Date };

// The rules every agent must follow. They are the server instructions and are repeated, short, in the tool descriptions.
export const CALORIE_MCP_INSTRUCTIONS = ["Read get_agent_policy, then call accept_agent_policy with its version and challenge. Send the required named consent argument with the current version on every other tool call.", ...AGENT_POLICY.rules].join("\n");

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
      } catch (error) {
        reportInternalErrorQuietly(error, "agent tool: search_products");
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
    description: "Write a quick entry only for an unidentified dish that cannot reasonably be represented as a product. Supply quickReason=unidentified_dish and whole-entry nutrients including fibre. Report the saved result.",
    inputSchema: {
      type: "object",
      properties: {
        quickReason: { type: "string", const: "unidentified_dish" },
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
      required: ["name", "mealSlot", "quickReason", "caloriesKcal", "proteinG", "fatG", "carbsG", "fibreG"],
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
    title: "Add several diary entries",
    description: "Write up to 30 entries across dates and meals. Search first and use a matching productId with displayName and amount. Create or reuse a product with name, optional separate brand and labelSource=package, values per 100 units and useful portions when needed. For a clearly readable package barcode, search it first and include barcode as a string only when all digits are certain. Use a quick entry only for an unidentified dish with quickReason=unidentified_dish. Read and accept the current policy first. Report actual results in plain language.",
    inputSchema: {
      type: "object",
      properties: {
        date: { ...DATE, description: "Optional default day; individual entries may have their own date." },
        entries: { type: "array", minItems: 1, maxItems: 30, items: AGENT_BATCH_ENTRY_JSON_SCHEMA, description: "Entries may have different dates. Each uses productId and amount, product and amount, or name, quickReason and whole-entry nutrients." },
        idempotencyKey: { type: "string", format: "uuid", description: "UUID. Leave out for a new batch; reuse only to retry the same batch." },
      },
      required: ["entries"],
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
        return toolResult({ status: outcome.results.every(result => result.status === "error") ? 422 : 201, body: { date: outcome.date, results: outcome.results } }, { idempotencyKey: key });
      } catch (error) {
        reportInternalErrorQuietly(error, "agent tool: add_entries");
        return toolResult({ status: 500, body: { error: "internal_error" } }, { idempotencyKey: key });
      }
    },
  },
  {
    name: "update_entry",
    title: "Update a diary entry",
    description: "Read the entry first and update it when the user requests a correction. Nutrients are whole-entry values. Use update for corrections. Report the saved result.",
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
    description: "Delete a diary entry only after the user explicitly requests deletion. Read the entry first and set confirm=true. Catalog products and portions cannot be deleted.",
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
  tools: [...agentPolicyTools, ...tools].map(tool => tool.name === "get_agent_policy"
    ? tool : { ...tool, inputSchema: withConsentToolSchema(tool.inputSchema) }),
};
