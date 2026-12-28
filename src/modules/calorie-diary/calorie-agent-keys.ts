import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { openAgentToken, sealAgentToken } from "./calorie-agent-key-seal";

// An agent key is stored as a hash, which checks it on every request, and as a sealed copy (sealedToken), which lets the
// owner copy it again. A key made before the sealed copy existed has none and is copied only as a prompt with a placeholder.
// The table is read and written with SQL (see the calorie-agent-key migrations), so the Prisma schema is not used here.
const TOKEN_PREFIX = "bc_agent_";
const LOOKUP_LENGTH = 20;

export type CalorieAgentKeyView = { id: string; name: string; createdAt: Date; lastUsedAt: Date | null; revokedAt: Date | null };
export type CalorieAgentKeyListItem = CalorieAgentKeyView & { canCopy: boolean };

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function parseToken(token: string): { lookupId: string; secret: string } | null {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const parts = token.slice(TOKEN_PREFIX.length).split(".");
  if (parts.length !== 2 || parts[0]?.length !== LOOKUP_LENGTH || !/^[A-Za-z0-9_-]+$/.test(parts[1] ?? "")) return null;
  return { lookupId: parts[0]!, secret: parts[1]! };
}

function newCredential() {
  const lookupId = randomBytes(15).toString("base64url").slice(0, LOOKUP_LENGTH);
  const secret = randomBytes(32).toString("base64url");
  return { lookupId, token: `${TOKEN_PREFIX}${lookupId}.${secret}`, secretHash: digest(secret) };
}

/** The profile a valid, unrevoked agent key belongs to; null for anything else. */
export async function resolveCalorieAgentKey(token: string): Promise<{ profileId: number; keyId: string } | null> {
  const parsed = parseToken(token);
  if (!parsed) return null;
  const rows = await prisma.$queryRaw<Array<{ id: string; profileId: number; secretHash: string; revoked: boolean; emailVerified: boolean | null; passwordChangeRequired: boolean | null }>>(Prisma.sql`
    SELECT k.id, k."profileId", k."secretHash", k."revokedAt" IS NOT NULL AS revoked,
           u."emailVerified", u."passwordChangeRequired"
    FROM "CalorieAgentKey" k
    JOIN "Profile" p ON p.id = k."profileId"
    LEFT JOIN "User" u ON u.id = p."userId"
    WHERE k."lookupId" = ${parsed.lookupId}
  `);
  const record = rows[0];
  if (!record || record.revoked || record.emailVerified !== true || record.passwordChangeRequired !== false) return null;
  const actual = Buffer.from(digest(parsed.secret), "hex");
  const expected = Buffer.from(record.secretHash, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  await prisma.$executeRaw(Prisma.sql`UPDATE "CalorieAgentKey" SET "lastUsedAt" = NOW() WHERE id = ${record.id} AND "revokedAt" IS NULL`);
  return { profileId: record.profileId, keyId: record.id };
}

export class CalorieAgentKeyNameTakenError extends Error {
  constructor() { super("a key with this name already exists"); this.name = "CalorieAgentKeyNameTakenError"; }
}

/** Makes a key. Names are unique per profile, ignoring case and surrounding spaces: a taken name throws. */
export async function createCalorieAgentKey(profileId: number, name: string): Promise<CalorieAgentKeyView & { token: string }> {
  const credential = newCredential();
  const id = randomUUID();
  const trimmed = name.trim();
  // Sealing throws when BETTER_AUTH_SECRET is missing, so no key is stored that its owner could not copy again.
  const sealed = sealAgentToken(credential.token);
  // One statement: the row is inserted only when no live key of this profile has the name.
  const rows = await prisma.$queryRaw<CalorieAgentKeyView[]>(Prisma.sql`
    INSERT INTO "CalorieAgentKey" (id, "profileId", "lookupId", "secretHash", name, "sealedToken")
    SELECT ${id}, ${profileId}, ${credential.lookupId}, ${credential.secretHash}, ${trimmed}, ${sealed}
    WHERE NOT EXISTS (
      SELECT 1 FROM "CalorieAgentKey"
      WHERE "profileId" = ${profileId} AND "revokedAt" IS NULL AND lower(btrim(name)) = lower(${trimmed})
    )
    RETURNING id, name, "createdAt", "lastUsedAt", "revokedAt"
  `);
  if (!rows[0]) throw new CalorieAgentKeyNameTakenError();
  return { ...rows[0], token: credential.token };
}

/** The profile's keys, newest first. A key the owner deleted is gone; a key revoked by an older version is not listed either. */
export async function listCalorieAgentKeys(profileId: number): Promise<CalorieAgentKeyListItem[]> {
  return prisma.$queryRaw<CalorieAgentKeyListItem[]>(Prisma.sql`
    SELECT id, name, "createdAt", "lastUsedAt", "revokedAt", "sealedToken" IS NOT NULL AS "canCopy"
    FROM "CalorieAgentKey"
    WHERE "profileId" = ${profileId} AND "revokedAt" IS NULL
    ORDER BY "createdAt" DESC
  `);
}

export type RevealedCalorieAgentKey =
  | { status: "ok"; token: string }
  | { status: "not_found" }
  | { status: "not_copyable" }
  | { status: "unreadable" };

/**
 * The full token of one of the caller's live keys, for copying again. A key made before sealing has no copy (not_copyable).
 * A copy that no longer opens was sealed with another BETTER_AUTH_SECRET (unreadable).
 */
export async function revealCalorieAgentKey(profileId: number, id: string): Promise<RevealedCalorieAgentKey> {
  const rows = await prisma.$queryRaw<Array<{ sealedToken: string | null }>>(Prisma.sql`
    SELECT "sealedToken" FROM "CalorieAgentKey"
    WHERE id = ${id} AND "profileId" = ${profileId} AND "revokedAt" IS NULL
  `);
  const row = rows[0];
  if (!row) return { status: "not_found" };
  if (!row.sealedToken) return { status: "not_copyable" };
  const token = openAgentToken(row.sealedToken);
  return token === null ? { status: "unreadable" } : { status: "ok", token };
}

/** Deletes the caller's own key. The key stops working at once: the next request finds no row. */
export async function deleteCalorieAgentKey(profileId: number, id: string): Promise<boolean> {
  const count = await prisma.$executeRaw(Prisma.sql`
    DELETE FROM "CalorieAgentKey" WHERE id = ${id} AND "profileId" = ${profileId}
  `);
  return count === 1;
}

/** Deletes every key of the profile, for a person who changed the password and wants all access to end. */
export async function deleteAllCalorieAgentKeys(profileId: number): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`DELETE FROM "CalorieAgentKey" WHERE "profileId" = ${profileId}`);
}
