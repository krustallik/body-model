import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { AGENT_POLICY_VERSION } from "./agent-policy";

export async function hasAcceptedAgentPolicy(keyId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ accepted: boolean }>>(Prisma.sql`
    SELECT "policyVersion" = ${AGENT_POLICY_VERSION} AS accepted FROM "CalorieAgentKey"
    WHERE id = ${keyId} AND "revokedAt" IS NULL
  `);
  return rows[0]?.accepted === true;
}

export async function acceptAgentPolicy(keyId: string, version: string): Promise<boolean> {
  if (version !== AGENT_POLICY_VERSION) return false;
  const count = await prisma.$executeRaw(Prisma.sql`
    UPDATE "CalorieAgentKey" SET "policyVersion" = ${version}, "policyAcceptedAt" = NOW()
    WHERE id = ${keyId} AND "revokedAt" IS NULL
  `);
  return count === 1;
}