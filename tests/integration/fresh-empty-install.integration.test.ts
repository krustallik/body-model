import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CANONICAL_EXERCISE_IDENTITIES } from "@/modules/training/canonical-exercise-identity";
import {
  EMPTY_INSTALL_TEST_DATABASE_NAME,
  POSTCOMMIT_TEST_DATABASE_ROLE,
  requireIsolatedStage01Database,
} from "@/modules/training/testing/require-isolated-database";
import { REGISTRATION_CONSENT_VERSION } from "@/modules/auth/registration-consent";

vi.mock("@/modules/auth/email-flow", () => ({
  runAuthEmailFlow: async (_action: string, task: () => Promise<void>) => {
    try { await task(); } catch { /* public registration acknowledgements stay generic */ }
  },
}));

const databaseUrl = process.env.DATABASE_URL;
const schemaReferenceDumpPath = process.env.BODYCAST_SCHEMA_REFERENCE_DUMP_PATH;
const isolatedDatabase = requireIsolatedStage01Database(databaseUrl, process.env.BODYCAST_STAGE01_MODE, "test");
if (isolatedDatabase.databaseName !== EMPTY_INSTALL_TEST_DATABASE_NAME
  || isolatedDatabase.role !== POSTCOMMIT_TEST_DATABASE_ROLE) {
  throw new Error("Fresh empty-install integration requires its dedicated isolated PostgreSQL database");
}
if (!schemaReferenceDumpPath || !process.env.BODYCAST_TEST_PSQL_CONTAINER) {
  throw new Error("Fresh empty-install integration requires its normal-migration schema dump and isolated PostgreSQL service container");
}

const parsedDatabaseUrl = new URL(databaseUrl!);
const isolatedPostgresArgs = [
  "--host", "127.0.0.1",
  "--username", decodeURIComponent(parsedDatabaseUrl.username),
  "--dbname", decodeURIComponent(parsedDatabaseUrl.pathname.slice(1)),
];

function runPostgresTool(tool: "pg_dump" | "pg_restore", args: string[], input?: Buffer): Buffer {
  return execFileSync("docker", [
    "exec", "--interactive", "--env", "PGPASSWORD", process.env.BODYCAST_TEST_PSQL_CONTAINER!, tool, ...args,
  ], {
    env: { ...process.env, PGPASSWORD: decodeURIComponent(parsedDatabaseUrl.password) },
    input,
    maxBuffer: 128 * 1024 * 1024,
    timeout: 120_000,
  });
}

function normalizeSchemaDump(sql: string): string {
  return sql.replace(/\r\n?/g, "\n").split("\n").filter((line) => (
    !/^\\(?:un)?restrict\s+\S+$/.test(line)
    && !/^-- (?:Dumped from|Dumped by|Started on|Completed on) /.test(line)
  )).join("\n").trimEnd() + "\n";
}

function normalizeDatabaseValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(normalizeDatabaseValue);
  if (value && typeof value === "object") {
    if (typeof (value as { toFixed?: unknown }).toFixed === "function") return String(value);
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, normalizeDatabaseValue(entry)]));
  }
  return value;
}

function normalizeRows<T extends object>(rows: T[]): unknown[] {
  return rows.map(normalizeDatabaseValue);
}

