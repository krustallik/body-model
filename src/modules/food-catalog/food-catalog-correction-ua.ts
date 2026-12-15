/**
 * Typo correction of Ukrainian words against the Ukrainian vocabulary of the translation glossary
 * (food_word_translation_ua_vocab). Pure: the caller passes the typed word, its own vocabulary frequency, and the
 * candidates to consider.
 *
 * The rule is deliberately narrow, because a wrong correction returns a different food than the one typed:
 * - the typed word must be a Ukrainian word of at least four letters that is not in the vocabulary at all (a word the
 *   glossary knows is never corrected, so `кефір` stays `кефір`);
 * - the correction is one edit away on the keyboard (ua-keyboard.ts): a wrong, missing, extra or swapped letter costs
 *   1, and a letter replaced by a neighbouring key costs 0.5;
 * - the candidate must have been seen at least UA_TYPO_RULE.minFreq times;
 * - the nearest candidate wins, then the most frequent one; it is taken only when no other candidate at the same
 *   distance is at least a third as frequent as it.
 *
 * Measured offline on the glossary (≈490 typos per set): random typos 80% corrected, 3.7% wrong; keyboard-realistic
 * typos 83.5% corrected, 3.2% wrong. A correct word absent from the glossary can still be changed when a glossary word
 * one edit away is frequent; the glossary's own odd words (such as `яице`) make that happen most often.
 */

import { typingDistance } from './ua-keyboard';

export type UkrainianCandidate = { word: string; freq: number };

/** Largest typing distance accepted: one ordinary edit, or two replacements by neighbouring keys. */
export const UA_TYPO_RULE = { minLength: 4, minFreq: 2, margin: 3, maxCost: 1 } as const;

const UKRAINIAN_WORD = /^[а-щьюяіїєґ']+$/;

/** True for a lowercase Ukrainian word: the only kind this path touches. Latin and mixed words use the catalog path. */
export function isUkrainianWord(word: string): boolean {
  return UKRAINIAN_WORD.test(word);
}

/** The corrected word, or the typed word unchanged. */
export function chooseUkrainianCorrection(typed: string, ownFreq: number, candidates: UkrainianCandidate[]): string {
  if (!isUkrainianWord(typed) || typed.length < UA_TYPO_RULE.minLength || ownFreq > 0) return typed;
  const scored = candidates
    .filter((c) => c.word !== typed && c.freq >= UA_TYPO_RULE.minFreq && Math.abs(c.word.length - typed.length) <= 1)
    .map((c) => ({ ...c, distance: typingDistance(typed, c.word) }))
    .filter((c) => c.distance <= UA_TYPO_RULE.maxCost + 1e-9);
  if (scored.length === 0) return typed;
  const best = scored.reduce((top, c) => (c.distance < top.distance || (c.distance === top.distance && c.freq > top.freq) ? c : top));
  const contested = scored.some((c) => c !== best && c.distance <= best.distance && c.freq * UA_TYPO_RULE.margin >= best.freq);
  return contested ? typed : best.word;
}
