import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import {
  getModelDiagnostics,
  TrainingRefreshPendingDiagnosticsError,
} from "@/modules/model-diagnostics/model-diagnostics.service";
import { errorKind, logEvent } from "@/lib/logger";
import { getSessionPrincipal } from "@/modules/auth/access";
import { getModelPrerequisites } from "@/modules/model-episodes/model-prerequisites";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json(await getModelDiagnostics(principal.profileId));
  } catch (error) {
    if (error instanceof TrainingRefreshPendingDiagnosticsError) {
      return Response.json({ error: "training_refresh_pending" }, { status: 503 });
    }
    if (error instanceof NoActiveModelEpisodeError) {
      // Tell the person what a first model still needs; never fail the 404 over it.
      const prerequisites = await getModelPrerequisites(principal.profileId).catch(() => null);
      return Response.json({ error: "no_active_episode", ...(prerequisites ? { prerequisites } : {}) }, { status: 404 });
    }
    logEvent("error", "diagnostics_failed", { errorType: errorKind(error) });
    return Response.json({ error: "diagnostics_failed" }, { status: 500 });
  }
}
