import { resolveCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";
import { agentEntryId, agentOperations } from "@/modules/calorie-diary/agent-operations";
import { readJson } from "@/modules/days/day.http";
import { agentJson, agentJsonErrorResponse, agentPreflight, authorizeAgent, agentUnsupported } from "../../agent-http";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export function OPTIONS(): Response {
  return agentPreflight();
}

/** One entry of the key owner, with its day. Any entry, however it was written. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const outcome = await agentOperations.get(auth.profileId, agentEntryId((await context.params).id));
  return agentJson(outcome.body, outcome.status);
}

/**
 * Changes any entry of the key owner: name, day, meal, calories, protein, fat, carbs, fibre, and for a plain grams or
 * millilitres entry its amount. Values are for the whole entry. Setting the same values again changes nothing more.
 */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const id = agentEntryId((await context.params).id);
  // An unknown entry answers 404 before the body is read, as the route always did.
  if (id === null) return agentJson({ error: "not_found" }, 404);
  const body = await readJson(request);
  if (body instanceof Response) return agentJsonErrorResponse(body);
  const outcome = await agentOperations.update(auth.profileId, id, body);
  return agentJson(outcome.body, outcome.status);
}

/** Deletes any entry of the key owner. A second delete of the same entry answers 404, so nothing is deleted twice. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const auth = await authorizeAgent(request, resolveCalorieAgentKey);
  if (auth instanceof Response) return auth;
  const outcome = await agentOperations.remove(auth.profileId, agentEntryId((await context.params).id));
  return agentJson(outcome.body, outcome.status);
}

const unsupported = agentUnsupported("GET, HEAD, PATCH, DELETE, OPTIONS");
export const POST = unsupported;
export const PUT = unsupported;
