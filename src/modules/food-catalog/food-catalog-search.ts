import { normalizeText } from './food-catalog-normalization';
import { hasCyrillic } from './food-word-translation';

export type FoodCatalogSearchPlan = {
  normalizedQuery: string;
  tokens: string[];
  limit: number;
  barcodeCandidates: string[];
  textMode: 'exact' | 'prefix' | 'fuzzy' | 'too-short' | 'empty';
};

function isValidGtin(value: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(value)) return false;
  const body = value.slice(0, -1);
  const expected = Number(value.at(-1));
  let sum = 0;
  let weight = 3;
  for (let index = body.length - 1; index >= 0; index -= 1) {
    sum += Number(body[index]) * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return (10 - (sum % 10)) % 10 === expected;
}

/** Preserve leading zeroes; add only verified GTIN-12/13 padding aliases. */
export function barcodeCandidates(input: string): string[] {
  const barcode = input.trim().replace(/[\s-]/g, '');
  if (!/^\d+$/.test(barcode)) return barcode ? [barcode] : [];
  const candidates = new Set([barcode]);
  if (isValidGtin(barcode) && barcode.length === 13 && barcode.startsWith('0')) {
    candidates.add(barcode.slice(1));
  } else if (isValidGtin(barcode) && barcode.length === 12) {
    candidates.add(`0${barcode}`);
  }
  return [...candidates];
}

/** The longest result list one search can produce; pages are cut from it. */
export const MAX_SEARCH_WINDOW = 200;

export function buildFoodCatalogSearchPlan(query: string, requestedLimit = 20): FoodCatalogSearchPlan {
  const normalizedQuery = normalizeText(query);
  const tokens = normalizedQuery ? normalizedQuery.split(' ') : [];
  const limit = Math.max(1, Math.min(MAX_SEARCH_WINDOW, Math.trunc(requestedLimit) || 20));
  const barcodeCandidatesList = barcodeCandidates(query);
  if (barcodeCandidatesList.length && /^\d[\d\s-]*$/.test(query.trim())) {
    return { normalizedQuery, tokens, limit, barcodeCandidates: barcodeCandidatesList, textMode: 'exact' };
  }
  const textMode = !normalizedQuery
    ? 'empty'
    : normalizedQuery.length < 2
      ? 'too-short'
      : normalizedQuery.length < 4
        ? 'prefix'
        : 'fuzzy';
  return { normalizedQuery, tokens, limit, barcodeCandidates: [], textMode };
}

export type FoodCatalogSearchRepository<Product> = {
  findByBarcodes(barcodes: string[], limit: number): Promise<Product[]>;
  searchText(input: {
    normalizedQuery: string;
    tokens: string[];
    mode: 'prefix' | 'fuzzy-name' | 'fuzzy';
    limit: number;
  }): Promise<Product[]>;
  /** Optional spelling correction of each typed word against the catalog vocabulary. */
  correctTokens?(tokens: string[]): Promise<string[]>;
  /** Optional Ukrainian-to-source translation of the query words (food-word-translation.ts). */
  translateUaTokens?(tokens: string[]): Promise<string[]>;
};

/**
 * API routes call this service with a PostgreSQL-backed repository. That keeps
 * ranking/storage in the module boundary and permits test repositories without a DB.
 */
/**
 * One page of results: `offset` skips the earlier pages of the same ranking. `hasMore` tells the client whether
 * another page exists (one extra product is fetched to know it).
 */
export async function searchFoodCatalogPage<Product>(
  repository: FoodCatalogSearchRepository<Product>,
  query: string,
  offset: number,
  limit = 20,
  options: { translateUa?: boolean } = {},
): Promise<{ products: Product[]; hasMore: boolean }> {
  const window = await searchFoodCatalog(repository, query, Math.min(MAX_SEARCH_WINDOW, offset + limit + 1), false, false, options);
  return { products: window.slice(offset, offset + limit), hasMore: window.length > offset + limit };
}

export async function searchFoodCatalog<Product>(
  repository: FoodCatalogSearchRepository<Product>,
  query: string,
  limit = 20,
  alreadyCorrected = false,
  alreadyTranslated = false,
  options: { translateUa?: boolean } = {},
): Promise<Product[]> {
  const plan = buildFoodCatalogSearchPlan(query, limit);
  if (plan.textMode === 'empty' || plan.textMode === 'too-short') return [];
  if (plan.textMode === 'exact') {
    return repository.findByBarcodes(plan.barcodeCandidates, plan.limit);
  }
  // A Ukrainian query is searched as its source words first. When the translated search finds nothing, the query goes on
  // as typed, so a Cyrillic product name in the catalog is still found.
  if (options.translateUa !== false && !alreadyTranslated && repository.translateUaTokens && plan.tokens.some(hasCyrillic)) {
    const translated = (await repository.translateUaTokens(plan.tokens)).join(' ');
    if (translated !== plan.normalizedQuery) {
      const viaGlossary = await searchFoodCatalog(repository, translated, plan.limit, alreadyCorrected, true, options);
      if (viaGlossary.length > 0) return viaGlossary;
    }
  }
  // Names that start with the query come from a btree index in milliseconds and already fill a page for most queries.
  // Similarity search (typos, words inside a name) scans far more rows, so it runs only when the prefix page is short.
  // Both paths order name matches first, so the result is the same for a query that fills the page from prefixes.
  if (plan.textMode === 'fuzzy') {
    const prefix = await repository.searchText({
      normalizedQuery: plan.normalizedQuery,
      tokens: plan.tokens,
      mode: 'prefix',
      limit: plan.limit,
    });
    if (prefix.length >= plan.limit) return prefix;
    // A corrected query answers with its prefix matches even when they fill less than a page: the similarity stages are slow.
    if (alreadyCorrected && prefix.length > 0) return prefix;
    // Names and brands similar to the typed word, before the slower tag search.
    const byName = await repository.searchText({
      normalizedQuery: plan.normalizedQuery,
      tokens: plan.tokens,
      mode: 'fuzzy-name',
      limit: plan.limit,
    });
    if (byName.length >= plan.limit) return byName;
    // Spelling correction only when the typed words find nothing at all: a real rare word is never replaced.
    if (prefix.length === 0 && byName.length === 0 && !alreadyCorrected && repository.correctTokens) {
      const corrected = await repository.correctTokens(plan.tokens);
      if (corrected.join(' ') !== plan.tokens.join(' ')) {
        return searchFoodCatalog(repository, corrected.join(' '), plan.limit, true);
      }
    }
  }
  return repository.searchText({
    normalizedQuery: plan.normalizedQuery,
    tokens: plan.tokens,
    mode: plan.textMode,
    limit: plan.limit,
  });
}
