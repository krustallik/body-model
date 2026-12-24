import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";
import { addCalendarDays, latestCompletedLocalDate } from "@/modules/model-episodes/model-calendar";
import { buildSimulationDays, eligibleHistoricalDonors } from "@/modules/model-episodes/simulation-input-builder";
import type { ForecastBehaviorDay } from "./forecast.types";
import { projectReliableForecastBehaviorDay } from "./model-forecast.service";
import {
  newestCompleteDays,
  RECENT_HABITS_ACTIVITY_WINDOW_DAYS,
  RECENT_HABITS_MAX_LOOKBACK_DAYS,
  recentIntake,
  recentWindowSpanDays,
  summarizeRecentHabits,
  type RecentHabitsSummary,
} from "./recent-habits";

/**
 * Read-only: the planning-form values implied by the person's last complete
 * days. It reuses the exact donor eligibility of the forecast engine, so a day
 * that could not seed a forecast never shapes the suggested plan either.
 *
 * It averages the newest complete days. Incomplete days are skipped and the
 * window reaches further back to make up the count, so a gap never shrinks the
 * average and never reduces it below the usual 14 complete days of food.
 */
export async function getRecentHabits(
  input: { profileId: number; now?: Date },
  client: PrismaClient = prisma,
): Promise<RecentHabitsSummary> {
  const episodes = createModelEpisodeRepository(input.profileId, client);
  const episode = await episodes.getActive();
  if (!episode) throw new NoActiveModelEpisodeError();
  const latestCompletedDate = latestCompletedLocalDate(input.now ?? new Date(), episode.timezone);
  const from = addCalendarDays(latestCompletedDate, -(RECENT_HABITS_MAX_LOOKBACK_DAYS - 1));
  const days = buildSimulationDays({
    from,
    to: latestCompletedDate,
    sources: await episodes.loadSources(from, latestCompletedDate),
    baselineNutritionFallback: episode.baselineNutritionFallback,
    nutritionGapPolicy: { maxBridgeDays: episode.nutritionMaxBridgeDays },
    modelVersion: episode.modelVersion,
  });
  const complete = newestCompleteDays(
    eligibleHistoricalDonors(episode.modelVersion, days)
      .map((day) => ({ date: day.input.date, behavior: projectReliableForecastBehaviorDay(day) }))
      .filter((entry): entry is { date: string; behavior: ForecastBehaviorDay } => entry.behavior !== null),
    RECENT_HABITS_ACTIVITY_WINDOW_DAYS,
  );
  const donors = newestCompleteDays(complete);
  const oldestUsed = donors[donors.length - 1]?.date ?? latestCompletedDate;
  const windowDays = recentWindowSpanDays(oldestUsed, latestCompletedDate);
  const summary = summarizeRecentHabits(
    donors.map((entry) => entry.behavior), windowDays, complete.map((entry) => entry.behavior),
  );
  if (summary.status !== "ok") return summary;
  return {
    ...summary,
    intake: recentIntake(donors.map(({ date, behavior }) => ({ date, caloriesKcal: behavior.nutrition.caloriesKcal }))),
  };
}
