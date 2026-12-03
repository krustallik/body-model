import { prisma } from "@/lib/db/prisma";
import { publishActiveEnergyChangesV1 } from "@/modules/activity/active-energy-publication";
import { recordExperimentalStepperActiveEnergyShadowsForWorkouts } from "@/modules/profile/experimental-stepper-active-energy-shadow.service";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { rejectStepperReconciliationV1 } from "./stepper-reconciliation.service";

/** Reject a group and refresh only the profile-scoped energy candidates it affected. */
export async function rejectStepperReconciliationAndPublishV1(input: {
  profileId: number;
  groupId: number;
}): Promise<{ modelPublicationStatus: "current" | "stale" }> {
  const profileId = requireProfileId(input.profileId);
  const workoutIds = await rejectStepperReconciliationV1(prisma, { ...input, profileId });
  await recordExperimentalStepperActiveEnergyShadowsForWorkouts({ workoutIds, profileId });
  const published = await publishActiveEnergyChangesV1({
    profileId,
    activeEnergyCandidateScope: { strengthSessionIds: [], workoutIds },
  });
  return { modelPublicationStatus: published ? "current" : "stale" };
}
