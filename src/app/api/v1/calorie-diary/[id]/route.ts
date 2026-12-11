import { getSessionPrincipal, isTrustedOrigin, originRejected } from "@/modules/auth/access";
import { readJson, validationResponse } from "@/modules/days/day.http";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { DiaryPatchSchema } from "@/modules/calorie-diary/calorie-diary.schema";

export const dynamic = "force-dynamic";
const idFrom = (value: string): number | null => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const id = idFrom((await context.params).id);
  if (id === null) return Response.json({ error: "not_found" }, { status: 404 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = DiaryPatchSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    const entry = await calorieDiaryService.updateAmount(principal.profileId, id, parsed.data.amount);
    return entry ? Response.json({ entry }, { headers: { "cache-control": "no-store" } }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!isTrustedOrigin(request)) return originRejected();
  const id = idFrom((await context.params).id);
  if (id === null) return Response.json({ error: "not_found" }, { status: 404 });
  try {
    const deleted = await calorieDiaryService.delete(principal.profileId, id);
    return deleted ? new Response(null, { status: 204 }) : Response.json({ error: "not_found" }, { status: 404 });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
