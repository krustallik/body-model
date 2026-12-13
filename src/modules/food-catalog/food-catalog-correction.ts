/** A nearby word from the catalog vocabulary: how many products use it and how similar it is to the typed word. */
export type CorrectionCandidate = { word: string; freq: number; sim: number };

/** A word used by at least this many products is never corrected. */
export const COMMON_WORD = 50;
/** A correction must be a word used by at least this many products. */
export const MIN_CORRECTION_FREQ = 100;
/** Trigram similarity needed for a correction by similarity. */
export const MIN_SIMILARITY = 0.45;
/** Words shorter than this are never corrected. */
export const MIN_CORRECTED_LENGTH = 4;

/** Classic edit distance (insert, delete, substitute), iterative with two rows. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

/**
 * The correction for one typed word, or the word itself. A rare word (fewer than COMMON_WORD products) is replaced by:
 * 1. the most similar frequent word (trigram similarity, then popularity), or else
 * 2. a frequent word one edit away (a single wrong, missing or extra letter), the most used one.
 * Common words, short words and words without a close frequent neighbour stay as typed.
 */
export function chooseCorrection(typed: string, ownFreq: number, candidates: CorrectionCandidate[]): string {
  if (typed.length < MIN_CORRECTED_LENGTH || ownFreq >= COMMON_WORD) return typed;
  const eligible = candidates.filter((c) => c.word !== typed && c.freq >= MIN_CORRECTION_FREQ && c.freq > ownFreq);
  const bySimilarity = eligible
    .filter((c) => c.sim >= MIN_SIMILARITY)
    .sort((x, y) => (y.sim + 0.05 * Math.log(y.freq)) - (x.sim + 0.05 * Math.log(x.freq)));
  if (bySimilarity.length > 0) return bySimilarity[0].word;
  const oneEdit = eligible
    .filter((c) => editDistance(typed, c.word) <= 1)
    .sort((x, y) => y.freq - x.freq);
  return oneEdit.length > 0 ? oneEdit[0].word : typed;
}
