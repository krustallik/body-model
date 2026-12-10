import { EpisodeInitializationError, NoActiveModelEpisodeError } from "./model-episode.errors";

/**
 * Initialization reasons that mean the profile lacks the history or profile data a model needs.
 * Repeating the attempt sooner cannot change that, so the refresh waits for the next daily slot.
 */
const AWAITING_DATA_INITIALIZATION_REASONS: ReadonlySet<string> = new Set([
  "profile-missing",
  "insufficient-baseline-data",
  "insufficient-weight-bia",
  "model-data-unavailable",
]);

/** Classifies a completed refresh attempt that has no modeled output to continue from. */
export function modelDataUnavailableError(input: {
  initializationStatus?: string | null;
  latestModeledDate: string | null;
}): EpisodeInitializationError | null {
  if (input.initializationStatus === "insufficient" || input.latestModeledDate === null) {
    return new EpisodeInitializationError("model-data-unavailable");
  }
  return null;
}

/** True when a refresh cannot build the model yet because the profile has no usable data. */
export function isAwaitingModelDataError(error: unknown): boolean {
  if (error instanceof NoActiveModelEpisodeError) return true;
  return error instanceof EpisodeInitializationError && AWAITING_DATA_INITIALIZATION_REASONS.has(error.reason);
}

export type ActiveEpisodeStore<Episode extends { startDate: string }> = {
  findActive(profileId: number): Promise<Episode | null>;
  initialize(profileId: number): Promise<Episode>;
};

/**
 * Returns the active episode and creates one when the profile has none. `created` tells the
 * caller to queue a recalculation from the new episode's start. Initialization failures propagate.
 */
export async function ensureActiveEpisode<Episode extends { startDate: string }>(
  store: ActiveEpisodeStore<Episode>,
  profileId: number,
): Promise<{ episode: Episode; created: boolean }> {
  const active = await store.findActive(profileId);
  if (active) return { episode: active, created: false };
  return { episode: await store.initialize(profileId), created: true };
}
