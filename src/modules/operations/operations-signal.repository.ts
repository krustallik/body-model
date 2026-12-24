import { prisma } from "@/lib/db/prisma";
import { ERROR_COUNT_WINDOW_MS, type OperationsSignalRow } from "./operations-signal";

export type ErrorSignal = { name: string; count: number; detail: string | null; lastSeenAt: Date };

export async function recordErrorSignals(signals: readonly ErrorSignal[]): Promise<void> {
  for (const { name, count, detail, lastSeenAt } of signals) {
    const windowStart = new Date(lastSeenAt.getTime() - ERROR_COUNT_WINDOW_MS);
    await prisma.$executeRaw`
      INSERT INTO "OperationsSignal" ("name", "kind", "occurrences", "firstSeenAt", "lastSeenAt", "lastDetail")
      VALUES (${name}, 'error', ${count}, ${lastSeenAt}, ${lastSeenAt}, ${detail})
      ON CONFLICT ("name") DO UPDATE SET
        "occurrences" = CASE WHEN "OperationsSignal"."lastSeenAt" < ${windowStart} THEN 0 ELSE "OperationsSignal"."occurrences" END + ${count},
        "lastSeenAt" = ${lastSeenAt},
        "lastDetail" = ${detail}
    `;
  }
}

export async function recordHeartbeat(name: string, at: Date): Promise<void> {
  await prisma.operationsSignal.upsert({
    where: { name },
    create: { name, kind: "heartbeat", firstSeenAt: at, lastSeenAt: at },
    update: { lastSeenAt: at },
  });
}

export async function listSignals(): Promise<OperationsSignalRow[]> {
  return prisma.operationsSignal.findMany({
    orderBy: { lastSeenAt: "desc" },
    select: { name: true, kind: true, occurrences: true, lastSeenAt: true, lastDetail: true, notifiedAt: true },
  });
}

/** Two app containers may look at the same moment; only one of them gets the row. */
export async function claimForLetter(row: OperationsSignalRow, now: Date): Promise<boolean> {
  const { count } = await prisma.operationsSignal.updateMany({
    where: { name: row.name, notifiedAt: row.notifiedAt }, data: { notifiedAt: now, occurrences: 0 },
  });
  return count === 1;
}

export async function releaseClaim(row: OperationsSignalRow, claimedAt: Date): Promise<void> {
  await prisma.operationsSignal.updateMany({
    where: { name: row.name, notifiedAt: claimedAt },
    data: { notifiedAt: row.notifiedAt, occurrences: { increment: row.occurrences } },
  });
}

/** The person who runs the site: the account behind the first profile. */
export async function findOwnerEmail(): Promise<string | null> {
  const profile = await prisma.profile.findUnique({ where: { id: 1 }, select: { user: { select: { email: true } } } });
  return profile?.user?.email ?? null;
}
