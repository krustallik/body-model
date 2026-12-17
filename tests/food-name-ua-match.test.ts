import { describe, expect, it, vi } from 'vitest';
import { lemmaTableLoaded, normalizeUaWord, queryMatchesName, uaStem, uaTokens } from '../src/modules/food-catalog/food-name-ua-match';
import names from '../src/modules/food-catalog/data/food-name-ua-v1.json';
import synonyms from '../src/modules/food-catalog/data/food-name-ua-synonyms-v1.json';

describe('Ukrainian name matching', () => {
  it('stems expected inflections', () => {
    for (const [words, stem] of [[['каші', 'каша', 'каш'], 'каш'], [['персики', 'персик'], 'персик'], [['сира', 'сирий', 'сирі', 'сире'], 'сир'], [['рисові', 'рисовий', 'рисова', 'рисове'], 'рисов'], [['редиска'], 'редиск'], [['маслини', 'маслина'], 'маслин'], [['гранат', 'граната'], 'гранат'], [['помідорів', 'помідори'], 'помідор']] as [string[], string][]) {
      for (const word of words) expect(uaStem(word)).toBe(stem);
    }
    expect(uaStem('персиковий')).toBe('персиков');
  });

  it('reduces forms of the same word to one stem, including the endings that were missed before', () => {
    // "ої" and "ій" endings, instrumental -ом, and a soft sign before the ending.
    expect(uaStem('яловичої')).toBe(uaStem('яловичий'));
    expect(uaStem('молоком')).toBe(uaStem('молоко'));
    expect(uaStem('сиром')).toBe(uaStem('сир'));
    expect(uaStem('верхньої')).toBe(uaStem('верхній'));
    expect(uaStem('плечова')).toBe(uaStem('плечовий'));
  });

  // Needs the generated lemma table (not committed). Runs locally when the table is present; skipped in a clean checkout.
  it.skipIf(!lemmaTableLoaded)('maps forms with a moving vowel or a consonant change to their dictionary lemma', () => {
    // Fleeting vowels and alternations that the endings rules cannot reach; the table holds them.
    expect(uaStem('сіллю')).toBe(uaStem('сіль'));
    expect(uaStem('цукру')).toBe(uaStem('цукор'));
    expect(uaStem('соку')).toBe(uaStem('сік'));
    expect(uaStem('кістці')).toBe(uaStem('кістка'));
    expect(uaStem('ягняти')).toBe(uaStem('ягня'));
  });

  it('normalizes and splits tokens', () => {
    expect(normalizeUaWord("Їж'якʼй")).toBe('іжяки');
    expect(uaTokens('Каша 3, рисова!')).toEqual({ words: ['каша', 'рисова'], stems: ['каш', 'рисов'] });
  });

  it('counts coverage in any order and reports the head word and the tier', () => {
    const score = (query: string, name: string) => queryMatchesName(uaTokens(query), uaTokens(name));
    // Word order does not change coverage; the reversed phrase is a window match (tier 2).
    expect(score('брюссельська капуста', 'Капуста брюссельська варена')).toMatchObject({ coverage: 2, tier: 2 });
    expect(score('перлова крупа', 'Крупа перлова сира').coverage).toBe(2);
    // A word the name does not have lowers coverage but keeps the head match.
    expect(score('буряк столовий', 'Буряк сирий')).toMatchObject({ coverage: 1, headMatched: true });
    // Lemmas: the plural, genitive and nominative forms meet on one stem.
    expect(score('каші', 'Каша рисова варена').coverage).toBe(1);
    expect(score('маслина', 'Маслини стиглі консервовані').coverage).toBe(1);
    expect(score('персики', 'Персики жовті сирі')).toMatchObject({ coverage: 1, tier: 1 });
    // The last word may be half typed: "морк" finds "Морква".
    expect(score('морк', 'Морква сира').coverage).toBe(1);
  });

  it('maps a synonym to its name', () => {
    expect(queryMatchesName(uaTokens('тиква'), uaTokens('Гарбуз сирий')).coverage).toBe(1);
    expect(queryMatchesName(uaTokens('суниця'), uaTokens('Полуниця сира')).coverage).toBe(1);
  });

  it('keeps synonym groups tied to Ukrainian names by stem', () => {
    const nameStems = new Set(uaTokens(Object.values(names.names).join(' ')).stems);
    for (const group of synonyms.groups) {
      expect(group.length).toBeGreaterThanOrEqual(2);
      expect(group.every((word) => word === word.toLowerCase() && /^[Ѐ-ӿ]+$/.test(word))).toBe(true);
      expect(group.some((word) => nameStems.has(uaStem(word)))).toBe(true);
    }
  });

  it('falls back to the endings rules when the configured lemma table is missing', async () => {
    vi.stubEnv('BODYCAST_FOOD_LEMMA_TABLE', '/nonexistent/food-lemma-ua-v1.json');
    vi.resetModules();
    try {
      const fresh = await import('../src/modules/food-catalog/food-name-ua-match');
      expect(fresh.lemmaTableLoaded).toBe(false);
      // Endings rules alone give the same stem for the plural and the base adjective.
      expect(fresh.uaStem('рисові')).toBe('рисов');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('does not count a state word alone as a match', () => {
    const score = (query: string, name: string) => queryMatchesName(uaTokens(query), uaTokens(name));
    // The food is missing from the catalog; only "свіжа" or "сушені" in the name matches. Not a candidate.
    expect(score('грузді свіжі', 'Кінза свіжа').contentMatched).toBe(false);
    expect(score('мойва свіжа', 'Кінза свіжа').contentMatched).toBe(false);
    expect(score('підберезники сушені', 'Лічі сушені').contentMatched).toBe(false);
    // A query of state words only has nothing to match.
    expect(score('свіжі', 'Кінза свіжа').contentMatched).toBe(false);
    // The food word matches: a candidate, and the state word still counts toward the coverage used for ranking.
    expect(score('гриби шиїтаке свіжі', 'Гриби шиїтаке').contentMatched).toBe(true);
    expect(score('гриби шиїтаке свіжі', 'Гриби шиїтаке').coverage).toBe(2);
    expect(score('кінза свіжа', 'Кінза свіжа').contentMatched).toBe(true);
    // Ranking keeps the state word: a full match on the food and the state beats a food-only partial match.
    expect(score('кулінарний банан сирий', 'Банани перестиглі сирі').coverage).toBeGreaterThan(
      score('кулінарний банан сирий', 'Вино кулінарне').coverage,
    );
  });
});
