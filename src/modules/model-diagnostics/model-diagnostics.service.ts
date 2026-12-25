import { prisma } from "@/lib/db/prisma";
import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import { isAwaitingUnifiedV4 } from "@/modules/model-episodes/unified-v4-publication";
import { ModelRecoveryRepository } from "@/modules/model-recovery/model-recovery.repository";
import {
  isTrainingRefreshRunning,
  readTrainingRefreshVisibilityFence,
  trainingRefreshFenceChanged,
  trainingRefreshWorkerOwnsGeneration,
} from "@/modules/training/training-refresh-queue";
import { buildDiagnosticsDto, MODEL_DIAGNOSTICS_RECENT_WINDOW_DAYS } from "./model-diagnostics";
import { loadUnsavedWorkoutsSummary, ModelDiagnosticsRepository } from "./model-diagnostics.repository";

export class TrainingRefreshPendingDiagnosticsError extends Error {
  constructor() {
    super("Training model refresh is pending");
    this.name = "TrainingRefreshPendingDiagnosticsError";
  }
}

type ModelEpisodeClient = NonNullable<Parameters<typeof createModelEpisodeRepository>[1]>;

export async function getModelDiagnostics(profileId: number, client: ModelEpisodeClient = prisma) {
  if (!Number.isInteger(profileId) || profileId <= 0) throw new Error("profileId must be a positive integer");
  const trainingFence = await readTrainingRefreshVisibilityFence(client, profileId);
  const episodes = createModelEpisodeRepository(profileId, client);
  const episode = await episodes.getActive();
  if (!episode) throw new NoActiveModelEpisodeError();
  const status = await episodes.status(episode.id);
  if (!status) throw new NoActiveModelEpisodeError();
  // The saved model is read through its latest saved day. productionCurrent says whether that day is still pending recalculation.
  const latestCurrentModeledDate = status.latestModeledDate;
  const candidateWindowStart = latestCurrentModeledDate
    ? addCalendarDays(latestCurrentModeledDate, -(MODEL_DIAGNOSTICS_RECENT_WINDOW_DAYS - 1))
    : null;
  const windowStartDate = candidateWindowStart
    ? (candidateWindowStart < episode.startDate ? episode.startDate : candidateWindowStart)
    : null;
  const emptyEvidence = {
    modeledDayCount: 0, completeDayCount: 0, incompleteDayCount: 0,
    observedNutritionDayCount: 0, recordedNutritionDayCount: 0, imputedNutritionDayCount: 0,
    unresolvedNutritionDayCount: 0, weightObservationCount: 0, fullHistoryWeightObservationCount: 0,
  };
  const [evidence, recovery, awaitingForecastVersion] = await Promise.all([
    windowStartDate && latestCurrentModeledDate
      ? new ModelDiagnosticsRepository(client).loadEvidence({
        episodeId: episode.id,
        profileId: episode.profileId,
        historyStartDate: episode.startDate,
        recentFromDate: windowStartDate,
        recentToDate: latestCurrentModeledDate,
        latestModeledDate: latestCurrentModeledDate,
      })
      : Promise.resolve(emptyEvidence),
    new ModelRecoveryRepository(client).latestStatus(episode.id),
    isAwaitingUnifiedV4(profileId, client),
  ]);
  const unsavedWorkouts = episode.latestModeledDate
    ? await loadUnsavedWorkoutsSummary(client, { profileId, afterDate: episode.latestModeledDate })
    : null;
  const workerOwnsGeneration = await trainingRefreshWorkerOwnsGeneration(
    client,
    profileId,
    trainingFence?.requestedGeneration,
  );
  if ((isTrainingRefreshRunning(trainingFence) && !workerOwnsGeneration)
      || await trainingRefreshFenceChanged(client, profileId, trainingFence)) {
    // Deterministic and recovery snapshots form one composed current-state
    // response. A partial fallback could still expose the previous generation's
    // posterior or calibration as current, so fail closed for the whole read.
    throw new TrainingRefreshPendingDiagnosticsError();
  }
  return buildDiagnosticsDto({
    episode, status, evidence, windowStartDate, recovery, unsavedWorkouts,
    forecastVersionPending: awaitingForecastVersion,
  });
}
