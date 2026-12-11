import { z } from "zod";
import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { createCalorieAgentKey, listCalorieAgentKeys, revokeCalorieAgentKey } from "@/modules/calorie-diary/calorie-agent-keys";

export const dynamic = "force-dynamic";

const CreateSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
const RevokeSchema = z.object({ id: z.string().min(1).max(36) }).strict();

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  return Response.json({ keys: await listCalorieAgentKeys(principal.profileId) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = CreateSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const key = await createCalorieAgentKey(principal.profileId, parsed.data.name);
  return Response.json({ key }, { status: 201, headers: { "cache-control": "no-store" } });
}

export async function DELETE(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = RevokeSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const revoked = await revokeCalorieAgentKey(principal.profileId, parsed.data.id);
  return revoked ? Response.json({ revoked: true }) : Response.json({ error: "not_found" }, { status: 404 });
}
