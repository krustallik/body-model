import { prisma } from "@/lib/db/prisma";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { rejectStepperReconciliationV1 } from "./stepper-reconciliation.service";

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
