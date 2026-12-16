import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GLOSSARY_IMPORT_GZ_SHA256,
  GLOSSARY_IMPORT_MIGRATIONS,
  GLOSSARY_IMPORT_SQL_SHA256,
} from "../scripts/production-migration-manifests.mjs";

const root = process.cwd();
const doc = readFileSync(join(root, "docs/architecture/glossary-import-data-mode.md"), "utf8");
const schema = readFileSync(join(root, "prisma/schema.prisma"), "utf8");

describe("glossary import contract document", () => {
  it("names exactly the three manifest migrations, and each exists in the release tree", () => {
    const named = [...doc.matchAll(/`(2026\d{10}_[a-z0-9_]+)`/g)].map((match) => match[1]);
    expect(new Set(named)).toEqual(new Set(GLOSSARY_IMPORT_MIGRATIONS));
    for (const name of GLOSSARY_IMPORT_MIGRATIONS) {
      expect(existsSync(join(root, "prisma/migrations", name, "migration.sql")), name).toBe(true);
    }
  });

  it("names only tables that the Prisma schema defines", () => {
    for (const table of ["food_word_translation", "food_word_translation_ua_vocab"]) {
      expect(doc).toContain(`\`${table}\``);
      expect(schema).toMatch(new RegExp(`^model ${table} \\{`, "m"));
    }
  });

  it("states the pinned hashes that the manifest and the server script enforce", () => {
    expect(doc).toContain(GLOSSARY_IMPORT_SQL_SHA256);
    expect(doc).toContain(GLOSSARY_IMPORT_GZ_SHA256);
  });

  it("keeps the reference counts from the reviewed dry run", () => {
    for (const figure of ["313671", "305510", "89109", "16490", "719"]) {
      expect(doc).toContain(figure);
    }
  });
});
