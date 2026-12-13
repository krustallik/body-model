import type { PrismaClient } from "@prisma/client";
import { resolveHealthSyncPreferences, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";

/**
 * The HealthSync switches as the model sees them. A switched-off field is not an
 * input: its samples are not read, so the model runs without them. With every
 * switch on (the default) nothing changes. Unknown profiles and clients without
 * a profile table read as "everything on".
 */
export async function readModelHealthSyncPreferences(
  client: Partial<Pick<PrismaClient, "profile">>,
  profileId: number,
): Promise<HealthSyncPreferences> {
  const row = client.profile
    ? await client.profile.findUnique({ where: { id: profileId }, select: { healthSyncPreferences: true } })
    : null;
  return resolveHealthSyncPreferences(row?.healthSyncPreferences);
}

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
