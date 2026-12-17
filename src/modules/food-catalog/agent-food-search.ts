import { z } from "zod";
import { foodCatalogService } from "./food-catalog.service";
import type { FoodCatalogProduct } from "./food-catalog.types";

export const AgentFoodSearchBody = z.object({ queries: z.array(z.string().trim().min(1).max(200)).min(1).max(20) });

export async function searchAgentCatalog(profileId: number, queries: string[]): Promise<Array<{ query: string; products: FoodCatalogProduct[] }>> {
  const results: Array<{ query: string; products: FoodCatalogProduct[] }> = new Array(queries.length);
  let next = 0;
  async function worker() {
    while (next < queries.length) {
      const index = next++;
      const query = queries[index];
      const { products } = await foodCatalogService.search(profileId, query, 10, 0);
      results[index] = { query, products };
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queries.length) }, () => worker()));
  return results;
}
