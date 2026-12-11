import { prisma } from "@/lib/db/prisma";
import { PrismaFoodCatalogRepository } from "./food-catalog.postgres";
import { searchFoodCatalog } from "./food-catalog-search";
import type { FoodCatalogProduct } from "./food-catalog.types";

export type CreateProfileFoodProduct = Omit<FoodCatalogProduct, "id">;

export class FoodCatalogService {
  async search(profileId: number, query: string, limit = 20): Promise<FoodCatalogProduct[]> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    return searchFoodCatalog(repository, query, limit);
  }

  async createProfileProduct(profileId: number, input: CreateProfileFoodProduct): Promise<FoodCatalogProduct> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    return repository.createProfileProduct(profileId, input);
  }
}

export const foodCatalogService = new FoodCatalogService();
