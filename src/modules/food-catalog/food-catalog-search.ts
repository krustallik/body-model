import { normalizeText } from './food-catalog-normalization';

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

export function buildFoodCatalogSearchPlan(query: string, requestedLimit = 20): FoodCatalogSearchPlan {
  const normalizedQuery = normalizeText(query);
  const tokens = normalizedQuery ? normalizedQuery.split(' ') : [];
  const limit = Math.max(1, Math.min(50, Math.trunc(requestedLimit) || 20));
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
};

/**
 * API routes call this service with a PostgreSQL-backed repository. That keeps
 * ranking/storage in the module boundary and permits test repositories without a DB.
 */
export async function searchFoodCatalog<Product>(
  repository: FoodCatalogSearchRepository<Product>,
  query: string,
  limit = 20,
  alreadyCorrected = false,
): Promise<Product[]> {
  const plan = buildFoodCatalogSearchPlan(query, limit);
  if (plan.textMode === 'empty' || plan.textMode === 'too-short') return [];
  if (plan.textMode === 'exact') {
    return repository.findByBarcodes(plan.barcodeCandidates, plan.limit);
  }
  // Names that start with the query come from a btree index in milliseconds and already fill a page for most queries.
  // Similarity search (typos, words inside a name) scans far more rows, so it runs only when the prefix page is short.
  // Both paths order name matches first, so the result is the same for a query that fills the page from prefixes.
  if (plan.textMode === 'fuzzy') {
    // A typed word the catalog hardly uses is corrected first: its prefix can match unrelated names ("aple" -> "Aplenty").
    if (!alreadyCorrected && repository.correctTokens) {
      const corrected = await repository.correctTokens(plan.tokens);
      if (corrected.join(' ') !== plan.tokens.join(' ')) {
        return searchFoodCatalog(repository, corrected.join(' '), plan.limit, true);
      }
    }
    const prefix = await repository.searchText({
      normalizedQuery: plan.normalizedQuery,
      tokens: plan.tokens,
      mode: 'prefix',
      limit: plan.limit,
    });
    if (prefix.length >= plan.limit) return prefix;
    // A corrected query answers with its prefix matches even when they fill less than a page: the similarity stages are slow.
    if (alreadyCorrected && prefix.length > 0) return prefix;
    // Typos: names and brands first. Tag matches rank below every name match, so they are only needed when names run short.
    const byName = await repository.searchText({
      normalizedQuery: plan.normalizedQuery,
      tokens: plan.tokens,
      mode: 'fuzzy-name',
      limit: plan.limit,
    });
    if (byName.length >= plan.limit) return byName;
  }
  return repository.searchText({
    normalizedQuery: plan.normalizedQuery,
    tokens: plan.tokens,
    mode: plan.textMode,
    limit: plan.limit,
  });
}
