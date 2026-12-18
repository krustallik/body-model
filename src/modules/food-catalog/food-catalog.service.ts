import { prisma } from "@/lib/db/prisma";
import { readFibreTracking } from "@/modules/calorie-diary/fibre-tracking";
import { type AiProductInput, type FoodProductCorrection, PrismaFoodCatalogRepository } from "./food-catalog.postgres";
import { searchFoodCatalogPage } from "./food-catalog-search";
import { hasCyrillic } from "./food-word-translation";
import { rankUkrainianNameMatches } from "./food-name-ua-rank";
import { englishNamesForExactUkrainianName, ukrainianNameForProduct, ukrainianNameMatches } from "./food-name-ua-index";
import { normalizeText } from "./food-catalog-normalization";
import { withExactMatchesFirst } from "./food-search-exact-first";
import { isUsOnlyPortionLabel } from "./portion-units";
import type { FoodCatalogProduct } from "./food-catalog.types";

export type CreateProfileFoodProduct = Omit<FoodCatalogProduct, "id">;

// Enough Ukrainian-name candidates to rank the whole group for a common word before the page is cut.
const NAMED_MATCH_CANDIDATES = 400;

export class FoodCatalogService {
  async findExactProductByName(profileId: number, name: string, brand?: string): Promise<FoodCatalogProduct | null> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    const candidates = [brand ? name + " " + brand : name, name, ...englishNamesForExactUkrainianName(name)];
    for (const candidate of candidates) {
      const products = await repository.productsByExactSearchText(normalizeText(candidate), 20);
      const found = products.find(p => (p.brand ?? null) === (brand ?? null));
      if (found) return found;
    }
    return null;
  }

  /** One product with its portions, whoever added it: user and agent products are shared with every profile. */
  async productByBarcode(barcode: string): Promise<FoodCatalogProduct | null> {
    const repository = new PrismaFoodCatalogRepository(prisma);
    const product = await repository.productByBarcode(barcode);
    return product ? this.productById(product.id) : null;
  }

  async productById(id: string): Promise<FoodCatalogProduct | null> {
    const product = await new PrismaFoodCatalogRepository(prisma).productById(id);
    return product ? { ...product, nameUa: ukrainianNameForProduct(product) } : null;
  }

  /** Adds a product the agent named, per 100 g, shared with every profile. */
  async createAiProduct(input: AiProductInput): Promise<FoodCatalogProduct | null> {
    return prisma.$transaction(tx => new PrismaFoodCatalogRepository(tx).insertAiProduct(input));
  }

  async search(profileId: number, query: string, limit = 20, offset = 0): Promise<{ products: FoodCatalogProduct[]; hasMore: boolean }> {
    const repository = new PrismaFoodCatalogRepository(prisma, profileId);
    const window = offset + limit + 1;
    // A Ukrainian name stored for a reference product is the most direct match. The matches are ranked so the plain base
    // food comes first ("молоко" → the ordinary milk, not soy or coconut); the text search (catalog names, then the glossary
    // for Ukrainian words) fills the rest, and a product already listed is not repeated. The candidate cap is wider than
    // the page so a plain base food is not cut off before the ranking sees it.
    let named: FoodCatalogProduct[] = [];
    if (hasCyrillic(query)) {
      // A query equal to a product's own name is that product's direct match and leads the page, before the ranking below.
      const exact = await repository.productsByExactSearchText(normalizeText(query), NAMED_MATCH_CANDIDATES);
      const matches = ukrainianNameMatches(query, NAMED_MATCH_CANDIDATES);
      const matchOrder = new Map(matches.map((match, index) => [match.englishName, index]));
      const candidates = await repository.productsByEnglishNames(matches.map((match) => match.englishName));
      candidates.sort((a, b) => (matchOrder.get(a.name) ?? Infinity) - (matchOrder.get(b.name) ?? Infinity));
      const ranked = rankUkrainianNameMatches(query, candidates.map((product) => ({ ...product, nameUa: ukrainianNameForProduct(product) })));
      named = withExactMatchesFirst(exact, ranked);
    }
    if (hasCyrillic(query) && named.length >= window) {
      const page = named.slice(offset, offset + limit);
      const portions = await repository.portionsFor(page.map((product) => product.id));
      return { products: page.map((product) => ({ ...product, nameUa: ukrainianNameForProduct(product), portions: (portions.get(product.id) ?? []).filter((portion) => !isUsOnlyPortionLabel(portion.label)) })), hasMore: named.length > offset + limit };
    }
    let text = await searchFoodCatalogPage(repository, query, 0, window, hasCyrillic(query) ? { translateUa: false } : {});
    const seen = new Set<string>();
    const merged: FoodCatalogProduct[] = [];
    for (const product of [...named, ...text.products]) {
      if (seen.has(product.id)) continue;
      seen.add(product.id);
      merged.push(product);
    }
    if (hasCyrillic(query) && merged.length === 0) {
      text = await searchFoodCatalogPage(repository, query, 0, window);
      merged.push(...text.products);
    }
    const page = merged.slice(offset, offset + limit);
    const ids = page.map((product) => product.id);
    const portions = await repository.portionsFor(ids);
    return {
      products: page.map((product) => ({
        ...product,
        nameUa: ukrainianNameForProduct(product),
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
