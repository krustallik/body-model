import { describe, expect, it, vi } from "vitest";
import { PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";

const sqlOf = (call: unknown[]) => (call[0] as { sql: string }).sql;
const product = { id: "user:2:abc", name: "Kefir", brand: "Farm", barcode: "4820000000019", unit: "ml" as const, caloriesKcal: 60, proteinG: 3, fatG: 3, carbsG: 4, verified: false };

describe("food catalog shared products", () => {
  it("searches every product for every profile and flags the reference ones as verified", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 7);
    await repository.findByBarcodes(["4820000000019"], 20);
    await repository.searchText({ normalizedQuery: "kef", tokens: ["kef"], mode: "prefix", limit: 20 });
    await repository.searchText({ normalizedQuery: "kefir", tokens: ["kefir"], mode: "fuzzy", limit: 20 });
    await repository.searchText({ normalizedQuery: "kefir farm", tokens: ["kefir", "farm"], mode: "fuzzy", limit: 20 });
    expect(queryRaw).toHaveBeenCalledTimes(4);
    for (const call of queryRaw.mock.calls) {
      const text = sqlOf(call);
      expect(text).not.toMatch(/profile_id IS NULL OR/);
      expect(text).toContain("verified");
    }
  });

  it("leaves duplicate barcodes of the same food out of text search but not out of barcode lookup", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const repository = new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 7);
    await repository.findByBarcodes(["4820000000019"], 20);
    await repository.searchText({ normalizedQuery: "kef", tokens: ["kef"], mode: "prefix", limit: 20 });
    await repository.searchText({ normalizedQuery: "kefir", tokens: ["kefir"], mode: "fuzzy", limit: 20 });
    await repository.searchText({ normalizedQuery: "kefir farm", tokens: ["kefir", "farm"], mode: "fuzzy", limit: 20 });
    expect(sqlOf(queryRaw.mock.calls[0])).not.toContain("duplicate_of");
    for (const call of queryRaw.mock.calls.slice(1)) expect(sqlOf(call)).toContain("duplicate_of IS NULL");
  });

  it("puts the profile's own barcode match first, then verified products, then other users'", async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    await new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 7).findByBarcodes(["1"], 5);
    expect(sqlOf(queryRaw.mock.calls[0])).toMatch(/WHEN profile_id = \? THEN 0 WHEN profile_id IS NULL THEN 1 ELSE 2/);
  });

  it("returns the stored product instead of adding a duplicate", async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([product]);
    const created = await new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 3).createProfileProduct(3, {
      name: "Kefir", brand: "Farm", barcode: "4820000000019", unit: "ml", caloriesKcal: 60, proteinG: 3, fatG: 3, carbsG: 4,
    });
    expect(created).toEqual(product);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(queryRaw.mock.calls[0])).not.toContain("INSERT");
  });

  it("adds a new user product, marked as not verified, when nothing identical exists", async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([product]);
    const created = await new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 3).createProfileProduct(3, {
      name: "Kefir", brand: "Farm", barcode: "4820000000019", unit: "ml", caloriesKcal: 60, proteinG: 3, fatG: 3, carbsG: 4,
    });
    expect(created.verified).toBe(false);
    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(sqlOf(queryRaw.mock.calls[2])).toContain("INSERT INTO food_catalog_products");
  });
});
