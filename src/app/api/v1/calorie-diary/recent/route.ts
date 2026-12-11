import { getSessionPrincipal } from "@/modules/auth/access";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ products: await calorieDiaryService.recent(principal.profileId) }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
