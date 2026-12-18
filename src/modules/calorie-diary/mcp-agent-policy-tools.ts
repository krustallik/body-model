import { z } from "zod";
import { AGENT_POLICY, AGENT_POLICY_VERSION } from "./agent-policy";
import { acceptAgentPolicy, hasAcceptedAgentPolicy } from "./agent-policy.repository";
import { issuePolicyChallenge, verifyPolicyChallenge } from "./agent-policy-challenge";
import type { McpTool, McpToolResult } from "./mcp-protocol";
import { readAgentProduct, correctAgentProduct } from "@/modules/food-catalog/agent-product.service";
import { AgentProductPatchSchema } from "@/modules/food-catalog/agent-product-rules";
import type { CalorieMcpContext } from "./mcp-calorie-server";
import { agentCalendarContext } from "./agent-calendar";

const result = (body: unknown, isError = false): McpToolResult => ({ isError: isError || undefined, content: [{ type: "text", text: JSON.stringify(body) }] });
const no = (error: string) => result({ error }, true);
const read = { readOnlyHint: true, openWorldHint: false };
export const agentPolicyTools: ReadonlyArray<McpTool<CalorieMcpContext>> = [
  {
    name: "get_agent_policy", title: "Read current agent rules", description: "Read all current rules and the challenge before accepting them.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: read,
    run: async (_args, context) => context.keyId
      ? result({ ...AGENT_POLICY, calendar: agentCalendarContext(context.now()), accepted: await hasAcceptedAgentPolicy(context.keyId), challenge: issuePolicyChallenge(context.keyId) }) : no("unauthorized"),
  },
  {
    name: "accept_agent_policy", title: "Accept current agent rules", description: "After reading and agreeing to all rules, send the version and challenge returned by get_agent_policy.",
    inputSchema: { type: "object", properties: { version: { type: "string" }, challenge: { type: "string" } }, required: ["version", "challenge"], additionalProperties: false },
    annotations: { readOnlyHint: false, idempotentHint: true },
    run: async (args, context) => {
      const parsed = z.object({ version: z.literal(AGENT_POLICY_VERSION), challenge: z.string().max(512) }).strict().safeParse(args);
      if (!context.keyId || !parsed.success || !verifyPolicyChallenge(context.keyId, parsed.data.challenge)) return no("invalid_policy_challenge");
      return await acceptAgentPolicy(context.keyId, parsed.data.version) ? result({ accepted: true, version: AGENT_POLICY_VERSION }) : no("unauthorized");
    },
  },
  {
    name: "get_product", title: "Read shared product", description: "Read a product by ID from search, including its version and portions.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false }, annotations: read,
    run: async args => {
      const parsed = z.object({ id: z.string().min(1).max(64) }).strict().safeParse(args);
      if (!parsed.success) return no("validation_error");
      const product = await readAgentProduct(parsed.data.id);
      return product ? result({ product }) : no("not_found");
    },
  },
  {
    name: "correct_product", title: "Correct shared product", description: "Correct clearly wrong nutrients or add/update useful portions. Read the product and send its version first. Changes affect all users and are audited. Deletion is impossible.",
    inputSchema: { type: "object", properties: {
      id: { type: "string" }, expectedVersion: { type: "string" }, caloriesKcal: { type: "number" },
      proteinG: { type: "number" }, fatG: { type: "number" }, carbsG: { type: "number" }, fibreG: { type: "number" },
      portions: { type: "array", items: { type: "object" } },
    }, required: ["id", "expectedVersion"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    run: async (args, context) => {
      const parsed = z.object({ id: z.string().min(1).max(64) }).passthrough().safeParse(args);
      if (!parsed.success) return no("validation_error");
      const { id, ...body } = parsed.data;
      const patch = AgentProductPatchSchema.safeParse(body);
      if (!patch.success) return no("validation_error");
      const outcome = await correctAgentProduct(context.profileId, id, patch.data);
      return outcome.status === 200 ? result({ product: outcome.product }) : no(outcome.error);
    },
  },
];
