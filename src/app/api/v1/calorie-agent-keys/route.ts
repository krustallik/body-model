import { agentErrorResponse, withAgentErrorMessage } from "@/modules/calorie-diary/agent-error";
import { z } from "zod";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { notifyAboutSecurity } from "@/modules/auth/security-letter";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { CalorieAgentKeyNameTakenError, createCalorieAgentKey, deleteCalorieAgentKey, listCalorieAgentKeys } from "@/modules/calorie-diary/calorie-agent-keys";
import { AgentKeySealingUnavailableError } from "@/modules/calorie-diary/calorie-agent-key-seal";

export const dynamic = "force-dynamic";

const CreateSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
const DeleteSchema = z.object({ id: z.string().min(1).max(36) }).strict();

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json(withAgentErrorMessage({ error: "unauthorized" }), { status: 401 });
  return Response.json({ keys: await listCalorieAgentKeys(principal.profileId) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json(withAgentErrorMessage({ error: "unauthorized" }), { status: 401 });
  if (!isTrustedOrigin(request)) return agentErrorResponse(originRejected());
  const body = await readJson(request);
  if (body instanceof Response) return agentErrorResponse(body);
  const parsed = CreateSchema.safeParse(body);
  if (!parsed.success) return agentErrorResponse(validationResponse(parsed.error));
  try {
    const key = await createCalorieAgentKey(principal.profileId, parsed.data.name);
    if (principal.userId) await notifyAboutSecurity({ userId: principal.userId }, { kind: "agent-key", name: key.name });
    return Response.json({ key }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof CalorieAgentKeyNameTakenError) return Response.json(withAgentErrorMessage({ error: "key_name_taken" }), { status: 409 });
    if (error instanceof AgentKeySealingUnavailableError) return Response.json(withAgentErrorMessage({ error: "sealing_unavailable" }), { status: 503 });
    throw error;
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json(withAgentErrorMessage({ error: "unauthorized" }), { status: 401 });
  if (!isTrustedOrigin(request)) return agentErrorResponse(originRejected());
  const body = await readJson(request);
  if (body instanceof Response) return agentErrorResponse(body);
  const parsed = DeleteSchema.safeParse(body);
  if (!parsed.success) return agentErrorResponse(validationResponse(parsed.error));
  const deleted = await deleteCalorieAgentKey(principal.profileId, parsed.data.id);
  return deleted ? Response.json({ deleted: true }) : Response.json(withAgentErrorMessage({ error: "not_found" }), { status: 404 });
}
