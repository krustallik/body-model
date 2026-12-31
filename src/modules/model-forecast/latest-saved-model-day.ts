import type { PrismaClient } from "@prisma/client";

/**
 * The saved day a forecast starts after: the latest Unified V4 row at or before
 * the latest completed local date. A missing row for that exact day (before the
 * daily refresh) moves the start back instead of blocking the forecast.
 */
export function readLatestSavedModelDay(
  client: PrismaClient,
  episode: { profileId: number; id: number },
  onOrBefore: string,
) {
  return client.unifiedExperimentalPhysiologyStateV2.findFirst({
    where: { profileId: episode.profileId, modelEpisodeId: episode.id, date: { lte: onOrBefore } },
    orderBy: { date: "desc" },
    select: { date: true, modelRevision: true, resultFingerprint: true, state: true },
  });
}
