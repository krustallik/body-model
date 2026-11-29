import { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  POSTCOMMIT_FRESH_TEST_DATABASE_NAME,
  POSTCOMMIT_TEST_DATABASE_NAME,
  POSTCOMMIT_TEST_DATABASE_PORT,
  POSTCOMMIT_TEST_DATABASE_ROLE,
  REFACTOR_COMPARATOR_BEFORE_DATABASE_NAME,
  REFACTOR_COMPARATOR_BEFORE_DATABASE_PORT,
  REFACTOR_COMPARATOR_BEFORE_DATABASE_ROLE,
  requireIsolatedStage01Database,
} from "@/modules/training/testing/require-isolated-database";

const BASELINE_SHA = "ec204ed5ce6ac3a7c90cacb698577aa3f5fd9061";
const BASELINE_MIGRATION_COUNT = 79;
const LEGACY_BASELINE_SHA = "0f93f37dd6a4208cfc74331a0fb4c063c542c6bd";
const LEGACY_BASELINE_MIGRATION_COUNT = 74;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Multi-user migration rehearsal requires DATABASE_URL");
const target = requireIsolatedStage01Database(databaseUrl, process.env.BODYCAST_STAGE01_MODE, "test");
const postcommitTestTarget = target.host === "127.0.0.1"
  && target.port === POSTCOMMIT_TEST_DATABASE_PORT
  && target.role === POSTCOMMIT_TEST_DATABASE_ROLE
  && (target.databaseName === POSTCOMMIT_TEST_DATABASE_NAME
    || target.databaseName === POSTCOMMIT_FRESH_TEST_DATABASE_NAME);
const localComparatorTestTarget = target.host === "127.0.0.1"
  && target.port === REFACTOR_COMPARATOR_BEFORE_DATABASE_PORT
  && target.role === REFACTOR_COMPARATOR_BEFORE_DATABASE_ROLE
  && target.databaseName === REFACTOR_COMPARATOR_BEFORE_DATABASE_NAME;
if (!postcommitTestTarget && !localComparatorTestTarget) {
  throw new Error("Multi-user migration rehearsal requires its dedicated loopback PostgreSQL database");
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const prismaCli = require.resolve("prisma/build/index.js");
const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
const fixedTimestamp = "2026-01-01 00:00:00+00";
let baselineRoot: string | null = null;
let legacyRoot: string | null = null;
let beforeData = {} as Record<string, unknown>;
let beforeLifecycle: Array<Record<string, unknown>> = [];
let beforeRawFingerprint = "";
let beforeV7Fingerprint = "";
let candidateMigrationCount = 0;

function runMigrateDeploy(schemaPath: string): void {
  execFileSync(process.execPath, [prismaCli, "migrate", "deploy", "--schema", schemaPath], {
    cwd: repositoryRoot,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function readDataSnapshot(): Promise<Record<string, unknown>> {
  const [users, profiles, rawRows, results] = await Promise.all([
    prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT "id", "name", "email", "emailVerified", "createdAt", "updatedAt"
      FROM public."User" WHERE "id" IN ('phase1-upgrade-user-a', 'phase1-upgrade-user-b') ORDER BY "id"`),
    prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT "id", "userId", "locale", "sex",
        "dateOfBirth"::text AS "dateOfBirth", "heightCm"::text AS "heightCm", "createdAt", "updatedAt"
      FROM public."Profile" WHERE "id" IN (1, 2, 3) ORDER BY "id"`),
    prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT "id", "profileId", "date", "rawPayload", "createdAt", "updatedAt"
      FROM public."DailyHealthData" WHERE "id" = 991004 ORDER BY "id"`),
    prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT "id", "profileId", "date", "sourceFingerprint", "priorStateFingerprint",
        "resultFingerprint", "stateVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
        "sourceNormalizationVersion", "result", "computedAt", "createdAt", "updatedAt"
      FROM public."PhysiologyV7DailyResult" WHERE "id" BETWEEN 991000 AND 991002 ORDER BY "id"`),
  ]);
  return { users, profiles, rawRows, results };
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value) ?? "").digest("hex");
}

