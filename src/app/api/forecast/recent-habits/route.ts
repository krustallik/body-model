import { reportInternalError } from "@/lib/http/internal-error";
import { getSessionPrincipal } from "@/modules/auth/access";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { getRecentHabits } from "@/modules/model-forecast/recent-habits.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json(await getRecentHabits({ profileId: principal.profileId }));
  } catch (error) {
    if (error instanceof NoActiveModelEpisodeError) return Response.json({ error: "no_active_episode" }, { status: 404 });
    reportInternalError(error, "GET forecast/recent-habits");
    return Response.json({ error: "recent_habits_failed" }, { status: 500 });
  }
}
