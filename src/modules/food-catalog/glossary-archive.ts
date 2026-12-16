import { isUkrainianPhrase, type GlossaryRow } from './food-word-translation';

/** One text file of the glossary archive: its name and its full contents. */
export type GlossaryFile = { name: string; text: string };

export type ParsedGlossary = { rows: GlossaryRow[]; problems: string[]; downgraded: number };

const STATUSES = new Set(['ok', 'check', 'skip']);
const REVIEWED_BATCH = /^batch-\d+\.tsv$/;
const INPUT_BATCH = /^input-batch-\d+\.tsv$/;

function byName(a: GlossaryFile, b: GlossaryFile): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function parseTsv(text: string): string[][] {
  return text.split('\n').slice(1).filter(Boolean).map((line) => line.split('\t'));
}

/**
 * Parses the glossary archive from its files. Pure: the caller reads the files, so the same rules run in the local loader
 * and in the production import. Only `batch-NN.tsv` and `input-batch-NN.tsv` take part; other names are ignored.
 * An `ok` row without a usable Ukrainian phrase is not a translation: it is kept as skip and counted, never guessed.
 */
export function parseGlossaryFiles(files: readonly GlossaryFile[]): ParsedGlossary {
  let downgraded = 0;
  const counts = new Map<string, number>();
  for (const file of files.filter((f) => INPUT_BATCH.test(f.name))) {
    for (const [word, count] of parseTsv(file.text)) {
      if (count && /^\d+$/.test(count)) counts.set(word, (counts.get(word) ?? 0) + Number(count));
    }
  }
  const rows: GlossaryRow[] = [];
  const problems: string[] = [];
  for (const file of files.filter((f) => REVIEWED_BATCH.test(f.name)).sort(byName)) {
    for (const [word, lang, ua, status] of parseTsv(file.text)) {
      if (!word || !lang || !status) { problems.push(`${file.name}: short row ${word ?? ''}`); continue; }
      if (!STATUSES.has(status)) { problems.push(`${file.name}: status ${status} for ${word}`); continue; }
      const usable = status !== 'ok' || isUkrainianPhrase(ua ?? '');
      if (!usable) downgraded++;
      const finalStatus = usable ? (status as GlossaryRow['status']) : 'skip';
      rows.push({ word, lang, ua: usable ? (ua ?? '') : '', status: finalStatus, freq: counts.get(word) ?? 0 });
    }
  }
  return { rows, problems, downgraded };
}
