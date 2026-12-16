import { describe, expect, it } from "vitest";
import { parseGlossaryFiles } from "@/modules/food-catalog/glossary-archive";
import { storedTranslations } from "@/modules/food-catalog/food-word-translation";

const header = "word\tlang\tua\tstatus\n";
const counts = "word\tcount\n";

describe("glossary archive parsing", () => {
  it("sums input counts per source word and keeps the most frequent word per key", () => {
    const parsed = parseGlossaryFiles([
      { name: "input-batch-01.tsv", text: `${counts}Épice\t3\nepice\t4\n` },
      { name: "input-batch-02.tsv", text: `${counts}Épice\t2\n` },
      { name: "batch-01.tsv", text: `${header}Épice\tfr\tспеція\tok\nepice\tfr\tспеції\tok\n` },
    ]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows.find((row) => row.word === "Épice")?.freq).toBe(5);
    expect(parsed.rows.find((row) => row.word === "epice")?.freq).toBe(4);
  });

  it("downgrades an ok row with Russian-only letters to skip and counts it", () => {
    const parsed = parseGlossaryFiles([
      { name: "batch-02.tsv", text: `${header}рамуне\tja\tцукерки рамунэ\tok\nшоколад\tja\tшоколад\tok\n` },
    ]);
    expect(parsed.downgraded).toBe(1);
    expect(parsed.rows.find((row) => row.word === "рамуне")).toMatchObject({ status: "skip", ua: "" });
    expect(parsed.rows.find((row) => row.word === "шоколад")).toMatchObject({ status: "ok", ua: "шоколад" });
  });

  it("reports malformed rows and unknown statuses instead of loading them", () => {
    const parsed = parseGlossaryFiles([
      { name: "batch-03.tsv", text: `${header}x\tde\tкефір\tmaybe\n\tde\tкефір\tok\n` },
    ]);
    expect(parsed.problems).toHaveLength(2);
    expect(parsed.rows).toEqual([]);
  });

  it("ignores files that are not glossary batches", () => {
    const parsed = parseGlossaryFiles([
      { name: "README.md", text: "not a batch" },
      { name: "map-prefix.tsv", text: `${header}x\tde\tкефір\tok\n` },
    ]);
    expect(parsed.rows).toEqual([]);
    expect(parsed.problems).toEqual([]);
  });

  it("feeds storedTranslations so the stored form matches the dry run rules", () => {
    const parsed = parseGlossaryFiles([
      { name: "batch-04.tsv", text: `${header}йогурт\tde\tйогурт\tok\n` },
    ]);
    expect(storedTranslations(parsed.rows)).toEqual([
      { word: "иогурт", lang: "de", ua: "иогурт", status: "ok", freq: 0 },
    ]);
  });
});
