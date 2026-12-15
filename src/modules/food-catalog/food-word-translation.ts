import { normalizeText } from './food-catalog-normalization';

/** One row of the translation glossary as the loader reads it from the reviewed batches. */
export type GlossaryRow = { word: string; lang: string; ua: string; status: 'ok' | 'check' | 'skip'; freq: number };

/** A Ukrainian search word has at least one Cyrillic letter. Latin words never take this path. */
export function hasCyrillic(token: string): boolean {
  return /[\u0400-\u04FF]/.test(token);
}

/**
 * The stored form of a Ukrainian phrase and of a source word: the catalog's own normalization, so a typed word and a
 * stored word compare equal. Note: the catalog normalization drops the breve of `й` (it becomes `и`), which is why
 * `йогурт` is stored and searched as `иогурт`. Both sides use it, so matching stays exact.
 */
export function translationKey(text: string): string {
  return normalizeText(text);
}

/**
 * Turns the reviewed rows into the stored rows. Only `ok` rows keep their Ukrainian; a `check` or `skip` row is stored
 * without one. Several source words can reach one key (case, accents): the most frequent one is kept.
 */
export function storedTranslations(rows: readonly GlossaryRow[]): Array<{ word: string; lang: string; ua: string; status: string; freq: number }> {
  const byKey = new Map<string, { word: string; lang: string; ua: string; status: string; freq: number }>();
  for (const row of rows) {
    const word = translationKey(row.word);
    const lang = row.lang.trim() || '-';
    const ua = row.status === 'ok' ? translationKey(row.ua) : '';
    if (!word || (row.status === 'ok' && !ua)) continue;
    const key = `${word}\u0000${lang}`;
    const current = byKey.get(key);
    const freq = Math.max(0, Math.trunc(row.freq));
    if (!current || freq > current.freq) byKey.set(key, { word, lang, ua, status: row.status, freq });
  }
  return [...byKey.values()];
}

/**
 * The Ukrainian vocabulary behind typo correction and prefix search: each single word of every `ok` phrase, with the
 * summed frequency of the source words that translate to a phrase containing it. A phrase counts once per word.
 */
export function ukrainianVocabulary(stored: ReadonlyArray<{ ua: string; status: string; freq: number }>): Map<string, number> {
  const vocabulary = new Map<string, number>();
  for (const row of stored) {
    if (row.status !== 'ok' || !row.ua) continue;
    for (const word of new Set(row.ua.split(' '))) {
      if (!word || !hasCyrillic(word)) continue;
      vocabulary.set(word, (vocabulary.get(word) ?? 0) + row.freq);
    }
  }
  for (const [word, freq] of vocabulary) if (freq <= 0) vocabulary.delete(word);
  return vocabulary;
}
