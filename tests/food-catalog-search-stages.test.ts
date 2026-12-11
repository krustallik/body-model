import { describe, expect, it, vi } from "vitest";
import { searchFoodCatalog } from "@/modules/food-catalog/food-catalog-search";

type Row = { id: string };
const rows = (n: number, prefix: string): Row[] => Array.from({ length: n }, (_, index) => ({ id: `${prefix}-${index}` }));

function repo(prefixRows: Row[], fuzzyRows: Row[] = []) {
  return {
    findByBarcodes: vi.fn(async () => []),
    searchText: vi.fn(async (input: { mode: "prefix" | "fuzzy" }) => (input.mode === "prefix" ? prefixRows : fuzzyRows)),
  };
}

describe("food catalog search stages", () => {
  it("answers from the prefix index without similarity search when a full page starts with the query", async () => {
    const repository = repo(rows(20, "p"), rows(20, "f"));
    const result = await searchFoodCatalog(repository, "apple", 20);
    expect(result.map((row) => row.id)[0]).toBe("p-0");
    expect(repository.searchText.mock.calls.map(([input]) => input.mode)).toEqual(["prefix"]);
  });

  it("falls back to similarity search for a typo when too few names start with the query", async () => {
    const repository = repo(rows(3, "p"), rows(20, "f"));
    const result = await searchFoodCatalog(repository, "aple", 20);
    expect(result[0]?.id).toBe("f-0");
    expect(repository.searchText.mock.calls.map(([input]) => input.mode)).toEqual(["prefix", "fuzzy"]);
  });

  it("does not run the prefix stage for two-letter queries, which stay prefix-only", async () => {
    const repository = repo(rows(2, "p"));
    await searchFoodCatalog(repository, "ap", 20);
    expect(repository.searchText.mock.calls.map(([input]) => input.mode)).toEqual(["prefix"]);
  });
});
