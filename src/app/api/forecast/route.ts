import { readJson, validationResponse } from "@/modules/days/day.http";
import { ModelEpisodeNotFoundError, NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { getModelStatus, recalculateModelEpisode } from "@/modules/model-episodes/model-episode.service";
import { EpisodeInitializationError } from "@/modules/model-episodes/model-episode.errors";
import { modelFreshness, needsFirstModelInitialization, type ModelFreshness } from "@/modules/model-episodes/model-freshness";
import { ForecastScenarioEvidenceError, ForecastUnavailableError } from "@/modules/model-forecast/model-forecast.errors";
import { ForecastModelRequestSchema } from "@/modules/model-forecast/model-forecast.schema";
import { forecastModelEpisode } from "@/modules/model-forecast/model-forecast.service";
import { forecastQaNow } from "./qa-now";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";
import { tryAcquireOperation } from "@/lib/operation-gate";
import { isTrainingRefreshPending, isTrainingRefreshRunning, readTrainingRefreshVisibilityFence } from "@/modules/training/training-refresh-queue";
import { prisma } from "@/lib/db/prisma";
import { ActiveEnergyConvergenceBusyError } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { getSessionPrincipal } from "@/modules/auth/access";
import { getModelPrerequisitesOrNull } from "@/modules/model-episodes/model-prerequisites";

export const dynamic = "force-dynamic";

/**
 * Opening the forecast never replays history. A profile with no saved model
 * days gets a one-time first initialization; a model that is merely behind
 * is served from its last saved state, and its freshness is reported to the
 * client. Daily refresh and recovery are not started from this view path.
 */
async function ensurePersistedModelDays(profileId: number, now?: Date): Promise<void> {
  try {
    // The Training worker owns publication while its durable generation is
    // pending. Do not let forecast bootstrap publish an intermediate graph.
    if (isTrainingRefreshPending(await readTrainingRefreshVisibilityFence(prisma, profileId))) return;
    const status = await getModelStatus(profileId);
    if (!needsFirstModelInitialization(status)) return;
    try {
      await recalculateModelEpisode({ profileId, ...(now ? { now } : {}) });
    } catch (error) {
      // Strict production initialization is intentionally allowed to fail
      // here; the forecast-only bootstrap can still provide a provisional
      // result without persisting an episode or synthetic observations.
      if (!(error instanceof EpisodeInitializationError)) throw error;
    }
  } catch (error) {
    if (error instanceof NoActiveModelEpisodeError) return;
    throw error;
  }
}

/**
 * A failed recalculation is waiting for its retry. The last saved model stays
 * in use; the client shows a warning instead of silently serving it as current.
 */
async function forecastModelRefreshFailureFor(profileId: number): Promise<{ retryAt: string | null } | null> {
  const job = await prisma.trainingRefreshJob.findUnique({
    where: { profileId },
    select: { requestedGeneration: true, completedGeneration: true, lastProgressStage: true, nextAttemptAt: true },
  });
  if (!job || job.requestedGeneration <= job.completedGeneration || job.lastProgressStage !== "retry-wait") return null;
  return { retryAt: job.nextAttemptAt.toISOString() };
}

async function forecastModelFreshnessFor(profileId: number, now?: Date): Promise<ModelFreshness | null> {
  try {
    // Only a running worker lease makes the saved model intermediate. A queued write waits for the daily slot
    // while the last saved model stays valid, so its staleness band must still show.
    if (isTrainingRefreshRunning(await readTrainingRefreshVisibilityFence(prisma, profileId))) return null;
    const status = await getModelStatus(profileId);
    // The freshness note shows the latest saved day; a pending recalculation is shown separately by productionCurrent.
    return modelFreshness({ ...status, latestModeledDate: status.savedLatestModeledDate ?? status.latestModeledDate }, now ?? new Date());
  } catch (error) {
    if (error instanceof NoActiveModelEpisodeError) return null;
    throw error;
  }
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const parsed = ForecastModelRequestSchema.safeParse(body);
  if (!parsed.success) return validationResponse(parsed.error);
  const release = tryAcquireOperation(`forecast:${principal.profileId}`);
  if (!release) return Response.json({ error: "operation_in_progress" }, { status: 429, headers: { "Retry-After": "1" } });
  const now = forecastQaNow();
  try {
    await ensurePersistedModelDays(principal.profileId, now);
    const forecast = await forecastModelEpisode({ ...parsed.data, profileId: principal.profileId, ...(now ? { now } : {}) }, undefined, request.signal);
    const modelFreshnessState = await forecastModelFreshnessFor(principal.profileId, now);
    const modelRefreshFailure = await forecastModelRefreshFailureFor(principal.profileId);
    return Response.json({ ...forecast, modelFreshness: modelFreshnessState, modelRefreshFailure });
  } catch (error) {
    // The person left the page: the calculation stopped and nobody reads this answer.
    if (request.signal.aborted) return Response.json({ error: "forecast_cancelled" }, { status: 499 });
    if (error instanceof ActiveEnergyConvergenceBusyError) {
      return Response.json({ error: "model_refresh_pending" }, { status: 503, headers: { "Retry-After": "3" } });
    }
    if (error instanceof NoActiveModelEpisodeError) {
      const prerequisites = await getModelPrerequisitesOrNull(principal.profileId);
      return Response.json({ error: "no_active_episode", ...(prerequisites ? { prerequisites } : {}) }, { status: 404 });
    }
    if (error instanceof ModelEpisodeNotFoundError) return Response.json({ error: "episode_not_found" }, { status: 404 });
    if (error instanceof ForecastUnavailableError) {
      const prerequisites = await getModelPrerequisitesOrNull(principal.profileId);
      return Response.json({
        error: "forecast_unavailable",
        reason: error.reason,
        ...(prerequisites ? { prerequisites } : {}),
        message: error.reason === "missing-weight"
          ? "Додайте хоча б одне вимірювання ваги, щоб побудувати стартовий прогноз."
          : "Заповніть профіль, щоб побудувати прогноз.",
      }, { status: 422 });
    }
    if (error instanceof ForecastScenarioEvidenceError) {
      return Response.json({ error: "insufficient_scenario_evidence", message: error.message }, { status: 422 });
    }
    logEvent("error", "forecast_failed", errorDiagnosticFields(error));
    return Response.json({ error: "forecast_failed" }, { status: 500 });
  } finally {
    release();
  }
}
