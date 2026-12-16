import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GLOSSARY_IMPORT_MANIFEST, getProductionMigrationManifest } from "../scripts/production-migration-manifests.mjs";

const root = process.cwd();

describe("glossary-import-v1 data-import manifest", () => {
  it("is registered and is a data import with no migrations of its own", () => {
    expect(getProductionMigrationManifest("glossary-import-v1")).toBe(GLOSSARY_IMPORT_MANIFEST);
    expect(GLOSSARY_IMPORT_MANIFEST.dataImport).toBe(true);
    expect(GLOSSARY_IMPORT_MANIFEST.ciOnly).toBeUndefined();
    expect(GLOSSARY_IMPORT_MANIFEST.migrations).toEqual([]);
    expect(GLOSSARY_IMPORT_MANIFEST.ddlLockTargets).toEqual([]);
  });

  it("pins the three glossary migrations to their exact file contents", () => {
    expect(GLOSSARY_IMPORT_MANIFEST.requiredAppliedMigrations).toHaveLength(3);
    for (const { name, sha256 } of GLOSSARY_IMPORT_MANIFEST.requiredAppliedMigrations) {
      const sql = readFileSync(join(root, "prisma/migrations", name, "migration.sql"));
      expect(createHash("sha256").update(sql).digest("hex"), name).toBe(sha256);
    }
  });

  it("requires the glossary tables to exist and keeps the schema at the training postflight state", () => {
    expect(GLOSSARY_IMPORT_MANIFEST.requiredTablesBefore).toEqual(expect.arrayContaining([
      "food_word_translation", "food_word_translation_ua_vocab",
    ]));
    expect(GLOSSARY_IMPORT_MANIFEST.partialObjects).toEqual([]);
    expect(GLOSSARY_IMPORT_MANIFEST.requiredObjectsBefore).toEqual(
      getProductionMigrationManifest("training-session-context-v1").postflightObjects,
    );
  });
});
