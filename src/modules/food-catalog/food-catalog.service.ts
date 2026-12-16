import { prisma } from "@/lib/db/prisma";
import { readFibreTracking } from "@/modules/calorie-diary/fibre-tracking";
import { type FoodProductCorrection, PrismaFoodCatalogRepository } from "./food-catalog.postgres";
import { searchFoodCatalogPage } from "./food-catalog-search";
import { isUsOnlyPortionLabel } from "./portion-units";
import type { FoodCatalogProduct } from "./food-catalog.types";

export type CreateProfileFoodProduct = Omit<FoodCatalogProduct, "id">;

export class FoodCatalogService {
  async search(profileId: number, query: string, limit = 20, offset = 0): Promise<{ products: FoodCatalogProduct[]; hasMore: boolean }> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    const page = await searchFoodCatalogPage(repository, query, offset, limit);
    const portions = await repository.portionsFor(page.products.map((product) => product.id));
    return {
      products: page.products.map((product) => ({ ...product, portions: (portions.get(product.id) ?? []).filter((portion) => !isUsOnlyPortionLabel(portion.label)) })),
      hasMore: page.hasMore,
    };
  }

  async createProfileProduct(profileId: number, input: CreateProfileFoodProduct): Promise<FoodCatalogProduct> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    const fibreTracked = await readFibreTracking(prisma, profileId);
    // A profile that does not track fibre cannot have entered it: any fibre value is dropped, not stored as typed.
    return repository.createProfileProduct(profileId, fibreTracked ? input : { ...input, fibreG: null }, { fibreTracked });
  }

  async correctProduct(profileId: number, id: string, correction: FoodProductCorrection) {
    // Without fibre tracking the profile never saw the field, so a correction from it leaves fibre alone.
    const fibreTracked = await readFibreTracking(prisma, profileId);
    return new PrismaFoodCatalogRepository(prisma, profileId).correctProduct(profileId, id, fibreTracked ? correction : { ...correction, fibreG: undefined });
  }
}

export const foodCatalogService = new FoodCatalogService();
