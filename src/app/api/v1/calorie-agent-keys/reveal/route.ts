import { agentErrorResponse, withAgentErrorMessage } from "@/modules/calorie-diary/agent-error";
import { z } from "zod";
import { internalErrorResponse } from "@/lib/http/internal-error";
import { enforceAuthRequestLimit, getAuthenticatedUser, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { isAccountPassword } from "@/modules/auth/password-check";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { revealCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";

export const dynamic = "force-dynamic";

const RevealSchema = z.object({ id: z.string().min(1).max(36), password: z.string().min(1).max(128) }).strict();

// POST, not GET: the response carries the key, so it must not be cached, prefetched or linked to.
// The password proves it is the owner and not someone at an open screen: the key works from any device.
export async function POST(request: Request): Promise<Response> {
  const user = await getAuthenticatedUser(request.headers);
  if (!user || user.passwordChangeRequired) return Response.json(withAgentErrorMessage({ error: "unauthorized" }), { status: 401 });
  if (!isTrustedOrigin(request)) return agentErrorResponse(originRejected());
  const body = await readJson(request);
  if (body instanceof Response) return agentErrorResponse(body);
  const parsed = RevealSchema.safeParse(body);
  if (!parsed.success) return agentErrorResponse(validationResponse(parsed.error));
  const headers = { "cache-control": "no-store" };
  const limited = await enforceAuthRequestLimit(request, "agent-key-reveal", { email: user.email });
  if (limited) return agentErrorResponse(limited);
  try {
    if (!await isAccountPassword(request.headers, parsed.data.password)) {
      return Response.json(withAgentErrorMessage({ error: "invalid_password" }), { status: 400, headers });
    }
  } catch (error) {
    return internalErrorResponse(error, "POST v1/calorie-agent-keys/reveal");
  }
  const result = await revealCalorieAgentKey(user.profileId, parsed.data.id);
  switch (result.status) {
    case "ok": return Response.json({ token: result.token }, { headers });
    case "not_found": return Response.json(withAgentErrorMessage({ error: "not_found" }), { status: 404, headers });
    case "not_copyable": return Response.json(withAgentErrorMessage({ error: "not_copyable" }), { status: 409, headers });
    case "unreadable": return Response.json(withAgentErrorMessage({ error: "unreadable" }), { status: 409, headers });
  }
}
