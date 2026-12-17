import { prisma } from "@/lib/db/prisma";
import { readFibreTracking } from "@/modules/calorie-diary/fibre-tracking";
import { type FoodProductCorrection, PrismaFoodCatalogRepository } from "./food-catalog.postgres";
import { searchFoodCatalogPage } from "./food-catalog-search";
import { hasCyrillic } from "./food-word-translation";
import { isUsOnlyPortionLabel } from "./portion-units";
import type { FoodCatalogProduct } from "./food-catalog.types";

export type CreateProfileFoodProduct = Omit<FoodCatalogProduct, "id">;

export class FoodCatalogService {
  async search(profileId: number, query: string, limit = 20, offset = 0): Promise<{ products: FoodCatalogProduct[]; hasMore: boolean }> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    const window = offset + limit + 1;
    // A Ukrainian name stored for a reference product is the most direct match, so those come first. The text search
    // (catalog names, then the glossary for Ukrainian words) fills the rest, and a product already listed is not repeated.
    const named = hasCyrillic(query) ? await repository.searchUkrainianNames(query, window) : [];
    const text = await searchFoodCatalogPage(repository, query, 0, window);
    const seen = new Set<string>();
    const merged: FoodCatalogProduct[] = [];
    for (const product of [...named, ...text.products]) {
      if (seen.has(product.id)) continue;
      seen.add(product.id);
      merged.push(product);
    }
    const page = merged.slice(offset, offset + limit);
    const ids = page.map((product) => product.id);
    const portions = await repository.portionsFor(ids);
    const namesUa = await repository.ukrainianNamesFor(ids);
    return {
      products: page.map((product) => ({
        ...product,
        nameUa: namesUa.get(product.id) ?? null,
        portions: (portions.get(product.id) ?? []).filter((portion) => !isUsOnlyPortionLabel(portion.label)),
      })),
      hasMore: merged.length > offset + limit || text.hasMore,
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
