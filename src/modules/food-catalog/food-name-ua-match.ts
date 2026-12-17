import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import synonymFile from './data/food-name-ua-synonyms-v1.json';

// Inflection endings removed to reach a word's stem. They are normalized like the words (ї→і, й→и), so "ої" and "ій"
// match, and sorted longest first. Only a stem of at least three letters is kept.
// "-ов-" adjectives (рисовий, рисова, рисові) keep their "ов" in the stem: the feminine and plural endings are one letter.
const ENDINGS = ['ями','ами','ових','евих','ого','ому','ими','іми','еві','ська','ський','ське','ські','ий','ій','ої','ів','ей','ах','ях','ам','ям','ом','ем','ою','ею','ую','юю','их','іх','у','ю','а','я','и','і','е','є','о','ь']
  .map((ending) => normalizeUaWord(ending))
  .sort((a, b) => b.length - a.length);

/** Words of one text, with their stems, in the same order. */
export type UaWords = { words: string[]; stems: string[] };

export function normalizeUaWord(word: string): string {
  return word.toLowerCase().replace(/['’ʼ`]/g, '').replace(/ї/g, 'і').replace(/й/g, 'и');
}

// The lemma table is generated locally by scripts/nutrition/build-ua-lemma-table.py and is NOT committed: its dictionary
// source is GPLv3 (see that script). It is read from BODYCAST_FOOD_LEMMA_TABLE when that is set (a missing file then
// fails at startup), otherwise from the default generated path. Without a table the endings rules alone are used.
const DEFAULT_LEMMA_TABLE = path.join(process.cwd(), 'src', 'modules', 'food-catalog', 'data', 'food-lemma-ua-v1.json');

function loadLemmaTable(): Map<string, string> {
  const configured = process.env.BODYCAST_FOOD_LEMMA_TABLE;
  const file = configured || DEFAULT_LEMMA_TABLE;
  if (!existsSync(file)) {
    if (configured) throw new Error(`BODYCAST_FOOD_LEMMA_TABLE points to a missing file: ${configured}`);
    return new Map();
  }
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { forms: Record<string, string> };
  return new Map(Object.entries(parsed.forms));
}

// Word form → lemma. Keys and values are normalized the same way. A form without an entry is its own lemma.
const lemmaByForm = loadLemmaTable();
/** True when a lemma table is loaded; table-only behaviour is then exercised. */
export const lemmaTableLoaded = lemmaByForm.size > 0;

/** The stem of a normalized lemma or unknown word, by the endings rules. */
function ruleStem(normalized: string): string {
  if (normalized.endsWith('ии') && normalized.length - 2 >= 3) return normalized.slice(0, -2);
  for (const ending of ENDINGS) {
    if (normalized.endsWith(ending) && normalized.length - ending.length >= 3) {
      const stem = normalized.slice(0, -ending.length);
      // A soft sign left before the ending goes too: верхньої and верхній share "верхн".
      return stem.endsWith('ь') && stem.length - 1 >= 3 ? stem.slice(0, -1) : stem;
    }
  }
  return normalized;
}

/** The stem key of a word: its dictionary lemma when the table has one, else the endings rules on the word. */
export function uaStem(word: string): string {
  const normalized = normalizeUaWord(word);
  return ruleStem(lemmaByForm.get(normalized) ?? normalized);
}

/** Splits a Ukrainian text into normalized words and their stems. Digits and punctuation separate words. */
export function uaTokens(text: string): UaWords {
  const words = normalizeUaWord(text).split(/[^\p{L}]+/u).filter(Boolean);
  return { words, stems: words.map(uaStem) };
}

let synonymStems: Map<string, Set<string>> | undefined;
function getSynonymStems(): Map<string, Set<string>> {
  if (!synonymStems) {
    synonymStems = new Map();
    for (const group of synonymFile.groups) {
      const stems = group.map(uaStem);
      for (const stem of stems) synonymStems.set(stem, new Set([...(synonymStems.get(stem) ?? []), ...stems]));
    }
  }
  return synonymStems;
}

export type NameMatch = {
  /** Number of query words matched by some word of the name. Word order does not matter here. */
  coverage: number;
  /** The first query word is matched: the name is about the word the person typed first. */
  headMatched: boolean;
  /**
   * 0 the name is exactly the query words in order, 1 it starts with them in order,
   * 2 the query words are together in a window of the name (in any order), 3 otherwise.
   */
  tier: number;
};

/**
 * Matches query words to name words by stem, with synonyms. The last query word also matches a name word it starts,
 * so a half-typed word finds its full form ("морк" → "морква"). Both inputs are prepared once with uaTokens.
 */
export function queryMatchesName(query: UaWords, name: UaWords): NameMatch {
  const q = query.words;
  const qs = query.stems;
  const n = name.words;
  const ns = name.stems;
  const synonyms = getSynonymStems();
  const matches = (qi: number, ni: number) => ns[ni] === qs[qi] || (synonyms.get(qs[qi])?.has(ns[ni]) ?? false);
  const matched = q.map((_, qi) => n.some((__, ni) => matches(qi, ni)
    || (qi === q.length - 1 && q[qi].length >= 3 && n[ni].startsWith(q[qi]))));
  let tier = 3;
  if (q.length === n.length && q.every((_, i) => matches(i, i))) {
    tier = 0;
  } else if (n.length >= q.length && q.every((_, i) => matches(i, i))) {
    tier = 1;
  } else {
    for (let start = 0; start + q.length <= n.length && tier === 3; start += 1) {
      if (q.every((_, i) => matches(i, start + i))) tier = 2;
      else if (q.every((_, qi) => ns.slice(start, start + q.length).some((__, ci) => matches(qi, start + ci)))) tier = 2;
    }
  }
  return { coverage: matched.filter(Boolean).length, headMatched: matched[0] ?? false, tier };
}