async function readSuccessfulMigrationNames(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<Array<{ migration_name: string }>>(`SELECT migration_name
    FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    ORDER BY migration_name`);
  return rows.map(({ migration_name }) => migration_name);
}

describe("existing multi-user database migration upgrade", () => {
  beforeAll(async () => {
    const identity = await prisma.$queryRawUnsafe<Array<{ databaseName: string; databaseUser: string }>>(
      `SELECT current_database() AS "databaseName", current_user AS "databaseUser"`,
    );
    if (identity[0]?.databaseName !== target.databaseName || identity[0]?.databaseUser !== target.role) {
      throw new Error("Migration rehearsal connected to an unexpected PostgreSQL identity");
    }
    const existingPublicObjects = await prisma.$queryRawUnsafe<Array<{ count: number }>>(`SELECT count(*)::integer AS count
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'`);
    if (existingPublicObjects[0]?.count !== 0) {
      throw new Error("Multi-user migration rehearsal database must have an empty public schema");
    }

    const existingLedger = await prisma.$queryRawUnsafe<Array<{ tableName: string | null }>>(
      `SELECT to_regclass('public._prisma_migrations')::text AS "tableName"`,
    );
    if (existingLedger[0]?.tableName) throw new Error("Multi-user migration rehearsal database must be empty");

    legacyRoot = await mkdtemp(path.join(os.tmpdir(), "bodycast-multiuser-upgrade-legacy-"));
    const legacyArchive = execFileSync("git", ["archive", LEGACY_BASELINE_SHA, "prisma/schema.prisma", "prisma/migrations"], {
      cwd: repositoryRoot,
      maxBuffer: 32 * 1024 * 1024,
    });
    execFileSync("tar", ["-x", "-f", "-", "-C", legacyRoot], { input: legacyArchive });
    const legacyMigrationNames = (await readdir(path.join(legacyRoot, "prisma", "migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    if (legacyMigrationNames.length !== LEGACY_BASELINE_MIGRATION_COUNT) {
      throw new Error(`Frozen legacy migration baseline expected ${LEGACY_BASELINE_MIGRATION_COUNT} migrations; found ${legacyMigrationNames.length}`);
    }
    runMigrateDeploy(path.join(legacyRoot, "prisma", "schema.prisma"));
    if (JSON.stringify(await readSuccessfulMigrationNames()) !== JSON.stringify(legacyMigrationNames)) {
      throw new Error("Isolated PostgreSQL did not reach the exact 74-migration legacy baseline");
    }
    const historicalProfile = await prisma.$queryRawUnsafe<Array<{ id: number }>>(`INSERT INTO public."Profile"
      ("sex", "dateOfBirth", "heightCm", "createdAt", "updatedAt")
      VALUES ('female', DATE '1990-01-01', 170.00, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP) RETURNING "id"`);
    if (historicalProfile[0]?.id !== 1) throw new Error("Historical Profile 1 was not created in the isolated legacy baseline");

    baselineRoot = await mkdtemp(path.join(os.tmpdir(), "bodycast-multiuser-upgrade-baseline-"));
    const archive = execFileSync("git", ["archive", BASELINE_SHA, "prisma/schema.prisma", "prisma/migrations"], {
      cwd: repositoryRoot,
      maxBuffer: 32 * 1024 * 1024,
    });
    execFileSync("tar", ["-x", "-f", "-", "-C", baselineRoot], { input: archive });

    const baselineMigrationNames = (await readdir(path.join(baselineRoot, "prisma", "migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    if (baselineMigrationNames.length !== BASELINE_MIGRATION_COUNT) {
      throw new Error(`Frozen migration baseline expected ${BASELINE_MIGRATION_COUNT} migrations; found ${baselineMigrationNames.length}`);
    }

    const currentMigrationNames = (await readdir(path.join(repositoryRoot, "prisma", "migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    if (currentMigrationNames.length <= baselineMigrationNames.length) {
      throw new Error("Candidate migration tree must extend the frozen multi-user upgrade baseline");
    }
    candidateMigrationCount = currentMigrationNames.length;

    runMigrateDeploy(path.join(baselineRoot, "prisma", "schema.prisma"));
    const appliedBaseline = await readSuccessfulMigrationNames();
    if (appliedBaseline.length !== BASELINE_MIGRATION_COUNT
      || JSON.stringify(appliedBaseline) !== JSON.stringify(baselineMigrationNames)) {
      throw new Error("Isolated PostgreSQL did not reach the exact frozen single-profile migration baseline");
    }

    const profileOne = await prisma.$queryRawUnsafe<Array<{
      id: number;
      userId: string | null;
      sex: string | null;
      dateOfBirth: string | null;
      heightCm: string | null;
    }>>(
      `SELECT "id", "userId", "sex", "dateOfBirth"::text AS "dateOfBirth", "heightCm"::text AS "heightCm"
        FROM public."Profile" WHERE "id" = 1`,
    );
    if (profileOne.length !== 1 || profileOne[0]?.userId !== null
      || profileOne[0]?.sex !== "female" || profileOne[0]?.dateOfBirth !== "1990-01-01"
      || profileOne[0]?.heightCm !== "170.00") {
      throw new Error("Frozen historical Profile 1 precondition is missing or owned unexpectedly");
    }

    await prisma.$executeRawUnsafe(`INSERT INTO public."User" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES
      ('phase1-upgrade-user-a', 'Upgrade User A', 'upgrade-a@example.invalid', TRUE, TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}'),
      ('phase1-upgrade-user-b', 'Upgrade User B', 'upgrade-b@example.invalid', TRUE, TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}')`);
    const createdProfiles = await prisma.$queryRawUnsafe<Array<{ id: number; userId: string }>>(`INSERT INTO public."Profile"
      ("userId", "createdAt", "updatedAt") VALUES
      ('phase1-upgrade-user-a', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}'),
      ('phase1-upgrade-user-b', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}')
      RETURNING "id", "userId"`);
    const profilesById = [...createdProfiles].sort((left, right) => left.id - right.id);
    if (profilesById.length !== 2
      || profilesById[0]?.id !== 2 || profilesById[0]?.userId !== "phase1-upgrade-user-a"
      || profilesById[1]?.id !== 3 || profilesById[1]?.userId !== "phase1-upgrade-user-b") {
      throw new Error("Historical multi-user profiles did not receive the expected monotonic IDs");
    }
    await prisma.$executeRawUnsafe(`INSERT INTO public."DailyHealthData" ("id", "profileId", "date", "rawPayload", "createdAt", "updatedAt") VALUES
      (991004, 2, '2098-02-05', '{"fixture":"multiuser-upgrade","raw":"preserve"}'::jsonb,
        TIMESTAMP '2026-01-01 00:00:00', TIMESTAMP '2026-01-01 00:00:00')`);
    await prisma.$executeRawUnsafe(`INSERT INTO public."PhysiologyV7DailyResult" (
        "id", "profileId", "date", "sourceFingerprint", "priorStateFingerprint", "resultFingerprint",
        "stateVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
        "sourceNormalizationVersion", "result", "computedAt", "createdAt", "updatedAt"
      ) VALUES
        (991000, 1, '2097-02-01', repeat('7', 64), repeat('8', 64), repeat('9', 64),
          'bodycast-physiology-v7-state-v3', 'bodycast-physiology-daily-runtime-v7-1',
          'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
          'bodycast-v7-source-normalization-1', '{"fixture":"profile-one"}'::jsonb,
          TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}'),
        (991001, 2, '2098-02-03', repeat('a', 64), repeat('b', 64), repeat('c', 64),
          'bodycast-physiology-v7-state-v3', 'bodycast-physiology-daily-runtime-v7-1',
          'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
          'bodycast-v7-source-normalization-1', '{"fixture":"profile-two"}'::jsonb,
          TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}'),
        (991002, 3, '2098-03-04', repeat('1', 64), repeat('2', 64), repeat('3', 64),
          'bodycast-physiology-v7-state-v3', 'bodycast-physiology-daily-runtime-v7-1',
          'bodycast-physiology-range-rebuild-v7-1', 'bodycast-physiology-v7-rebuild-service-1',
          'bodycast-v7-source-normalization-1', '{"fixture":"profile-three"}'::jsonb,
          TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}')`);
    await prisma.$executeRawUnsafe(`INSERT INTO public."PhysiologyV7Lifecycle" (
        "profileId", "staleFromDate", "invalidationGeneration", "currentThroughDate",
        "productionPublishedGeneration", "unifiedPublishedGeneration", "stateVersion",
        "sourceNormalizationVersion", "dailyRuntimeVersion", "rangeRebuildVersion", "rebuildServiceVersion",
        "createdAt", "updatedAt"
      ) VALUES (2, '2100-01-01', 4, '2098-02-28', 4, 4,
        'bodycast-physiology-v7-state-v3', 'bodycast-v7-source-normalization-1',
        'bodycast-physiology-daily-runtime-v7-1', 'bodycast-physiology-range-rebuild-v7-1',
        'bodycast-physiology-v7-rebuild-service-1', TIMESTAMPTZ '${fixedTimestamp}', TIMESTAMPTZ '${fixedTimestamp}')`);

    beforeData = await readDataSnapshot();
    beforeLifecycle = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(`SELECT "profileId", "staleFromDate",
        "invalidationGeneration", "currentThroughDate"
      FROM public."PhysiologyV7Lifecycle" ORDER BY "profileId"`);
    expect(beforeLifecycle).toEqual([
      // The frozen single-user trigger still routes the Profile 2 source insert to Profile 1.
      { profileId: 1, staleFromDate: "2098-02-05", invalidationGeneration: 1, currentThroughDate: null },
      { profileId: 2, staleFromDate: "2100-01-01", invalidationGeneration: 4, currentThroughDate: "2098-02-28" },
    ]);
    beforeRawFingerprint = fingerprint(beforeData.rawRows);
    beforeV7Fingerprint = fingerprint(beforeData.results);
  }, 180_000);

  it("preserves existing users, profile ownership, raw rows, and V7 result provenance while applying forward migrations", async () => {
    runMigrateDeploy(path.join(repositoryRoot, "prisma", "schema.prisma"));

    const afterData = await readDataSnapshot();
    expect(afterData).toEqual(beforeData);
    expect(fingerprint(afterData.rawRows)).toBe(beforeRawFingerprint);
    expect(fingerprint(afterData.results)).toBe(beforeV7Fingerprint);
    expect(afterData).toMatchObject({
      users: [
        { id: "phase1-upgrade-user-a", email: "upgrade-a@example.invalid", emailVerified: true },
        { id: "phase1-upgrade-user-b", email: "upgrade-b@example.invalid", emailVerified: true },
      ],
      profiles: [
        { id: 1, userId: null, sex: "female", dateOfBirth: "1990-01-01", heightCm: "170.00" },
        { id: 2, userId: "phase1-upgrade-user-a" },
        { id: 3, userId: "phase1-upgrade-user-b" },
      ],
    });

    const lifecycle = await prisma.$queryRawUnsafe<Array<{
      profileId: number;
      staleFromDate: string | null;
      invalidationGeneration: number;
      currentThroughDate: string | null;
    }>>(`SELECT "profileId", "staleFromDate", "invalidationGeneration", "currentThroughDate"
      FROM public."PhysiologyV7Lifecycle" ORDER BY "profileId"`);
    expect(lifecycle).toEqual([
      { profileId: 1, staleFromDate: "2097-02-01", invalidationGeneration: 2, currentThroughDate: null },
      { profileId: 2, staleFromDate: "2098-02-03", invalidationGeneration: 5, currentThroughDate: "2098-02-02" },
      { profileId: 3, staleFromDate: "2098-03-04", invalidationGeneration: 1, currentThroughDate: null },
    ]);

    const migratedNames = await readSuccessfulMigrationNames();
    const candidateNames = (await readdir(path.join(repositoryRoot, "prisma", "migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(candidateNames).toHaveLength(candidateMigrationCount);
    expect(migratedNames).toEqual(candidateNames);

    runMigrateDeploy(path.join(repositoryRoot, "prisma", "schema.prisma"));
    expect(await readSuccessfulMigrationNames()).toEqual(migratedNames);
    expect(await readDataSnapshot()).toEqual(beforeData);
  }, 240_000);

  afterAll(async () => {
    await prisma.$disconnect();
    if (baselineRoot) await rm(baselineRoot, { recursive: true, force: true });
    if (legacyRoot) await rm(legacyRoot, { recursive: true, force: true });
  });
});
