import { rebuildRelativeMuscleEpisodeTrajectories } from "./relative-muscle-shadow-core.service";

/** Rebuilds episode-owned daily and cumulative Relative Muscle shadow rows. */
export async function recordExperimentalSkeletalMuscleDeltaShadow(input: {
  date: string;
  profileId: number;
}): Promise<void> {
  await rebuildRelativeMuscleEpisodeTrajectories({ profileId: input.profileId, fromDate: input.date });
}
