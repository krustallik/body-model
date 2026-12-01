import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checksumMigrationSource, readMigrationTree } from "../scripts/production-empty-install-ledger.mjs";
import {
  EMPTY_INSTALL_BASELINE,
  assertSupportedPsqlVersion,
  assertEmptyInstallSchemaInventory,
  assertDatabaseTarget,
  digestEmptyInstallSchemaSql,
  selectBaselinePrefix,
} from "../scripts/production-empty-install-bootstrap.mjs";

describe("fresh empty-install schema baseline", () => {
  it("binds the versioned SQL to the exact schema-only artifact", async () => {
    const sql = await readFile(resolve("prisma/empty-install-baseline.sql"), "utf8");
    const normalizedSql = sql.replace(/\r\n/g, "\n");
    expect(digestEmptyInstallSchemaSql(sql)).toBe(EMPTY_INSTALL_BASELINE.schemaSqlSha256);
    expect(digestEmptyInstallSchemaSql(normalizedSql.replace(/\n/g, "\r\n"))).toBe(EMPTY_INSTALL_BASELINE.schemaSqlSha256);
    expect(createHash("sha256").update(normalizedSql).digest("hex"))
      .toBe(EMPTY_INSTALL_BASELINE.schemaSqlSha256);
    expect(sql.toString("utf8")).not.toMatch(/^[\t ]*(?:INSERT INTO public\.|COPY public\.)/m);
    expect(sql.toString("utf8")).not.toContain("_prisma_migrations");
  });

  it("resolves the exact unchanged prefix and leaves later migrations pending", async () => {
    const tree = await readMigrationTree(resolve("prisma/migrations"));
    const baseline = selectBaselinePrefix(tree.migrations);
    expect(baseline.prefix.at(-1)?.name).toBe(EMPTY_INSTALL_BASELINE.through);
    expect(baseline.digest).toBe(EMPTY_INSTALL_BASELINE.migrationPrefixSha256);
    expect(baseline.pending.every(({ name }) => name > EMPTY_INSTALL_BASELINE.through)).toBe(true);

    const future = { name: "20991231000000_future_test", checksum: "a".repeat(64) };
    expect(selectBaselinePrefix([...tree.migrations, future]).pending.at(-1)).toEqual(future);
  });

  it("keeps the reviewed source fingerprint stable across Windows and Unix line endings", () => {
    const lf = Buffer.from("CREATE TABLE sample (id integer);\n");
    const crlf = Buffer.from("CREATE TABLE sample (id integer);\r\n");
    expect(checksumMigrationSource(crlf)).toBe(checksumMigrationSource(lf));
  });

  it.each([
    ["a changed migration in the represented prefix", (tree) => tree.map((item, index) => index === 0
      ? { ...item, checksum: "b".repeat(64), sourceChecksum: "b".repeat(64) } : item)],
    ["an added migration before the baseline boundary", (tree) => [{ name: "20261120120000_backdated_test", checksum: "c".repeat(64) }, ...tree]],
    ["a missing baseline boundary", (tree) => tree.filter(({ name }) => name !== EMPTY_INSTALL_BASELINE.through)],
  ])("rejects %s", async (_label, mutate) => {
    const tree = await readMigrationTree(resolve("prisma/migrations"));
    expect(() => selectBaselinePrefix(mutate(tree.migrations))).toThrow(/baseline/);
  });

  it("accepts only isolated test and exact fresh-production database identities", () => {
    expect(assertDatabaseTarget(
      "postgresql://bodycast_test_runner:test@127.0.0.1:55435/bodycast_fresh_test",
      "test",
    )).toEqual({ database: "bodycast_fresh_test", user: "bodycast_test_runner" });
    expect(() => assertDatabaseTarget(
      "postgresql://bodycast_test_runner:test@example.com/bodycast_fresh_test",
      "test",
    )).toThrow(/loopback/);
    expect(() => assertDatabaseTarget(
      "postgresql://bodycast:secret@db:5432/bodycast",
      "production-empty-install",
      {},
    )).toThrow(/workflow run and release SHA/);
    expect(assertDatabaseTarget(
      "postgresql://bodycast:secret@db:5432/bodycast",
      "production-empty-install",
      { BODYCAST_EMPTY_INSTALL_RUN_ID: "123", BODYCAST_EMPTY_INSTALL_RELEASE_SHA: "a".repeat(40),
        BODYCAST_EMPTY_INSTALL_PSQL_VERSION: "psql (PostgreSQL) 17.11" },
    )).toEqual({ database: "bodycast", user: "bodycast" });
  });

  it("restricts populated prefix setup to the exact isolated rehearsal run and bodycast endpoint", () => {
    const binding = {
      BODYCAST_ISOLATED_REHEARSAL: "1",
      BODYCAST_EMPTY_INSTALL_RUN_ID: "123",
      BODYCAST_EMPTY_INSTALL_RELEASE_SHA: "a".repeat(40),
      BODYCAST_EMPTY_INSTALL_PSQL_VERSION: "psql (PostgreSQL) 17.11",
    };
    expect(assertDatabaseTarget("postgresql://bodycast:secret@db:5432/bodycast", "isolated-populated-baseline", binding))
      .toEqual({ database: "bodycast", user: "bodycast" });
    expect(() => assertDatabaseTarget(
      "postgresql://bodycast:secret@db:5432/bodycast", "isolated-populated-baseline", { ...binding, BODYCAST_ISOLATED_REHEARSAL: "0" },
    )).toThrow(/isolated rehearsal/);
    expect(() => assertDatabaseTarget(
      "postgresql://bodycast_test_runner:test@db:5432/bodycast_test", "isolated-populated-baseline", binding,
    )).toThrow(/fixed new-install Compose database endpoint/);
  });

  it("resolves only the frozen prefix for populated rehearsal setup", async () => {
    const source = (await readFile(resolve("scripts/production-empty-install-bootstrap.mjs"), "utf8")).replace(/\r\n/g, "\n");
    expect(source).toContain('if (mode === "test" || mode === "isolated-populated-baseline") {\n      await prisma.$disconnect();\n      await applyBaselineWithPsql(database, user, sql);');
    expect(source).toContain('if (mode !== "isolated-populated-baseline") {\n      runPrisma(["migrate", "deploy"]');
    expect(source).toContain('migrations: mode === "isolated-populated-baseline" ? prefix : tree.migrations');
    expect(source).toContain('mode === "isolated-populated-baseline" ? "baseline-ready" : "verified"');
  });

  it("accepts PostgreSQL clients compatible with the baseline dump", () => {
    expect(assertSupportedPsqlVersion("psql (PostgreSQL) 17.11\n")).toBeUndefined();
    expect(assertSupportedPsqlVersion("psql (PostgreSQL) 17.12\n")).toBeUndefined();
    expect(assertSupportedPsqlVersion("psql (PostgreSQL) 18.0\n")).toBeUndefined();
    expect(() => assertSupportedPsqlVersion("psql (PostgreSQL) 17.10\n")).toThrow(/17\.11 or newer/);
    expect(() => assertSupportedPsqlVersion("psql (PostgreSQL) 16.9\n")).toThrow(/17\.11 or newer/);
  });

  it("refuses databases with pre-existing schema objects before applying the baseline", () => {
    const empty = {
      hasAdditionalSchemas: false,
      hasRelations: false,
      hasRoutines: false,
      hasTypes: false,
      hasExtensions: false,
    };
    expect(assertEmptyInstallSchemaInventory(empty)).toBeUndefined();
    for (const key of Object.keys(empty)) {
      expect(() => assertEmptyInstallSchemaInventory({ ...empty, [key]: true })).toThrow(/schema objects/);
    }
    expect(() => assertEmptyInstallSchemaInventory(null)).toThrow(/schema objects/);
  });
});
