import nameUaFile from './data/food-name-ua-v1.json';
import { queryMatchesName, uaTokens, type UaWords } from './food-name-ua-match';
import { normalizeText } from './food-catalog-normalization';

// A Map, not a plain object: a product named like an Object.prototype member must not read a prototype value.
const namesByEnglish = new Map<string, string>(Object.entries(nameUaFile.names));
const GENERIC_PRODUCT_PREFIXES = ['usda-sr-legacy:', 'usda-foundation:'];

type IndexedName = { englishName: string; nameUa: string; words: UaWords };
let indexed: IndexedName[] | undefined;

/** Every Ukrainian name with its words and stems, prepared once per process: a search only compares, never re-splits. */
function indexedNames(): IndexedName[] {
  if (!indexed) {
    indexed = [...namesByEnglish.entries()].map(([englishName, nameUa]) => ({ englishName, nameUa, words: uaTokens(nameUa) }));
  }
  return indexed;
}

export function ukrainianNameForProduct(product: { id: string; name: string }): string | null {
  return GENERIC_PRODUCT_PREFIXES.some((prefix) => product.id.startsWith(prefix))
    ? namesByEnglish.get(product.name) ?? null
    : null;
}

/** English catalog names whose stored Ukrainian name is an exact normalized match for the input. */
export function englishNamesForExactUkrainianName(name: string): string[] {
  const normalized = normalizeText(name);
  if (!normalized) return [];
  return [...namesByEnglish.entries()]
    .filter(([, nameUa]) => normalizeText(nameUa) === normalized)
    .map(([englishName]) => englishName);
}

/**
 * Ukrainian names that match the query words (in any order, by stem, with synonyms). Full matches come first, then
 * the head word matched, then the tightest word order, then shorter names. The page is cut to `limit`.
 */
export function ukrainianNameMatches(query: string, limit: number): Array<{ englishName: string; nameUa: string }> {
  const normalized = query.toLowerCase().trim().replace(/\s+/g, ' ');
  if (normalized.length < 3 || limit <= 0) return [];
  const queryWords = uaTokens(normalized);
  return indexedNames()
    .map((entry) => ({ entry, score: queryMatchesName(queryWords, entry.words) }))
    .filter(({ score }) => score.contentMatched)
    .sort((a, b) => b.score.coverage - a.score.coverage
      || Number(b.score.headMatched) - Number(a.score.headMatched)
      || a.score.tier - b.score.tier
      || a.entry.nameUa.length - b.entry.nameUa.length
      || a.entry.englishName.localeCompare(b.entry.englishName))
    .slice(0, limit)
    .map(({ entry }) => ({ englishName: entry.englishName, nameUa: entry.nameUa }));
}
