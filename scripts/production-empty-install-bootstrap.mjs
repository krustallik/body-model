import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readMigrationTree, verifyMigrationLedger } from "./production-empty-install-ledger.mjs";
import { psqlCompatibleDatabaseUrl } from "./production-db-target-url.mjs";

export const EMPTY_INSTALL_BASELINE = Object.freeze({
  through: "20261122140000_session_load_assessment",
  migrationPrefixSha256: "f334573295902b65cb01630cd3ac35cd49456ed8d0597ca8b43b8bf6c0eb2ba3",
  schemaSqlSha256: "56b60f65ca269750c079adf7b5f9b3dcafe4d796598636268f1e750462fd7d54",
});

export function digestEmptyInstallSchemaSql(sql) {
  if (typeof sql !== "string") fail("the schema baseline SQL is unavailable");
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n")).digest("hex");
}

function fail(message) {
  throw new Error(`Fresh empty-install bootstrap blocked: ${message}`);
}

export function selectBaselinePrefix(migrations) {
  if (!Array.isArray(migrations) || migrations.length === 0) fail("migration tree is unavailable");
  const prefix = migrations.filter(({ name }) => name <= EMPTY_INSTALL_BASELINE.through);
  if (prefix.length === 0 || prefix.at(-1)?.name !== EMPTY_INSTALL_BASELINE.through) {
    fail("the baseline boundary is absent or is no longer the end of its prefix");
  }
  const digest = createHash("sha256")
    .update(prefix.map(({ name, checksum, sourceChecksum }) => `${name}\t${sourceChecksum ?? checksum}\n`).join(""))
    .digest("hex");
  if (digest !== EMPTY_INSTALL_BASELINE.migrationPrefixSha256) {
    fail("the baseline migration prefix differs from its reviewed source tree");
  }
  return { prefix, pending: migrations.filter(({ name }) => name > EMPTY_INSTALL_BASELINE.through), digest };
}

export function assertDatabaseTarget(databaseUrl, mode, env = process.env) {
  let url;
  try { url = new URL(databaseUrl); } catch { fail("DATABASE_URL is malformed"); }
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol)) fail("DATABASE_URL is not PostgreSQL");
  const database = decodeURIComponent(url.pathname.slice(1));
  const user = decodeURIComponent(url.username);

  if (mode === "test") {
    if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)
      || !database.endsWith("_test") || user !== "bodycast_test_runner") {
      fail("tests require a loopback *_test database owned by bodycast_test_runner");
    }
    return { database, user };
  }

  if (mode === "production-empty-install" || mode === "production-empty-install-preflight"
    || mode === "isolated-populated-baseline") {
    if (url.hostname !== "db" || url.port !== "5432" || database !== "bodycast" || user !== "bodycast") {
      fail("production bootstrap is restricted to the fixed new-install Compose database endpoint");
    }
    if (!/^[1-9][0-9]*$/.test(String(env.BODYCAST_EMPTY_INSTALL_RUN_ID ?? ""))
      || !/^[a-f0-9]{40}$/.test(String(env.BODYCAST_EMPTY_INSTALL_RELEASE_SHA ?? ""))) {
      fail("the exact owner workflow run and release SHA bindings are required");
    }
    assertSupportedPsqlVersion(env.BODYCAST_EMPTY_INSTALL_PSQL_VERSION);
    if (mode === "isolated-populated-baseline" && env.BODYCAST_ISOLATED_REHEARSAL !== "1") {
      fail("populated baseline mode is restricted to the isolated rehearsal");
    }
    return { database, user };
  }

  fail("expected --test, --production-empty-install-preflight, or --production-empty-install");
}

export function assertSupportedPsqlVersion(version) {
  const match = String(version).trim().match(/^psql \(PostgreSQL\) (\d+)\.(\d+)(?:\s|$)/);
  const major = Number(match?.[1]);
  const minor = Number(match?.[2]);
  if (!match || (major < 17 || (major === 17 && minor < 11))) {
    fail("schema baseline requires PostgreSQL psql 17.11 or newer");
  }
}