async function readCurrentMigrationTree(): Promise<Array<{ name: string; checksum: string }>> {
  const entries = await readdir(path.resolve("prisma/migrations"), { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  return Promise.all(names.map(async (name) => ({
    name,
    checksum: createHash("sha256").update(await readFile(path.resolve("prisma/migrations", name, "migration.sql"))).digest("hex"),
  })));
}

const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const mailbox = new Map<string, string>();
const createdUserIds = new Set<string>();
const createdProfileIds = new Set<number>();
const origin = "http://localhost:3000";
let registrationStart: typeof import("@/app/api/registration/start/route").POST;
let registrationVerify: typeof import("@/app/api/auth/[...all]/route").POST;

function request(path: string, body: unknown, ip: string): Request {
  return new Request(`${origin}${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

async function registerNormally(email: string, name: string, ip: string) {
  const response = await registrationStart(request("/api", { email, name, consentAccepted: true, consentVersion: REGISTRATION_CONSENT_VERSION }, ip));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ requestReceived: true });

  const pending = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true, emailVerified: true, profile: { select: { id: true } } },
  });
  createdUserIds.add(pending.id);
  expect(pending).toMatchObject({ emailVerified: false, profile: null });

  const otp = mailbox.get(email);
  if (!otp) throw new Error("Isolated email provider did not capture the verification code");
  const verified = await registrationVerify(request("/api/auth/email-otp/verify-email", { email, otp }, ip));
  expect(verified.status).toBe(200);

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: pending.id },
    select: { id: true, emailVerified: true, profile: { select: { id: true, userId: true, sex: true, dateOfBirth: true, heightCm: true } } },
  });
  if (!user.profile) throw new Error("Ordinary email registration did not provision its Profile");
  createdProfileIds.add(user.profile.id);
  expect(user.emailVerified).toBe(true);
  expect(user.profile).toMatchObject({ userId: user.id, sex: null, dateOfBirth: null, heightCm: null });
  return { user, profile: user.profile };
}

describe("fresh empty PostgreSQL install and ordinary multi-user registration", () => {
  beforeAll(async () => {
    process.env.IOS_SHORTCUT_API_KEY = "isolated-empty-install-shortcut-key";
    process.env.BETTER_AUTH_SECRET = "isolated-empty-install-auth-secret-32-chars";
    process.env.BETTER_AUTH_URL = origin;
    process.env.AUTH_TRUSTED_ORIGINS = origin;
    process.env.AUTH_TRUSTED_PROXIES = "127.0.0.1/32";
    process.env.AUTH_PUBLIC_REGISTRATION_ENABLED = "true";
    process.env.AUTH_PROFILE_ONE_BOOTSTRAP_ENABLED = "false";
    delete process.env.AUTH_PROFILE_ONE_OWNER_EMAIL;
    process.env.BREVO_API_KEY = "isolated-test-provider-key";
    process.env.BREVO_SENDER_EMAIL = "noreply@example.invalid";
    process.env.BREVO_SENDER_NAME = "BodyCast Test";
    process.env.AUTH_EMAIL_DAILY_LIMIT = "1000";
    process.env.AUTH_EMAIL_PUBLIC_OTP_DAILY_LIMIT = "500";

    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { to?: Array<{ email: string }>; textContent?: string };
      const email = payload.to?.[0]?.email?.toLowerCase();
      const otp = payload.textContent?.match(/Код:\s*(\d{6})/)?.[1];
      if (email && otp) mailbox.set(email, otp);
      return new Response(JSON.stringify({ messageId: "isolated-provider-accepted" }), { status: 201 });
    }));

    await prisma.$connect();
    const [identity] = await prisma.$queryRaw<Array<{ databaseName: string; databaseUser: string }>>`
      SELECT current_database() AS "databaseName", current_user AS "databaseUser"
    `;
    if (identity?.databaseName !== isolatedDatabase.databaseName || identity.databaseUser !== isolatedDatabase.role) {
      throw new Error("Fresh install integration connected outside its isolated PostgreSQL identity");
    }
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.profile.count()).toBe(0);
    expect(await prisma.exerciseCatalog.count()).toBe(0);
    expect(await prisma.dailyHealthData.count()).toBe(0);
    expect(await prisma.workout.count()).toBe(0);
    const [sequence] = await prisma.$queryRaw<Array<{ lastValue: bigint; isCalled: boolean }>>`
      SELECT last_value AS "lastValue", is_called AS "isCalled" FROM public.profile_id_seq
    `;
    expect(sequence).toMatchObject({ lastValue: BigInt(1), isCalled: false });

    ({ POST: registrationStart } = await import("@/app/api/registration/start/route"));
    ({ POST: registrationVerify } = await import("@/app/api/auth/[...all]/route"));
  });

  afterAll(async () => {
    if (createdProfileIds.size) {
      await prisma.exerciseCatalog.deleteMany({ where: { profileId: { in: [...createdProfileIds] } } });
      await prisma.profile.deleteMany({ where: { id: { in: [...createdProfileIds] } } });
    }
    if (createdUserIds.size) await prisma.user.deleteMany({ where: { id: { in: [...createdUserIds] } } });
    await prisma.$disconnect();
  });

  it("creates two independent profiles and catalogs without a bootstrap identity", async () => {
    const first = await registerNormally("fresh-one@example.invalid", "First User", "198.51.100.11");
    const second = await registerNormally("fresh-two@example.invalid", "Second User", "198.51.100.12");

    expect(first.profile.id).toBe(1);
    expect(second.profile.id).toBe(2);
    expect(first.profile.userId).not.toBe(second.profile.userId);
    expect(await prisma.user.count()).toBe(2);
    expect(await prisma.profile.count()).toBe(2);

    const catalog = await prisma.exerciseCatalog.findMany({
      where: { profileId: { in: [first.profile.id, second.profile.id] } },
      select: { profileId: true, stableKey: true, name: true },
      orderBy: [{ stableKey: "asc" }, { name: "asc" }],
    });
    const firstCatalog = catalog.filter(({ profileId }) => profileId === first.profile.id);
    const secondCatalog = catalog.filter(({ profileId }) => profileId === second.profile.id);
    const canonicalCatalog = new Map(CANONICAL_EXERCISE_IDENTITIES.map(({ stableKey, displayName }) => [stableKey, displayName]));
    expect(firstCatalog).toHaveLength(CANONICAL_EXERCISE_IDENTITIES.length);
    expect(secondCatalog).toHaveLength(CANONICAL_EXERCISE_IDENTITIES.length);
    expect(new Map(firstCatalog.map(({ stableKey, name }) => [stableKey, name]))).toEqual(canonicalCatalog);
    expect(new Map(secondCatalog.map(({ stableKey, name }) => [stableKey, name]))).toEqual(canonicalCatalog);
    expect(firstCatalog.every(({ stableKey }) => Boolean(stableKey))).toBe(true);
    expect(catalog.every(({ profileId }) => [first.profile.id, second.profile.id].includes(profileId))).toBe(true);

    expect(await prisma.dailyHealthData.count()).toBe(0);
    expect(await prisma.workout.count()).toBe(0);
  });

  it("matches the ordinary migration schema and confirms all migrations are applied exactly once", async () => {
    const referenceSchema = await readFile(schemaReferenceDumpPath!, "utf8");
    const installedSchema = runPostgresTool("pg_dump", [
      "--schema-only", "--no-owner", "--no-privileges", "--exclude-table=public._prisma_migrations", ...isolatedPostgresArgs,
    ]).toString("utf8");
    expect(normalizeSchemaDump(installedSchema)).toBe(normalizeSchemaDump(referenceSchema));

    const migrations = await readCurrentMigrationTree();
    const ledger = async () => prisma.$queryRaw<Array<{
      name: string;
      checksum: string;
      finishedAt: Date | null;
      rolledBackAt: Date | null;
    }>>`
      SELECT migration_name AS name, checksum, finished_at AS "finishedAt", rolled_back_at AS "rolledBackAt"
      FROM public."_prisma_migrations"
      ORDER BY migration_name
    `;
    const before = await ledger();
    expect(before.map(({ name, checksum, finishedAt, rolledBackAt }) => ({
      name, checksum, finished: finishedAt !== null, rolledBack: rolledBackAt !== null,
    }))).toEqual(migrations.map(({ name, checksum }) => ({ name, checksum, finished: true, rolledBack: false })));

    const prismaCli = path.resolve("node_modules/prisma/build/index.js");
    const deploy = execFileSync(process.execPath, [prismaCli, "migrate", "deploy", "--schema", path.resolve("prisma/schema.prisma")], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(deploy).toContain("No pending migrations to apply.");
    const after = await ledger();
    expect(after).toEqual(before);
  }, 120_000);

  it("restores registered user, profile, catalog, and migration ledger from a custom-format backup", async () => {
    const profileId = [...createdProfileIds][0];
    if (profileId === undefined) throw new Error("Registration fixture was not created before backup verification");
    const ownershipSnapshot = async () => ({
      users: normalizeRows(await prisma.user.findMany({
        where: { id: { in: [...createdUserIds] } },
        orderBy: { id: "asc" },
      })),
      profiles: normalizeRows(await prisma.profile.findMany({
        where: { id: { in: [...createdProfileIds] } },
        orderBy: { id: "asc" },
      })),
    });
    const catalogSnapshot = async () => normalizeRows(await prisma.exerciseCatalog.findMany({
      where: { profileId: { in: [...createdProfileIds] } },
      orderBy: [{ profileId: "asc" }, { id: "asc" }],
    }));
    const beforeOwnership = await ownershipSnapshot();
    const beforeCatalog = await catalogSnapshot();
    const beforeLedger = await prisma.$queryRaw<Array<{ name: string; checksum: string }>>`
      SELECT migration_name AS name, checksum FROM public."_prisma_migrations" ORDER BY migration_name
    `;
    const backup = runPostgresTool("pg_dump", [
      "--format=custom", "--no-owner", "--no-privileges", ...isolatedPostgresArgs,
    ]);
    expect(backup.length).toBeGreaterThan(0);
    expect(runPostgresTool("pg_restore", ["--list"], backup).toString("utf8"))
      .toContain("_prisma_migrations");

    await prisma.profile.update({ where: { id: profileId }, data: { heightCm: 177 } });
    await prisma.$disconnect();
    try {
      runPostgresTool("pg_restore", [
        "--exit-on-error", "--clean", "--if-exists", "--no-owner", "--no-privileges", "--single-transaction", ...isolatedPostgresArgs,
      ], backup);
    } finally {
      await prisma.$connect();
    }

    expect(await prisma.user.count()).toBe(2);
    expect(await prisma.profile.count()).toBe(2);
    expect(await prisma.exerciseCatalog.count()).toBe(CANONICAL_EXERCISE_IDENTITIES.length * 2);
    expect(await prisma.profile.findUniqueOrThrow({ where: { id: profileId }, select: { heightCm: true } }))
      .toEqual({ heightCm: null });
    expect(await ownershipSnapshot()).toEqual(beforeOwnership);
    expect(await catalogSnapshot()).toEqual(beforeCatalog);
    expect(await prisma.$queryRaw<Array<{ name: string; checksum: string }>>`
      SELECT migration_name AS name, checksum FROM public."_prisma_migrations" ORDER BY migration_name
    `).toEqual(beforeLedger);
  }, 120_000);
});
