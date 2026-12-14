import type { PrismaClient } from "@prisma/client";
import { resolveHealthSyncPreferences } from "./profile.preferences";

/** A client or an open transaction: only the profile reader is needed. */
type ProfileReader = { profile: Pick<PrismaClient["profile"], "findUnique"> };

/**
 * Whether the profile lets heart rate in. When it is off, workout energy is
 * computed as if no pulse had been recorded: the paths that need no pulse take
 * over, so the result is a little less precise but still produced. Stored
 * samples are never deleted; switching the preference back on uses them again.
 */
export async function readHeartRateEnabled(db: ProfileReader, profileId: number): Promise<boolean> {
  const row = await db.profile.findUnique({ where: { id: profileId }, select: { healthSyncPreferences: true } });
  return resolveHealthSyncPreferences(row?.healthSyncPreferences).heartRate;
}
