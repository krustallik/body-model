import { internalErrorResponse } from "@/lib/http/internal-error";
import { getSessionPrincipal } from "@/modules/auth/access";
import { validationResponse } from "@/modules/days/day.http";
import { RecentSessionsQuerySchema } from "@/modules/training/training.schema";
import { trainingService } from "@/modules/training/training.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });

  const query = RecentSessionsQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) return validationResponse(query.error);
  try {
    const [sessions, totalCount] = await Promise.all([
      trainingService.listMatchAttention({
        profileId: principal.profileId,
        limit: query.data.limit,
        ...(query.data.offset !== undefined ? { offset: query.data.offset } : {}),
      }),
      trainingService.countMatchAttention(principal.profileId),
    ]);
    return Response.json({ sessions, totalCount });
  } catch (error) {
    return internalErrorResponse(error, "GET v1/training/sessions/match-attention");
  }
}
