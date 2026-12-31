import { withVersionedParameters } from "./episode-simulator-parameters";
import type { PersistedEpisode } from "./model-episode.types";
import { CURRENT_MODEL_VERSION, PREVIOUS_MODEL_VERSION } from "./model-version";

/**
 * An active v7 episode continues as the current version in place at its next
 * recalculation: the same row and start date, with its whole history replayed
 * (the version is part of the calibration fingerprint and of the resume check).
 * Older and staged versions are left as they are.
 */
export function upgradeEpisodeToCurrentModel(episode: PersistedEpisode): PersistedEpisode {
  return episode.modelVersion === PREVIOUS_MODEL_VERSION
    ? {
      ...episode,
      modelVersion: CURRENT_MODEL_VERSION,
      simulatorParameters: withVersionedParameters(episode.simulatorParameters, CURRENT_MODEL_VERSION),
    }
    : episode;
}
