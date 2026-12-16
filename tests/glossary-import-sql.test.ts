import { describe, expect, it } from "vitest";
import { buildGlossaryImportSql } from "@/modules/food-catalog/glossary-import-sql";

const expected = { rows: 2, vocabulary: 1, okRows: 1 };

describe("glossary import SQL", () => {
  it("replaces both tables inside the file and asserts the reviewed counts", () => {
    const sql = buildGlossaryImportSql(
      [
        { word: "épice", lang: "fr", ua: "спеція", status: "ok", freq: 3 },
        { word: "tofu", lang: "ja", ua: "", status: "skip", freq: 0 },
      ],
      new Map([["спеція", 3]]),
      expected,
    );
    expect(sql).toContain("DELETE FROM food_word_translation;");
    expect(sql).toContain("DELETE FROM food_word_translation_ua_vocab;");
    expect(sql).toContain("('épice', 'fr', 'спеція', 'ok', 3)");
    expect(sql).toContain("('спеція', 3)");
    expect(sql).toContain("<> 2");
    expect(sql).toContain("RAISE EXCEPTION");
  });

  it("escapes single quotes by doubling them, so no value can end the literal", () => {
    const sql = buildGlossaryImportSql(
      [{ word: "з'їсти", lang: "uk", ua: "з'їсти", status: "ok", freq: 1 }],
      new Map(),
      { rows: 1, vocabulary: 0, okRows: 1 },
    );
    expect(sql).toContain("('з''їсти', 'uk', 'з''їсти', 'ok', 1)");
  });

  it("rejects a NUL byte instead of writing it into the file", () => {
    expect(() => buildGlossaryImportSql(
      [{ word: "a\u0000b", lang: "en", ua: "", status: "skip", freq: 0 }],
      new Map(),
      { rows: 1, vocabulary: 0, okRows: 0 },
    )).toThrow(/NUL/);
  });

  it("rejects a frequency that is not a non-negative integer", () => {
    expect(() => buildGlossaryImportSql(
      [{ word: "x", lang: "en", ua: "", status: "skip", freq: -1 }],
      new Map(),
      { rows: 1, vocabulary: 0, okRows: 0 },
    )).toThrow(/frequency/);
  });

  it("splits large tables into statements of at most 1000 rows", () => {
    const stored = Array.from({ length: 2500 }, (_, i) => ({ word: `w${i}`, lang: "en", ua: "", status: "skip", freq: 0 }));
    const sql = buildGlossaryImportSql(stored, new Map(), { rows: 2500, vocabulary: 0, okRows: 0 });
    expect(sql.match(/INSERT INTO food_word_translation \(/g)).toHaveLength(3);
  });
});
