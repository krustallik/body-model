import { agentOperations } from "@/modules/calorie-diary/agent-operations";
import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { readJson } from "@/modules/days/day.http";
import { agentJson, agentJsonErrorResponse, agentPreflight, authorizeAgent, agentUnsupported } from "./agent-http";

export const dynamic = "force-dynamic";

const json = agentJson;

export function OPTIONS(): Response {
  return agentPreflight();
}

/**
 * Reads the key owner's diary for the days from `from` to `to`, both inclusive (YYYY-MM-DD, diary time zone).
 * Read-only. Days without entries are reported as having no data, never as zero.
 */
export async function GET(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const url = new URL(request.url);
  // A parameter may appear once only.
  if ([...new Set(url.searchParams.keys())].some((name) => url.searchParams.getAll(name).length !== 1)) {
    return json({ error: "validation_error" }, 400);
  }
  // Object.fromEntries defines each name as an own property. A plain assignment would treat "__proto__" as the prototype,
  // and the strict schema would then accept the request.
  const query = Object.fromEntries(url.searchParams.entries());
  const outcome = await agentOperations.range(auth.profileId, query);
  return json(outcome.body, outcome.status);
}

/** Adds one quick calorie entry for the key's profile, marked as written by an AI agent. */
export async function POST(request: Request): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const body = await readJson(request);
  if (body instanceof Response) return agentJsonErrorResponse(body);
  // Fibre is required here. A call made the old way gets an instruction, not an error, and nothing is written.
  const outcome = await agentOperations.add(auth.profileId, body, { idempotencyKey: request.headers.get("Idempotency-Key") });
  return json(outcome.body, outcome.status);
}

const unsupported = agentUnsupported("GET, HEAD, POST, OPTIONS");
export const PUT = unsupported;
export const PATCH = unsupported;
export const DELETE = unsupported;