export function assertEmptyInstallSchemaInventory(inventory) {
  const keys = ["hasAdditionalSchemas", "hasRelations", "hasRoutines", "hasTypes", "hasExtensions"];
  if (!inventory || keys.some((key) => inventory[key] !== false)) {
    fail("database contains user schema objects before baseline application");
  }
}

export const EMPTY_INSTALL_SCHEMA_INVENTORY_SQL = `
  SELECT
    EXISTS (
      SELECT 1 FROM pg_namespace
      WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'public')
        AND left(nspname, 3) <> 'pg_'
    ) AS "hasAdditionalSchemas",
    EXISTS (
      SELECT 1 FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
    ) AS "hasRelations",
    EXISTS (
      SELECT 1 FROM pg_proc
      WHERE pronamespace = 'public'::regnamespace
    ) AS "hasRoutines",
    EXISTS (
      SELECT 1 FROM pg_type
      WHERE typnamespace = 'public'::regnamespace
    ) AS "hasTypes",
    EXISTS (
      SELECT 1 FROM pg_extension
      WHERE extnamespace = 'public'::regnamespace
    ) AS "hasExtensions"
`;

export async function readEmptyInstallSchemaInventory(prisma) {
  const [inventory] = await prisma.$queryRawUnsafe(EMPTY_INSTALL_SCHEMA_INVENTORY_SQL);
  return inventory;
}

function run(command, args, { input, label }) {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    env: process.env,
    input,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const details = [result.stderr, result.stdout, result.error?.message].filter(Boolean).join("\n");
    fail(`${label} failed${result.status == null ? "" : ` with exit ${result.status}`}${details ? `:\n${details}` : ""}`);
  }
  return result.stdout;
}

async function assertEmptyPublicTables(prisma, { expectLedger }) {
  const tables = await prisma.$queryRaw`
    SELECT tablename AS name
    FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename
  `;
  const hasLedger = tables.some(({ name }) => name === "_prisma_migrations");
  if (hasLedger !== expectLedger) fail(`migration ledger presence is ${hasLedger}, expected ${expectLedger}`);
  if (tables.length === 0) fail("the schema baseline is not installed");

  for (const { name } of tables) {
    if (name === "_prisma_migrations") continue;
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      fail("public schema contains an unexpected table identifier");
    }
    const [{ present }] = await prisma.$queryRawUnsafe(
      `SELECT EXISTS (SELECT 1 FROM public."${name}" LIMIT 1) AS present`,
    );
    if (present) fail(`fresh database contains rows in public.${name}`);
  }
}

async function applyBaselineWithPsql(database, user, sql) {
  const container = process.env.BODYCAST_TEST_PSQL_CONTAINER;
  if (container) {
    if (!/^(?:bodycast-phase1-[A-Za-z0-9-]+|[a-f0-9]{12,64})$/.test(container)) {
      fail("test PostgreSQL container identity is not task-scoped or a Docker container ID");
    }
    assertSupportedPsqlVersion(run("docker", ["exec", container, "psql", "--version"], {
      label: "supported PostgreSQL client version",
    }));
    run("docker", ["exec", "-i", container, "psql", "--username", user, "--dbname", database,
      "--no-psqlrc", "--set=ON_ERROR_STOP=1", "--single-transaction"], { input: sql, label: "isolated PostgreSQL schema baseline" });
    return;
  }
  assertSupportedPsqlVersion(run("psql", ["--version"], { label: "supported PostgreSQL client version" }));
  run("psql", ["--dbname", psqlCompatibleDatabaseUrl(process.env.DATABASE_URL), "--no-psqlrc", "--set=ON_ERROR_STOP=1", "--single-transaction"], {
    input: sql,
    label: "isolated PostgreSQL schema baseline",
  });
}

function runPrisma(args, label) {
  const prismaCli = path.resolve("node_modules/prisma/build/index.js");
  run(process.execPath, [prismaCli, ...args, "--schema", "prisma/schema.prisma"], { label });
}

