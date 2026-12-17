import { describe, expect, it, vi } from "vitest";
import { AgentFoodSearchBody, searchAgentCatalog } from "@/modules/food-catalog/agent-food-search";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";
vi.mock("@/modules/food-catalog/food-catalog.service", () => ({ foodCatalogService: { search: vi.fn() } }));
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
