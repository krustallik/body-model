import type { PrismaClient } from "@prisma/client";
import { resolveHealthSyncPreferences, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";

/** Switches and step length that decide which walking distance the model sees. */
export async function readModelWalkingDistanceSettings(
  client: Partial<Pick<PrismaClient, "profile">>,
  profileId: number,
): Promise<{ preferences: HealthSyncPreferences; stepLengthCm: number | null }> {
  const row = client.profile
    ? await client.profile.findUnique({ where: { id: profileId }, select: { healthSyncPreferences: true, stepLengthCm: true } })
    : null;
  return {
    preferences: resolveHealthSyncPreferences(row?.healthSyncPreferences),
    stepLengthCm: row?.stepLengthCm?.toNumber() ?? null,
  };
}
