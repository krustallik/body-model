import { chooseCorrection, type CorrectionCandidate, type CorrectionThresholds } from "./food-catalog-correction";

/**
 * Correction of Ukrainian typos (`шоклад` → `шоколад`). The catalog vocabulary only holds the words of product names,
 * which are mostly not Ukrainian, so a Ukrainian word is corrected against the Ukrainian side of the translation
 * glossary instead. Pure: the candidates come from the caller (the glossary vocabulary, nearest by trigram similarity).
 *
 * Frequencies here are the summed occurrences of the source words that translate to a word, a different scale from the
 * catalog's product counts (about 41 thousand unique words, the most used near 12.6 thousand, 1,388 of them at 100 or
 * more, 3,115 at 50 or more, as measured on the glossary of 2026-12-15). Hence lower thresholds than the catalog's.
 * Calibrated on that distribution and checked on the imported glossary (scripts/nutrition/qa): 0.7 similarity gave the
 * most correct corrections for the fewest wrong ones on 500 typed words (see the QA report).
 */
export const UA_CORRECTION_THRESHOLDS: CorrectionThresholds = {
  /** A word seen this often is a real word and is never corrected. */
  commonWord: 20,
  /** A correction must be a word seen at least this often (about 2,700 vocabulary words of the imported glossary). */
  minCorrectionFreq: 60,
  /** Trigram similarity to the intended word; 0.45 corrected more words but also changed more to the wrong word. */
  minSimilarity: 0.7,
  /** Short Ukrainian words (`сир`, `мед`, `сіль`) are never touched: one wrong letter makes another real word. */
  minLength: 4,
};

const UKRAINIAN_WORD = /^[а-щьюяіїєґ']+$/;

/** True for a lowercase Ukrainian word: the only kind this path touches. Latin and mixed words use the catalog path. */
export function isUkrainianWord(word: string): boolean {
  return UKRAINIAN_WORD.test(word);
}

/** The corrected word, or the typed word unchanged (not Ukrainian, short, common, or without a close frequent neighbour). */
export function chooseUkrainianCorrection(typed: string, ownFreq: number, candidates: CorrectionCandidate[]): string {
  if (!isUkrainianWord(typed)) return typed;
  return chooseCorrection(typed, ownFreq, candidates, UA_CORRECTION_THRESHOLDS);
}
