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
