import type { PrismaClient } from "@prisma/client";

type ProfileReader = { profile: Pick<PrismaClient["profile"], "findUnique"> };

/**
 * Whether this profile counts fibre. Off unless the profile switched it on, and also off for a profile that cannot be
 * read, so a missing row never turns fibre accounting on. Everything that writes fibre reads the flag here, in the
 * same transaction as the write.
 */
export async function readFibreTracking(db: ProfileReader, profileId: number): Promise<boolean> {
  const row = await db.profile.findUnique({ where: { id: profileId }, select: { fibreTracking: true } });
  return row?.fibreTracking === true;
}
