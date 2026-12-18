import { describe, expect, it, vi } from "vitest";
import { AgentFoodSearchBody, searchAgentCatalog } from "@/modules/food-catalog/agent-food-search";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";
vi.mock("@/modules/food-catalog/food-catalog.service", () => ({ foodCatalogService: { search: vi.fn(), productByBarcode: vi.fn() } }));
describe("agent catalog search", () => {
  it("preserves order and caps concurrency, including empty results", async () => {
    let active = 0, peak = 0;
    vi.mocked(foodCatalogService.search).mockImplementation(async (_profile, query) => {
      active++; peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, query === "a" ? 20 : 2));
      active--;
      return { products: [], hasMore: false };
    });
    const queries = ["a", "b", "c", "d", "e", "f"];
    expect(await searchAgentCatalog(7, queries)).toEqual(queries.map((query) => ({ query, products: [] })));
    expect(peak).toBe(4);
    expect(foodCatalogService.search).toHaveBeenCalledWith(7, "a", 10, 0);
  });
  it.each([[], Array(21).fill("a"), [""], ["a".repeat(201)]])("rejects invalid queries", (queries) => {
    expect(AgentFoodSearchBody.safeParse({ queries }).success).toBe(false);
  });
});

it("looks up a complete barcode exactly, including padded aliases", async () => {
  const product = { id: "p", name: "Penne", barcode: "4006381333931" };
  vi.mocked(foodCatalogService.productByBarcode).mockResolvedValue(product as never);
  expect(await searchAgentCatalog(7, ["04006381333931"])).toEqual([{ query: "04006381333931", products: [product] }]);
  expect(foodCatalogService.productByBarcode).toHaveBeenCalledWith("04006381333931");
});
