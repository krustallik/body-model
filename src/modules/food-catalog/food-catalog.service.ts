import { prisma } from "@/lib/db/prisma";
import { type FoodProductCorrection, PrismaFoodCatalogRepository } from "./food-catalog.postgres";
import { searchFoodCatalogPage } from "./food-catalog-search";
import type { FoodCatalogProduct } from "./food-catalog.types";

export type CreateProfileFoodProduct = Omit<FoodCatalogProduct, "id">;

export class FoodCatalogService {
  async search(profileId: number, query: string, limit = 20, offset = 0): Promise<{ products: FoodCatalogProduct[]; hasMore: boolean }> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    const page = await searchFoodCatalogPage(repository, query, offset, limit);
    const portions = await repository.portionsFor(page.products.map((product) => product.id));
    return {
      products: page.products.map((product) => ({ ...product, portions: portions.get(product.id) ?? [] })),
      hasMore: page.hasMore,
    };
  }

  async createProfileProduct(profileId: number, input: CreateProfileFoodProduct): Promise<FoodCatalogProduct> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    return repository.createProfileProduct(profileId, input);
  }

  async correctProduct(profileId: number, id: string, correction: FoodProductCorrection) {
    return new PrismaFoodCatalogRepository(prisma, profileId).correctProduct(profileId, id, correction);
  }
}

export const foodCatalogService = new FoodCatalogService();
