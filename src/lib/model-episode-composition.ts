import { prisma } from "@/lib/db/prisma";
import { ModelEpisodeRepository, type ModelDatabaseClient } from "@/modules/model-episodes/model-episode.repository";
import { resolveStrengthEnergyMassReferenceV1 } from "@/modules/training/session-mass-reference";

/** Application composition root for model episode persistence dependencies. */
export function createModelEpisodeRepository(
  profileId: number,
  client?: ModelDatabaseClient,
): ModelEpisodeRepository {
  return new ModelEpisodeRepository(profileId, client ?? prisma, resolveStrengthEnergyMassReferenceV1);
}
