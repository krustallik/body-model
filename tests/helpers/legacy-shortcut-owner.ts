import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export async function configureLegacyShortcutOwner(prisma: PrismaClient): Promise<() => Promise<void>> {
  const previousOwnerEmail = process.env.AUTH_PROFILE_ONE_OWNER_EMAIL;
  const profile = await prisma.profile.findUniqueOrThrow({
    where: { id: 1 },
    select: { userId: true, updatedAt: true },
  });

  const restoreEnvironment = () => {
    if (previousOwnerEmail === undefined) delete process.env.AUTH_PROFILE_ONE_OWNER_EMAIL;
    else process.env.AUTH_PROFILE_ONE_OWNER_EMAIL = previousOwnerEmail;
  };

  if (profile.userId !== null) {
    const owner = await prisma.user.findUnique({ where: { id: profile.userId }, select: { email: true, emailVerified: true } });
    if (!owner?.emailVerified) throw new Error("Profile 1 legacy shortcut fixture requires a verified owner.");
    process.env.AUTH_PROFILE_ONE_OWNER_EMAIL = owner.email;
    return async () => restoreEnvironment();
  }

  const userId = randomUUID();
  const email = `health-sync-owner-${userId}@example.invalid`;
  await prisma.user.create({
    data: { id: userId, name: "Health sync integration owner", email, emailVerified: true },
  });
  try {
    await prisma.profile.update({ where: { id: 1 }, data: { userId } });
    process.env.AUTH_PROFILE_ONE_OWNER_EMAIL = email;
  } catch (error) {
    await prisma.user.delete({ where: { id: userId } });
    restoreEnvironment();
    throw error;
  }

  return async () => {
    try {
      await prisma.profile.update({ where: { id: 1 }, data: { userId: null, updatedAt: profile.updatedAt } });
      await prisma.user.delete({ where: { id: userId } });
    } finally {
      restoreEnvironment();
    }
  };
}
