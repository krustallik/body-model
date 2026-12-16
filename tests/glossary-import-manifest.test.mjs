import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GLOSSARY_IMPORT_GZ_SHA256,
  GLOSSARY_IMPORT_MANIFEST,
  GLOSSARY_IMPORT_MIGRATIONS,
  GLOSSARY_IMPORT_SQL_SHA256,
  getProductionMigrationManifest,
} from "../scripts/production-migration-manifests.mjs";

const root = process.cwd();
const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

describe("glossary-import-v1 manifest", () => {
  it("is registered as a dynamic maintenance import with no DDL lock targets", () => {
    expect(getProductionMigrationManifest("glossary-import-v1")).toBe(GLOSSARY_IMPORT_MANIFEST);
    expect(GLOSSARY_IMPORT_MANIFEST.dynamicMigrationSet).toBe(true);
    expect(GLOSSARY_IMPORT_MANIFEST.ciOnly).toBeUndefined();
    expect(GLOSSARY_IMPORT_MANIFEST.ddlLockTargets).toEqual([]);
  });

  it("adds no migration: the three glossary migrations must already be applied", () => {
    expect(GLOSSARY_IMPORT_MANIFEST.exactPendingMigrations).toEqual([]);
    expect(GLOSSARY_IMPORT_MANIFEST.requiredAppliedMigrationNames).toEqual(GLOSSARY_IMPORT_MIGRATIONS);
    expect(GLOSSARY_IMPORT_MIGRATIONS).toHaveLength(3);
  });

  it("finds each glossary migration in the tree", () => {
    for (const name of GLOSSARY_IMPORT_MIGRATIONS) {
      expect(sha256(readFileSync(join(root, "prisma/migrations", name, "migration.sql"))), name).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("expects the glossary tables and indexes to exist before and after the import", () => {
    const glossary = [
      "food_word_translation", "food_word_translation_ua_vocab",
      "food_word_translation_ua_idx", "food_word_translation_ua_vocab_gist_idx",
    ];
    // Applied by the three migrations, so they must be present before the data import, not absent.
    expect(GLOSSARY_IMPORT_MANIFEST.requiredAbsentObjectsBefore).toEqual([]);
    expect(GLOSSARY_IMPORT_MANIFEST.postflightObjects).toEqual(expect.arrayContaining(glossary));
  });

  it("pins the import file hashes to the reviewed counts", () => {
    expect(GLOSSARY_IMPORT_SQL_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(GLOSSARY_IMPORT_GZ_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(GLOSSARY_IMPORT_MANIFEST.dataImport.counts).toEqual({ rows: 305510, vocabulary: 16490, okRows: 89109 });
  });
});

describe("glossary-import-v1 workflow wiring", () => {
  it("pins the same archive hash in the workflow as in the manifest", () => {
    const workflow = readFileSync(join(root, ".github/workflows/production-migrate.yml"), "utf8");
    expect(workflow).toContain(GLOSSARY_IMPORT_GZ_SHA256);
    expect(workflow).toContain("glossary-import-v1.sql.gz");
  });

  it("pins the same SQL hash in the server script as in the manifest", () => {
    const script = readFileSync(join(root, "scripts/deploy-migrate.sh"), "utf8");
    expect(script).toContain(`GLOSSARY_IMPORT_SQL_SHA256="${GLOSSARY_IMPORT_SQL_SHA256}"`);
  });
});
