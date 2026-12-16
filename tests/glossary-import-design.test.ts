import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const doc = readFileSync(join(root, "docs/architecture/glossary-import-data-mode.md"), "utf8");
const schema = readFileSync(join(root, "prisma/schema.prisma"), "utf8");

describe("glossary import data-mode contract", () => {
  it("names only migrations that exist in the release tree", () => {
    const migrations = [...doc.matchAll(/`(2026\d{10}_[a-z0-9_]+)`/g)].map((match) => match[1]);
    expect(new Set(migrations)).toHaveLength(3);
    for (const name of migrations) {
      expect(existsSync(join(root, "prisma/migrations", name, "migration.sql")), name).toBe(true);
    }
  });

  it("names only tables that the Prisma schema defines", () => {
    for (const table of ["food_word_translation", "food_word_translation_ua_vocab"]) {
      expect(doc).toContain(`\`${table}\``);
      expect(schema).toMatch(new RegExp(`^model ${table} \\{`, "m"));
    }
  });

  it("keeps the reference counts from the 2026-12-16 dry run", () => {
    for (const figure of ["313671", "305510", "89109", "16490", "719"]) {
      expect(doc).toContain(figure);
    }
  });

  it("does not claim the workflow or execute path changed in this step", () => {
    expect(doc).toContain("No change to `production-migrate.yml`");
  });
});
