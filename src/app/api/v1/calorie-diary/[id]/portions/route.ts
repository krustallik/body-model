import { getSessionPrincipal } from "@/modules/auth/access";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";

export const dynamic = "force-dynamic";
const idFrom = (value: string): number | null => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

// The catalog portions an entry can switch to, for the editor's measure list.
export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const id = idFrom((await context.params).id);
  if (id === null) return Response.json({ error: "not_found" }, { status: 404 });
  const portions = await calorieDiaryService.portionsForEntry(principal.profileId, id);
  return portions ? Response.json({ portions }, { headers: { "cache-control": "no-store" } }) : Response.json({ error: "not_found" }, { status: 404 });
}
