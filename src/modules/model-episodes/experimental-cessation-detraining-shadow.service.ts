import { rebuildRelativeMuscleEpisodeTrajectories } from "./relative-muscle-shadow-core.service";

/** Rebuilds both coordinated Relative Muscle trajectory rows for this date. */
export async function recordExperimentalCessationDetrainingShadow(input: {
  date: string;
  profileId: number;
}): Promise<void> {
  await rebuildRelativeMuscleEpisodeTrajectories({ profileId: input.profileId, fromDate: input.date });
}

/** Historical edits resume only from a proven exact episode-local suffix. */
export async function rebuildAuthoritativeRelativeMuscleTrajectory(input: {
  fromDate?: string;
  fromInstant?: Date;
  profileId: number;
  onCandidateProcessed?: () => Promise<void> | void;
}): Promise<void> {
  await rebuildRelativeMuscleEpisodeTrajectories(input);
}
