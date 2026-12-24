import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";

/** Create an unverified identity with no credential until its owner proves the email, with the consent they gave. */
export async function createPendingRegistrationUser(email: string, name: string, consentVersion: string): Promise<void> {
  await prisma.user.create({
    data: {
      id: randomUUID(),
      email,
      name,
      emailVerified: false,
      consents: { create: { version: consentVersion } },
    },
  });
}

/**
 * Start the confirmation of the email again for a person who still has no Profile. Better Auth creates the Profile and
 * the session only when an address turns from unconfirmed to confirmed, so an address that was confirmed while the
 * Profile could not be created goes back to unconfirmed. The random credential of the previous flow goes too.
 */
export async function restartPendingRegistration(userId: string, removeCredential: boolean): Promise<void> {
  if (removeCredential) await prisma.account.deleteMany({ where: { userId, providerId: "credential" } });
  await prisma.user.updateMany({ where: { id: userId, emailVerified: true, profile: { is: null } }, data: { emailVerified: false } });
}
