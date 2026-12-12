import { describe, expect, it, vi } from "vitest";
import { searchFoodCatalog } from "@/modules/food-catalog/food-catalog-search";

type Row = { id: string };
const rows = (n: number, prefix: string): Row[] => Array.from({ length: n }, (_, index) => ({ id: `${prefix}-${index}` }));

/** A repository whose stages return the given rows; the fuzzy stage returns tag-aware rows, fuzzy-name the name-only rows. */
function repo(stages: { prefix: Row[]; "fuzzy-name"?: Row[]; fuzzy?: Row[] }) {
  return {
    findByBarcodes: vi.fn(async () => []),
    searchText: vi.fn(async (input: { mode: "prefix" | "fuzzy-name" | "fuzzy" }) => stages[input.mode] ?? []),
  };
}
const modes = (repository: { searchText: { mock: { calls: unknown[][] } } }) =>
  repository.searchText.mock.calls.map(([input]) => (input as { mode: string }).mode);

describe("food catalog search stages", () => {
  it("answers from the prefix index without similarity search when a full page starts with the query", async () => {
    const repository = repo({ prefix: rows(20, "p"), "fuzzy-name": rows(20, "n"), fuzzy: rows(20, "f") });
    const result = await searchFoodCatalog(repository, "apple", 20);
    expect(result[0]?.id).toBe("p-0");
    expect(modes(repository)).toEqual(["prefix"]);
  });

  it("fixes a typo with name and brand matches before it ever looks at the tags", async () => {
    const repository = repo({ prefix: rows(3, "p"), "fuzzy-name": rows(20, "n"), fuzzy: rows(20, "f") });
    const result = await searchFoodCatalog(repository, "aple", 20);
    expect(result[0]?.id).toBe("n-0");
    expect(modes(repository)).toEqual(["prefix", "fuzzy-name"]);
  });

  it("adds tag matches only when the name matches do not fill the page", async () => {
    const repository = repo({ prefix: rows(3, "p"), "fuzzy-name": rows(4, "n"), fuzzy: rows(20, "f") });
    const result = await searchFoodCatalog(repository, "aple", 20);
    expect(result[0]?.id).toBe("f-0");
    expect(modes(repository)).toEqual(["prefix", "fuzzy-name", "fuzzy"]);
  });

  it("keeps two-letter queries prefix-only", async () => {
    const repository = repo({ prefix: rows(2, "p") });
    await searchFoodCatalog(repository, "ap", 20);
    expect(modes(repository)).toEqual(["prefix"]);
  });
});

describe("food catalog spelling correction", () => {
  type Mode = "prefix" | "fuzzy-name" | "fuzzy";
  const byQuery = (table: Record<string, Row[]>) => vi.fn(async (input: { normalizedQuery: string; mode: Mode }) => table[`${input.mode}:${input.normalizedQuery}`] ?? []);

  it("answers a typo from the corrected query's fast name search, without similarity search", async () => {
    const searchText = byQuery({ "prefix:apple": rows(20, "apple") });
    const repository = {
      findByBarcodes: vi.fn(async () => []),
      searchText,
      correctTokens: vi.fn(async (tokens: string[]) => tokens.map((token) => (token === "aple" ? "apple" : token))),
    };
    const result = await searchFoodCatalog(repository, "aple", 20);
    expect(result[0]?.id).toBe("apple-0");
    expect(repository.correctTokens).toHaveBeenCalledWith(["aple"]);
    expect(searchText.mock.calls.map(([input]) => `${input.mode}:${input.normalizedQuery}`)).toEqual(["prefix:aple", "fuzzy-name:aple", "prefix:apple"]);
  });

  it("returns a corrected query's short prefix page without the similarity stages", async () => {
    const searchText = byQuery({ "prefix:miss vickie": rows(3, "mv") });
    const repository = {
      findByBarcodes: vi.fn(async () => []),
      searchText,
      correctTokens: vi.fn(async (tokens: string[]) => tokens.map((token) => (token === "vickies" ? "vickie" : token))),
    };
    const result = await searchFoodCatalog(repository, "miss vickies", 20);
    expect(result.map((row) => (row as { id: string }).id)).toEqual(["mv-0", "mv-1", "mv-2"]);
    expect(searchText.mock.calls.map(([input]) => input.mode)).toEqual(["prefix", "fuzzy-name", "prefix"]);
  });

  it("keeps the typed query and runs the original stages when no word is corrected", async () => {
    const repository = {
      findByBarcodes: vi.fn(async () => []),
      searchText: vi.fn(async (input: { mode: Mode }) => (input.mode === "fuzzy-name" ? rows(20, "n") : [])),
      correctTokens: vi.fn(async (tokens: string[]) => tokens),
    };
    const result = await searchFoodCatalog(repository, "aple", 20);
    expect(result[0]?.id).toBe("n-0");
    expect(repository.searchText.mock.calls.map(([input]) => input.mode)).toEqual(["prefix", "fuzzy-name"]);
  });

  it("does not correct a repeated correction (no loop)", async () => {
    const repository = {
      findByBarcodes: vi.fn(async () => []),
      searchText: vi.fn(async () => []),
      correctTokens: vi.fn(async (tokens: string[]) => tokens.map((token) => `${token}x`)),
    };
    await searchFoodCatalog(repository, "aple", 20);
    expect(repository.correctTokens).toHaveBeenCalledTimes(1);
  });
});
