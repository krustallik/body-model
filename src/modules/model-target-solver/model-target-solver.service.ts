import { type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { ModelEpisodeNotFoundError, NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { latestCompletedLocalDate } from "@/modules/model-episodes/model-calendar";
import { prepareModelForecast } from "@/modules/model-forecast/model-forecast.service";
import { readLatestSavedModelDay } from "@/modules/model-forecast/latest-saved-model-day";
import type { ForecastModelRequest } from "@/modules/model-forecast/model-forecast.schema";
import { TargetSolverRequestSchema } from "./target-solver.schema";
import { solveWeightTarget } from "./target-solver";
import { goalHorizonDays } from "./goal-date";
import type { TargetSolverRequest } from "./target-solver.types";

export async function solveModelEpisodeTarget(
  request: TargetSolverRequest & { profileId: number; now?: Date },
  client: PrismaClient = prisma,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
) {
  const { now, profileId, ...requestBody } = request;
  const parsed = TargetSolverRequestSchema.parse(requestBody) as TargetSolverRequest;
  const episodes = createModelEpisodeRepository(profileId, client);
  const episode = parsed.episodeId === undefined
    ? await episodes.getActive() : await episodes.getById(parsed.episodeId);
  if (!episode) {
    if (parsed.episodeId === undefined) throw new NoActiveModelEpisodeError();
    throw new ModelEpisodeNotFoundError();
  }
  const latestCompletedDate = latestCompletedLocalDate(now ?? new Date(), episode.timezone);
  // The goal must lie after the latest completed day, and the horizon counts from where the forecast
  // starts: the latest saved day, which can be behind the calendar.
  goalHorizonDays(latestCompletedDate, parsed.goal.goalDate);
  const savedDay = await readLatestSavedModelDay(client, episode, latestCompletedDate);
  const horizonDays = goalHorizonDays(savedDay?.date ?? latestCompletedDate, parsed.goal.goalDate);
  // Every candidate plan starts from the same saved model, so it is read once for the whole search.
  let prepared: ReturnType<typeof prepareModelForecast> | null = null;
  return solveWeightTarget({
    request: parsed,
    horizonDays,
    onProgress: options.onProgress,
    evaluateForecast: async ({ scenario, pathCount }) => {
      const plan = {
        scenario: scenario as unknown as ForecastModelRequest["scenario"],
        config: { ...parsed.forecastConfig, pathCount },
      };
      const model = await (prepared ??= prepareModelForecast({
        profileId, episodeId: parsed.episodeId, horizonDays, seed: parsed.seed, now, ...plan,
      }, client));
      const evaluation = "run" in model ? await model.run(plan, options.signal) : model;
      return "result" in evaluation ? {
        forecast: evaluation.result,
        initialPhysiologicalBodyWeightKg: evaluation.initialPhysiologicalBodyWeightKg,
        terminalPhysiologicalBodyWeightSamplesKg: evaluation.terminalPhysiologicalBodyWeightSamplesKg,
      } : evaluation;
    },
  });
}
