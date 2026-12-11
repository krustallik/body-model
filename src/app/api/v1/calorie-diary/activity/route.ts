import { getSessionPrincipal } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { DiaryActivityQuerySchema } from "@/modules/calorie-diary/calorie-diary.schema";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const parsed = DiaryActivityQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    return Response.json(await calorieDiaryService.activity(principal.profileId, parsed.data), { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "internal_error" }, { status: 500 });
  }
}
