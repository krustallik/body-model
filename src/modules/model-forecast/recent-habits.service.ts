import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { addCalendarDays, latestCompletedLocalDate } from "@/modules/model-episodes/model-calendar";
import { buildSimulationDays, eligibleHistoricalDonors } from "@/modules/model-episodes/simulation-input-builder";
import type { ForecastBehaviorDay } from "./forecast.types";
import { projectReliableForecastBehaviorDay } from "./model-forecast.service";
import { RECENT_HABITS_WINDOW_DAYS, summarizeRecentHabits, type RecentHabitsSummary } from "./recent-habits";

/**
 * Read-only: the planning-form values implied by the person's last complete
 * days. It reuses the exact donor eligibility of the forecast engine, so a day
 * that could not seed a forecast never shapes the suggested plan either.
 */
export async function getRecentHabits(
  input: { profileId: number; now?: Date },
  client: PrismaClient = prisma,
): Promise<RecentHabitsSummary> {
  const episodes = createModelEpisodeRepository(input.profileId, client);
  const episode = await episodes.getActive();
  if (!episode) throw new NoActiveModelEpisodeError();
  const latestCompletedDate = latestCompletedLocalDate(input.now ?? new Date(), episode.timezone);
  const from = addCalendarDays(latestCompletedDate, -(RECENT_HABITS_WINDOW_DAYS - 1));
  const days = buildSimulationDays({
    from,
    to: latestCompletedDate,
    sources: await episodes.loadSources(from, latestCompletedDate),
    baselineNutritionFallback: episode.baselineNutritionFallback,
    nutritionGapPolicy: { maxBridgeDays: episode.nutritionMaxBridgeDays },
    modelVersion: episode.modelVersion,
  });
  const donors = eligibleHistoricalDonors(episode.modelVersion, days)
    .map(projectReliableForecastBehaviorDay)
    .filter((day): day is ForecastBehaviorDay => day !== null);
  return summarizeRecentHabits(donors);
}