async function bootstrap(mode) {
  const databaseUrl = process.env.DATABASE_URL;
  const { database, user } = assertDatabaseTarget(databaseUrl, mode);
  const tree = await readMigrationTree(path.resolve("prisma/migrations"));
  const { prefix, pending, digest } = selectBaselinePrefix(tree.migrations);
  const sqlPath = path.resolve("prisma/empty-install-baseline.sql");
  const sql = await readFile(sqlPath, "utf8");
  const sqlDigest = digestEmptyInstallSchemaSql(sql);
  if (sqlDigest !== EMPTY_INSTALL_BASELINE.schemaSqlSha256) fail("schema baseline SQL differs from its reviewed digest");

  const { PrismaClient } = await import("@prisma/client");
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    await prisma.$connect();
    const [identity] = await prisma.$queryRaw`
      SELECT current_database() AS database, current_user AS "user",
             to_regclass('public._prisma_migrations') IS NOT NULL AS has_ledger
    `;
    if (identity?.database !== database || identity?.user !== user) fail("connected PostgreSQL identity differs from DATABASE_URL");
    if (identity.has_ledger) fail("a migration ledger already exists; refusing to resume an uncertain bootstrap");

    if (mode !== "production-empty-install") {
      const schemaObjectsBeforeBaseline = await readEmptyInstallSchemaInventory(prisma);
      assertEmptyInstallSchemaInventory(schemaObjectsBeforeBaseline);
      if (mode === "production-empty-install-preflight") {
        process.stdout.write(`${JSON.stringify({
          status: "preflight-verified",
          database,
          baselineThrough: EMPTY_INSTALL_BASELINE.through,
          baselineMigrationPrefixSha256: digest,
          baselineSchemaSqlSha256: sqlDigest,
        })}\n`);
        return;
      }
    }

    if (mode === "test" || mode === "isolated-populated-baseline") {
      await prisma.$disconnect();
      await applyBaselineWithPsql(database, user, sql);
    }
    for (const migration of prefix) {
      runPrisma(["migrate", "resolve", "--applied", migration.name], `Prisma baseline resolve for ${migration.name}`);
    }
    if (mode !== "isolated-populated-baseline") {
      runPrisma(["migrate", "deploy"], "Prisma deployment of migrations after the baseline boundary");
    }

    const verified = new PrismaClient({ datasourceUrl: databaseUrl });
    try {
      await verified.$connect();
      const rows = await verified.$queryRaw`
        SELECT migration_name AS name, checksum, finished_at AS "finishedAt", rolled_back_at AS "rolledBackAt"
        FROM public."_prisma_migrations"
        ORDER BY migration_name
      `;
      const ledger = verifyMigrationLedger({
        migrations: mode === "isolated-populated-baseline" ? prefix : tree.migrations,
        rows,
      });
      if (mode !== "isolated-populated-baseline") await assertEmptyPublicTables(verified, { expectLedger: true });
      process.stdout.write(`${JSON.stringify({
        status: mode === "isolated-populated-baseline" ? "baseline-ready" : "verified",
        database,
        baselineThrough: EMPTY_INSTALL_BASELINE.through,
        baselineMigrationPrefixSha256: digest,
        baselineSchemaSqlSha256: sqlDigest,
        baselineMigrationsResolved: prefix.length,
        postBaselineMigrationsApplied: mode === "isolated-populated-baseline" ? [] : pending.map(({ name }) => name),
        ...ledger,
        ...(mode === "isolated-populated-baseline" ? {} : { users: 0, profiles: 0, exerciseCatalogRows: 0 }),
      })}\n`);
    } finally {
      await verified.$disconnect();
    }
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const mode = process.argv[2] === "--test" ? "test"
    : process.argv[2] === "--production-empty-install-preflight" ? "production-empty-install-preflight"
      : process.argv[2] === "--production-empty-install" ? "production-empty-install"
        : process.argv[2] === "--isolated-populated-baseline" ? "isolated-populated-baseline" : "";
  bootstrap(mode).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "unknown error"}\n`);
    process.exitCode = 1;
  });
}
