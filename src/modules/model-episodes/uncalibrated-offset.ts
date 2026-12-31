import type { PersistedEpisode } from "./model-episode.types";

/**
 * The offset the episode started with, before any calibration. The stored
 * `personalOffsetKcalPerDay` is overwritten by every accepted fit, so using it as
 * the default would keep an old fit alive after newer data reject it.
 */
export function uncalibratedOffsetKcalPerDay(
  episode: Pick<PersistedEpisode, "personalOffsetKcalPerDay"> & Partial<Pick<PersistedEpisode, "initializationDiagnostics">>,
): number {
  const diagnostics = episode.initializationDiagnostics as
    { application?: { appliedOffsetKcalPerDay?: unknown } } | null | undefined;
  const applied = diagnostics?.application?.appliedOffsetKcalPerDay;
  return typeof applied === "number" && Number.isFinite(applied) ? applied : episode.personalOffsetKcalPerDay;
}
