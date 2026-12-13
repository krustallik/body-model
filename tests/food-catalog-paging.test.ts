import { describe, expect, it, vi } from "vitest";
import { searchFoodCatalogPage } from "@/modules/food-catalog/food-catalog-search";

type Row = { id: string };
const many = (n: number): Row[] => Array.from({ length: n }, (_, index) => ({ id: `p-${index}` }));

/** A repository whose prefix stage returns the whole list, so every window is a prefix of one ranking. */
function repo(total: number) {
  return {
    findByBarcodes: vi.fn(async () => []),
    searchText: vi.fn(async (input: { mode: "prefix" | "fuzzy-name" | "fuzzy"; limit: number }) => many(total).slice(0, input.limit)),
  };
}

describe("food catalog paging", () => {
  it("returns the first page and reports that more exist", async () => {
    const page = await searchFoodCatalogPage(repo(45), "apple", 0, 20);
    expect(page.products.map((row) => row.id)).toEqual(many(20).map((row) => row.id));
    expect(page.hasMore).toBe(true);
  });

  it("returns the next page from the same ranking, without repeats", async () => {
    const page = await searchFoodCatalogPage(repo(45), "apple", 20, 20);
    expect(page.products.map((row) => row.id)).toEqual(many(40).slice(20).map((row) => row.id));
    expect(page.hasMore).toBe(true);
  });

  it("ends the list on the last page", async () => {
    const page = await searchFoodCatalogPage(repo(45), "apple", 40, 20);
    expect(page.products.map((row) => row.id)).toEqual(["p-40", "p-41", "p-42", "p-43", "p-44"]);
    expect(page.hasMore).toBe(false);
  });

  it("returns nothing past the end and does not claim more", async () => {
    const page = await searchFoodCatalogPage(repo(10), "apple", 20, 20);
    expect(page.products).toEqual([]);
    expect(page.hasMore).toBe(false);
  });
});
