import { internalErrorResponse } from "@/lib/http/internal-error";
import { validationResponse } from "@/modules/days/day.http";
import {
  ModelEpisodeNotFoundError,
  NoActiveModelEpisodeError,
} from "@/modules/model-episodes/model-episode.errors";
import { modelPrincipal } from "@/modules/model-episodes/model-http";
import { ModelHistoryQuerySchema } from "@/modules/model-episodes/model-episode.schema";
import { getModelHistory } from "@/modules/model-episodes/model-episode.service";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const principal = await modelPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  // includePending is a route-level flag, not a schema field: strip it before the strict schema check.
  const params = new URL(request.url).searchParams;
  const includePending = params.get("includePending") === "true";
  params.delete("includePending");
  const parsed = ModelHistoryQuerySchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return validationResponse(parsed.error);
  try {
    return Response.json(await getModelHistory({ ...parsed.data, profileId: principal.profileId, includePending }));
  } catch (error) {
    if (error instanceof NoActiveModelEpisodeError) {
      return Response.json({ error: "no_active_episode" }, { status: 404 });
    }
    if (error instanceof ModelEpisodeNotFoundError) {
      return Response.json({ error: "episode_not_found" }, { status: 404 });
    }
    return internalErrorResponse(error, "GET v1/model/history");
  }
}
