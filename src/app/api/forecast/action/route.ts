import { readJson } from "@/modules/days/day.http";
import { initializeNewModelEpisode } from "@/modules/model-episodes/model-episode.service";
import {
  EpisodeInitializationError,
  ModelEpisodeNotFoundError,
  NoActiveModelEpisodeError,
} from "@/modules/model-episodes/model-episode.errors";
import { ModelRecoveryEvidenceError } from "@/modules/model-recovery/model-recovery.errors";
import { recoverModelEpisode } from "@/modules/model-recovery/model-recovery.service";
import { forecastQaNow } from "../qa-now";
import { errorDiagnosticFields, logEvent } from "@/lib/logger";
import { tryAcquireOperation } from "@/lib/operation-gate";
import { ActiveEnergyConvergenceBusyError } from "@/modules/model-episodes/physiology-v7-persistence.repository";
import { getSessionPrincipal } from "@/modules/auth/access";
import { prisma } from "@/lib/db/prisma";
import { enqueueManualModelRecalculationInTransaction } from "@/modules/training/training-refresh-queue";

export const dynamic = "force-dynamic";

const FORECAST_ACTIONS = new Set(["recover", "recalculate", "initialize"]);
const DEFAULT_RECOVERY_SEED = 20_260_824;

export async function GET(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const job = await prisma.trainingRefreshJob.findUnique({
    where: { profileId: principal.profileId },
    select: {
      requestedGeneration: true, completedGeneration: true, lastProgressStage: true,
      manualRecalculationGeneration: true, lastProgressAt: true, lastErrorType: true, nextAttemptAt: true, dueAt: true,
    },
  });
  if (!job) return Response.json({ state: "idle", generation: 0, completedGeneration: 0, manualRecalculationGeneration: 0 });
  const pending = job.requestedGeneration > job.completedGeneration;
  const awaitingModelData = pending && job.lastProgressStage === "awaiting-model-data";
  // A write waits for the profile's daily slot; until then the saved model is the current one.
  const scheduled = pending && job.lastProgressStage === "queued" && job.dueAt !== null && job.dueAt.getTime() > Date.now();
  const state = !pending ? "complete"
    : awaitingModelData ? "awaiting-model-data"
      : job.lastProgressStage === "retry-wait" ? "retry-wait"
      : scheduled ? "scheduled"
      : job.lastProgressStage === "claimed" || job.lastProgressStage?.includes("-") ? "running" : "queued";
  return Response.json({
    state,
    generation: job.requestedGeneration,
    completedGeneration: job.completedGeneration,
    manualRecalculationGeneration: job.manualRecalculationGeneration,
    stage: job.lastProgressStage,
    updatedAt: job.lastProgressAt?.toISOString() ?? null,
    errorType: pending ? job.lastErrorType : null,
    ...(awaitingModelData ? {
      error: "insufficient_model_data",
      message: "Для розрахунку моделі поки недостатньо даних. Додайте дані й повторіть розрахунок або дочекайтеся наступної запланованої спроби.",
    } : {}),
    retryAt: state === "retry-wait" ? job.nextAttemptAt.toISOString() : null,
    scheduledFor: state === "scheduled" && job.dueAt ? job.dueAt.toISOString() : null,
  });
}

export async function POST(request: Request): Promise<Response> {
  const principal = await getSessionPrincipal(request);
  if (!principal) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const action = (body as { action?: unknown }).action;
  if (typeof action !== "string" || !FORECAST_ACTIONS.has(action)) {
    return Response.json({ error: "invalid_action" }, { status: 400 });
  }
  const release = tryAcquireOperation(`${action}:${principal.profileId}`);
  if (!release) return Response.json({ error: "operation_in_progress" }, { status: 429, headers: { "Retry-After": "1" } });
  try {
    const now = forecastQaNow();
    if (action === "recover") {
      return Response.json(await recoverModelEpisode({ profileId: principal.profileId, seed: DEFAULT_RECOVERY_SEED, ...(now ? { now } : {}) }));
    }
    if (action === "initialize") {
      const episode = await initializeNewModelEpisode({ profileId: principal.profileId, ...(now ? { now } : {}) });
      const generation = await prisma.$transaction(async (tx) => enqueueManualModelRecalculationInTransaction(tx, {
        profileId: principal.profileId,
        dirtyFromDate: episode.startDate,
      }));
      return Response.json({
        status: "queued",
        generation,
        episodeId: episode.id,
        modelVersion: episode.modelVersion,
        startDate: episode.startDate,
      });
    }
    const episode = await prisma.modelEpisode.findFirst({
      where: { profileId: principal.profileId, active: true },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
      select: { startDate: true },
    });
    if (!episode) return Response.json({ error: "no_active_episode" }, { status: 404 });
    const generation = await prisma.$transaction(async (tx) => enqueueManualModelRecalculationInTransaction(tx, {
      profileId: principal.profileId,
      dirtyFromDate: episode.startDate,
    }));
    return Response.json({ status: "queued", generation }, { status: 202 });
  } catch (error) {
    if (error instanceof ActiveEnergyConvergenceBusyError) {
      return Response.json({ error: "model_refresh_pending" }, { status: 503, headers: { "Retry-After": "3" } });
    }
    if (error instanceof NoActiveModelEpisodeError) return Response.json({ error: "no_active_episode" }, { status: 404 });
    if (error instanceof ModelEpisodeNotFoundError) return Response.json({ error: "episode_not_found" }, { status: 404 });
    if (error instanceof ModelRecoveryEvidenceError) {
      return Response.json({ error: "insufficient_recovery_evidence", message: error.message }, { status: 422 });
    }
    if (error instanceof EpisodeInitializationError) {
      return Response.json({
        error: "initialization_failed",
        reason: error.reason,
        message: error.reason,
      }, { status: 422 });
    }
    const event = action === "recover" ? "recovery_failed"
      : action === "initialize" ? "initialization_failed"
        : "recalculation_failed";
    logEvent("error", event, errorDiagnosticFields(error));
    return Response.json({ error: event }, { status: 500 });
  } finally {
    release();
  }
}
