import { agentErrorResponse, withAgentErrorMessage } from "@/modules/calorie-diary/agent-error";
import { z } from "zod";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { revealCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";

export const dynamic = "force-dynamic";

const RevealSchema = z.object({ id: z.string().min(1).max(36) }).strict();

// POST, not GET: the response carries the key, so it must not be cached, prefetched or linked to.
export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json(withAgentErrorMessage({ error: "unauthorized" }), { status: 401 });
  if (!isTrustedOrigin(request)) return agentErrorResponse(originRejected());
  const body = await readJson(request);
  if (body instanceof Response) return agentErrorResponse(body);
  const parsed = RevealSchema.safeParse(body);
  if (!parsed.success) return agentErrorResponse(validationResponse(parsed.error));
  const result = await revealCalorieAgentKey(principal.profileId, parsed.data.id);
  const headers = { "cache-control": "no-store" };
  switch (result.status) {
    case "ok": return Response.json({ token: result.token }, { headers });
    case "not_found": return Response.json(withAgentErrorMessage({ error: "not_found" }), { status: 404, headers });
    case "not_copyable": return Response.json(withAgentErrorMessage({ error: "not_copyable" }), { status: 409, headers });
    case "unreadable": return Response.json(withAgentErrorMessage({ error: "unreadable" }), { status: 409, headers });
  }
}
