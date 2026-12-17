import { queryMatchesName, uaTokens } from './food-name-ua-match';
/**
 * Orders Ukrainian-name matches so the plain base product comes first.
 *
 * Typing "молоко" should give the ordinary milk, not soy or coconut milk: the query word on its own is the base,
 * the raw or whole form comes next, then fat, flavour and fortification variants, then cooked or processed forms,
 * and last the animal or plant alternatives and names where the word is not the head ("соєве молоко").
 * Within a group, fewer extra words come first, so "Морква сира" stands before "Морква зріла сира".
 *
 * Pure: no I/O and no clock. The search service calls it for Cyrillic queries before it adds the text search results.
 */

// A word that marks the raw, whole or natural form: the base of its food.
const BASE_WORDS = new Set(["сира", "сирий", "сире", "сирі", "сирих"]);
const BASE_STEMS = ["незбиран", "цільн", "натуральн"];
// Cooked, dried, preserved or otherwise processed forms.
const PROCESSED_STEMS = [
  "вар", "смаж", "консерв", "суш", "заморож", "запечен", "печен", "гриль", "копчен", "вял", "маринов",
  "пюре", "сік", "сок", "соус", "паніров", "фрит", "тушк", "відвар", "солен", "кип",
];
// Fat level, flavour, concentration, sweetening and fortification: variants of the same food.
const VARIANT_STEMS = [
  "знежир", "нежир", "зниж", "концентр", "згущ", "сгущ", "сух", "жирн", "шоколад", "ванільн", "ваніл", "полуничн",
  "полуниц", "лимонн", "чорничн", "чорниц", "малинов", "малин", "вишнев", "вишн", "абрикосов", "абрикос", "персиков",
  "персик", "ананас", "манго", "банан", "лайм", "гранат", "ожин", "журавлин", "апельсин", "ягод", "фрукт",
  "вітамін", "збагач", "підсолод", "цукр", "білк", "кальц",
];
// Another animal or plant source, or an ingredient that is not the food named: ranked behind the plain form.
const ALTERNATIVE_STEMS = [
  "овеч", "козя", "буйвол", "грудн", "соєв", "кокос", "горіх", "мигдал", "миндал", "рисов", "вівсян", "арахіс",
  "гречан", "конопл", "льнян", "кешью", "фундук", "тофу", "рослин", "лаурин", "бобов",
];

/** Lowercased words of a Ukrainian name. Apostrophes are dropped (м'ясо → мясо); digits and punctuation split words. */
export function ukrainianNameTokens(text: string): string[] {
  return uaTokens(text).words;
}

function startsWithAny(token: string, stems: readonly string[]): boolean {
  return stems.some((stem) => token.startsWith(stem));
}

function isBaseWord(token: string): boolean {
  return BASE_WORDS.has(token) || startsWithAny(token, BASE_STEMS);
}

function modifierCount(tokens: string[], query: string[]): number {
  return tokens.filter((token) => !query.includes(token) && !isBaseWord(token)).length;
}

function variantRank(tokens: string[], query: string[]): number {
  let rank = 0;
  for (const token of tokens) {
    if (query.includes(token) || isBaseWord(token)) continue;
    if (startsWithAny(token, ALTERNATIVE_STEMS)) return 3;
    if (startsWithAny(token, PROCESSED_STEMS)) rank = Math.max(rank, 2);
    else if (startsWithAny(token, VARIANT_STEMS)) rank = Math.max(rank, 1);
  }
  return rank;
}

export function rankUkrainianNameMatches<T extends { nameUa?: string | null }>(query: string, matches: T[]): T[] {
  const queryWords = uaTokens(query);
  const words = queryWords.words;
  if (words.length === 0 || !words.some((word) => /[\u0400-\u04ff]/u.test(word))) return matches;
  return matches.map((match, index) => {
    const name = uaTokens(match.nameUa ?? '');
    const tokens = name.words;
    const score = queryMatchesName(queryWords, name);
    return { match, index, key: [-score.coverage, Number(!score.headMatched), score.tier, variantRank(tokens, words), modifierCount(tokens, words)] };
  }).sort((a, b) => a.key[0]-b.key[0] || a.key[1]-b.key[1] || a.key[2]-b.key[2] || a.key[3]-b.key[3] || a.key[4]-b.key[4] || a.index-b.index).map(({match}) => match);
}
