import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  hasCyrillic,
  storedTranslations,
  ukrainianVocabulary,
  type GlossaryRow,
} from '../../src/modules/food-catalog/food-word-translation';

/**
 * Loads the reviewed food glossary into food_word_translation and rebuilds food_word_translation_ua_vocab.
 *
 *   npx tsx scripts/nutrition/load-food-word-translation.ts --dir <glossary dir> [--apply]
 *
 * <glossary dir> holds batch-NN.tsv (word, lang, ua, status) and input-batch-NN.tsv (word, count). Without --apply the
 * script only validates and prints the counts. With --apply it replaces the whole table in one transaction, so a rerun
 * with the same files gives the same table (the import is idempotent).
 */
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dirArg = args.indexOf('--dir');
const dir = dirArg >= 0 ? args[dirArg + 1] : undefined;
if (!dir) {
  console.error('Usage: npx tsx scripts/nutrition/load-food-word-translation.ts --dir <glossary dir> [--apply]');
  process.exit(2);
}

const STATUSES = new Set(['ok', 'check', 'skip']);
const UA_LETTERS = /^[а-яіїєґ' ʼ’\-]+$/i;

function readTsv(path: string): string[][] {
  return readFileSync(path, 'utf8').split('\n').slice(1).filter(Boolean).map((line) => line.split('\t'));
}

function loadGlossary(glossaryDir: string): { rows: GlossaryRow[]; problems: string[]; downgraded: number } {
  let downgraded = 0;
  const counts = new Map<string, number>();
  for (const name of readdirSync(glossaryDir).filter((n) => /^input-batch-\d+\.tsv$/.test(n))) {
    for (const [word, count] of readTsv(join(glossaryDir, name))) {
      if (count && /^\d+$/.test(count)) counts.set(word, (counts.get(word) ?? 0) + Number(count));
    }
  }
  const rows: GlossaryRow[] = [];
  const problems: string[] = [];
  for (const name of readdirSync(glossaryDir).filter((n) => /^batch-\d+\.tsv$/.test(n)).sort()) {
    for (const [word, lang, ua, status] of readTsv(join(glossaryDir, name))) {
      if (!word || !lang || !status) { problems.push(`${name}: short row ${word ?? ''}`); continue; }
      if (!STATUSES.has(status)) { problems.push(`${name}: status ${status} for ${word}`); continue; }
      // An `ok` row without a usable Ukrainian phrase is not a translation: it is loaded as skip and counted, never guessed.
      const usable = status !== 'ok' || (UA_LETTERS.test(ua ?? '') && hasCyrillic(ua));
      if (!usable) downgraded++;
      const finalStatus = usable ? (status as GlossaryRow['status']) : 'skip';
      rows.push({ word, lang, ua: usable ? (ua ?? '') : '', status: finalStatus, freq: counts.get(word) ?? 0 });
    }
  }
  return { rows, problems, downgraded };
}

async function main(): Promise<void> {
  const { rows, problems, downgraded } = loadGlossary(dir!);
  const stored = storedTranslations(rows);
  const vocabulary = ukrainianVocabulary(stored);
  const byStatus = stored.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.status]: (acc[row.status] ?? 0) + 1 }), {});
  console.log(JSON.stringify({ rows: rows.length, stored: stored.length, byStatus, uaVocabulary: vocabulary.size, downgradedOkWithoutUkrainian: downgraded, problems: problems.length }));
  if (problems.length > 0) {
    console.error(problems.slice(0, 20).join('\n'));
    throw new Error('The glossary has rows that cannot be loaded; fix them in the batch files first.');
  }
  if (!apply) {
    console.log('Dry run: nothing written. Pass --apply to load.');
    return;
  }
  const prisma = new PrismaClient();
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM food_word_translation`;
      await tx.$executeRaw`DELETE FROM food_word_translation_ua_vocab`;
      const size = 1000;
      for (let start = 0; start < stored.length; start += size) {
        const chunk = stored.slice(start, start + size);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO food_word_translation (word, lang, ua, status, freq)
          VALUES ${Prisma.join(chunk.map((r) => Prisma.sql`(${r.word}, ${r.lang}, ${r.ua}, ${r.status}, ${r.freq})`))}
        `);
      }
      const words = [...vocabulary.entries()];
      for (let start = 0; start < words.length; start += size) {
        const chunk = words.slice(start, start + size);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO food_word_translation_ua_vocab (word, freq)
          VALUES ${Prisma.join(chunk.map(([word, freq]) => Prisma.sql`(${word}, ${freq})`))}
        `);
      }
    }, { timeout: 30 * 60 * 1000 });
    console.log('Loaded.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
