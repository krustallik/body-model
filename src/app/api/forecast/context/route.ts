import { reportInternalError } from "@/lib/http/internal-error";
import { getSessionPrincipal } from "@/modules/auth/access";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { getModelPrerequisitesOrNull } from "@/modules/model-episodes/model-prerequisites";
import {
  ForecastContextTrainingRefreshPendingError,
} from "@/modules/model-forecast/model-forecast.errors";
import { getForecastContext } from "@/modules/model-forecast/model-forecast.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const locale = new URL(request.url).searchParams.get("locale") === "uk" ? "uk" : "en";
  try {
    return Response.json(await getForecastContext({ profileId: principal.profileId, locale }));
  } catch (error) {
    if (error instanceof NoActiveModelEpisodeError) {
      const prerequisites = await getModelPrerequisitesOrNull(principal.profileId);
      return Response.json({ error: "no_active_episode", ...(prerequisites ? { prerequisites } : {}) }, { status: 404 });
    }
    if (error instanceof ForecastContextTrainingRefreshPendingError) {
      return Response.json({ error: "training_refresh_pending" }, { status: 503 });
    }
    reportInternalError(error, "GET forecast/context");
    return Response.json({ error: "context_failed" }, { status: 500 });
  }
}
