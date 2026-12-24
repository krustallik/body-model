import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { ACCOUNT_DELETE_ORDER, type AccountExportTable } from "./account-tables";

const PAGE_ROWS = 2_000;
const DELETE_TIMEOUT_MS = 120_000;

// Every name below comes from the constant lists in `account-tables.ts`, never from a request.
const identifier = (name: string) => Prisma.raw(`"${name}"`);

export type AccountRow = Record<string, unknown> & { id: number | string };

export async function findAccount(userId: string) {
  return prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      email: true, name: true, createdAt: true,
      consents: { select: { version: true, acceptedAt: true }, orderBy: { acceptedAt: "asc" } },
    },
  });
}

export async function saveConsent(userId: string, version: string): Promise<void> {
  await prisma.userConsent.upsert({
    where: { userId_version: { userId, version } },
    create: { userId, version },
    update: {},
  });
}

/** The next rows of one table, oldest first. An empty page means the end. */
export async function readExportPage(source: AccountExportTable, profileId: number, after: AccountRow["id"] | null): Promise<AccountRow[]> {
  const column = identifier(source.column);
  const owned = source.parent
    ? Prisma.sql`t.${column} IN (SELECT "id" FROM ${identifier(source.parent)} WHERE "profileId" = ${profileId})`
    : Prisma.sql`t.${column} = ${profileId}`;
  const rows = await prisma.$queryRaw<Array<{ row: AccountRow }>>`
    SELECT to_jsonb(t) AS "row" FROM ${identifier(source.table)} t
    WHERE ${owned} ${after === null ? Prisma.empty : Prisma.sql`AND t."id" > ${after}`}
    ORDER BY t."id" LIMIT ${source.pageRows ?? PAGE_ROWS}
  `;
  return rows.map(({ row }) => row);
}

/**
 * Removes the person and everything that belongs to them, or nothing at all. Food products they added stay in the
 * shared catalogue without a link to them, because other people's diaries and searches use them.
 */
export async function deleteAccountData(account: { userId: string; email: string; profileId: number }): Promise<void> {
  const { userId, email, profileId } = account;
  await prisma.$transaction(async (tx) => {
    // Same lock order as the calculations, so a running one finishes first and a later one finds nothing.
    await tx.$queryRaw`SELECT 1 FROM "PhysiologyV7Lifecycle" WHERE "profileId" = ${profileId} FOR UPDATE`;
    await tx.$queryRaw`SELECT 1 FROM "Profile" WHERE "id" = ${profileId} FOR UPDATE`;
    await tx.$executeRaw`UPDATE "food_catalog_products" SET "profile_id" = NULL WHERE "profile_id" = ${profileId}`;
    await tx.$executeRaw`UPDATE "food_catalog_corrections" SET "profile_id" = NULL WHERE "profile_id" = ${profileId}`;
    for (const table of ACCOUNT_DELETE_ORDER) {
      await tx.$executeRaw`DELETE FROM ${identifier(table)} WHERE "profileId" = ${profileId}`;
    }
    await tx.profile.delete({ where: { id: profileId } });
    // Unused one-time codes are stored under `<purpose>-otp-<email>`.
    const codeSuffix = `-otp-${email.toLowerCase()}`;
    await tx.$executeRaw`DELETE FROM "Verification" WHERE right(lower("identifier"), ${codeSuffix.length}::int) = ${codeSuffix}`;
    await tx.user.delete({ where: { id: userId } });
  }, { maxWait: 10_000, timeout: DELETE_TIMEOUT_MS });
}
