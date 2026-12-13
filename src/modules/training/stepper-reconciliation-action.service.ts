import { prisma } from "@/lib/db/prisma";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { activateConfirmedReconciliationVisibilityV1 } from "@/modules/model-episodes/selection-v1-episode-ops";
import {
  confirmStepperReconciliationV1,
  rejectStepperReconciliationV1,
} from "./stepper-reconciliation.service";

/**
 * Reject a group. The core service persists the affected workout energy
 * invalidation in its own transaction; no Active Energy is replayed or
 * published inline. Readers see the model as stale until the Training worker
 * recalculates on its daily slot or a manual recalculation.
 */
export async function rejectStepperReconciliationAndPublishV1(input: {
  profileId: number;
  groupId: number;
}): Promise<{ modelPublicationStatus: "stale" }> {
  const profileId = requireProfileId(input.profileId);
  await rejectStepperReconciliationV1(prisma, { ...input, profileId });
  return { modelPublicationStatus: "stale" };
}

/**
 * Confirm a bidirectional reconciliation match. Ordinary confirmation persists
 * the candidate and affected workout energy invalidation only; visibility is
 * activated solely when the caller explicitly authorizes it, and only after
 * the confirmation has committed. Active Energy is never published inline.
 */
export async function confirmStepperReconciliationAndActivateV1(input: {
  profileId: number;
  manualWorkoutId: number;
  garminWorkoutId: number;
  activateVisibility?: boolean;
  generationId?: string;
}): Promise<{ activated: boolean; modelPublicationStatus: "stale" }> {
  const profileId = requireProfileId(input.profileId);
  await confirmStepperReconciliationV1(prisma, {
    profileId,
    manualWorkoutId: input.manualWorkoutId,
    garminWorkoutId: input.garminWorkoutId,
  });
  const activated = input.activateVisibility === true;
  if (activated) {
    const generationId = input.generationId
      ?? `recon-${input.manualWorkoutId}-${input.garminWorkoutId}`;
    await activateConfirmedReconciliationVisibilityV1({
      client: prisma,
      profileId,
      generationId,
      manualWorkoutId: input.manualWorkoutId,
      garminWorkoutId: input.garminWorkoutId,
    });
  }
  return { activated, modelPublicationStatus: "stale" };
}
