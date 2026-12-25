import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
  UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
} from "@/model/unified-experimental-physiology-v1/contracts";
import { requireProfileId } from "@/modules/profile/profile-scope";
import { rebuildUnifiedExperimentalPhysiologyStateV1 } from "./unified-experimental-physiology-state.service";

const ON_V3 = {
  unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V3_REVISION,
  unifiedRolloutEpoch: 0,
} as const;

/** True for a profile that has not been recalculated since V4 became the version for everyone. */
export async function isAwaitingUnifiedV4(
  profileId: number,
  client: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<boolean> {
  return await client.physiologyV7Lifecycle.count({ where: { profileId, ...ON_V3 } }) > 0;
}

/**
 * The ordinary publication of a recalculation. V4 is the version for every profile (owner decision,
 * 2026-12-25), so a profile still on V3 changes its target first. Its saved rows then carry another
 * revision than the target, and the rebuild replays the whole history once instead of a suffix.
 */
export async function publishUnifiedV4State(
  input: Omit<Parameters<typeof rebuildUnifiedExperimentalPhysiologyStateV1>[0], "targetRevision" | "rolloutEpoch">,
): Promise<void> {
  const client = input.client ?? prisma;
  await client.physiologyV7Lifecycle.updateMany({
    where: { profileId: requireProfileId(input.profileId), ...ON_V3 },
    data: {
      unifiedTargetRevision: UNIFIED_EXPERIMENTAL_PHYSIOLOGY_V4_REVISION,
      unifiedRolloutEpoch: 1,
      unifiedPublishedRolloutEpoch: null,
      unifiedPublishedGeneration: null,
    },
  });
  await rebuildUnifiedExperimentalPhysiologyStateV1(input);
}
