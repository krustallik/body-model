/**
 * Typo correction of Ukrainian words against the Ukrainian vocabulary of the translation glossary
 * (food_word_translation_ua_vocab). Pure: the caller passes the typed word, its own vocabulary frequency, and the
 * candidates to consider.
 *
 * The rule is deliberately narrow, because a wrong correction returns a different food than the one typed:
 * - the typed word must be a Ukrainian word of at least four letters that is not in the vocabulary at all (a word the
 *   glossary knows is never corrected, so `кефір` stays `кефір`);
 * - the correction is exactly one edit away: a wrong, missing, extra or swapped letter (optimal string alignment);
 * - the candidate must have been seen at least UA_TYPO_RULE.minFreq times;
 * - the most frequent candidate wins only when no other candidate is at least a third as frequent as it.
 *
 * Measured offline on 492 generated typos of glossary words (see the QA notes in the PR): 82% corrected, 2% wrong.
 * A word that is correct but absent from the glossary can still be changed when a glossary word one edit away is
 * frequent; the glossary's own odd words (such as `яице`) make that happen most often.
 */

export type UkrainianCandidate = { word: string; freq: number };

export const UA_TYPO_RULE = { minLength: 4, minFreq: 2, margin: 3 } as const;

const UKRAINIAN_WORD = /^[а-щьюяіїєґ']+$/;

/** True for a lowercase Ukrainian word: the only kind this path touches. Latin and mixed words use the catalog path. */
export function isUkrainianWord(word: string): boolean {
  return UKRAINIAN_WORD.test(word);
}

/** Optimal string alignment distance: insert, delete, substitute, and swap of two neighbouring letters. */
export function editDistanceWithSwap(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) rows.push(Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2][j - 2] + 1);
      rows[i][j] = value;
    }
  }
  return rows[a.length][b.length];
}

/** The corrected word, or the typed word unchanged. */
export function chooseUkrainianCorrection(typed: string, ownFreq: number, candidates: UkrainianCandidate[]): string {
  if (!isUkrainianWord(typed) || typed.length < UA_TYPO_RULE.minLength || ownFreq > 0) return typed;
  const neighbours = candidates.filter((c) => c.word !== typed && c.freq >= UA_TYPO_RULE.minFreq && editDistanceWithSwap(typed, c.word) === 1);
  if (neighbours.length === 0) return typed;
  const best = neighbours.reduce((top, candidate) => (candidate.freq > top.freq ? candidate : top));
  const contested = neighbours.some((c) => c !== best && c.freq * UA_TYPO_RULE.margin >= best.freq);
  return contested ? typed : best.word;
}
