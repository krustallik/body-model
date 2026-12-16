import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGlossaryFiles } from '../../src/modules/food-catalog/glossary-archive';
import { storedTranslations, ukrainianVocabulary } from '../../src/modules/food-catalog/food-word-translation';
import { buildGlossaryImportSql } from '../../src/modules/food-catalog/glossary-import-sql';

/**
 * Writes the one-transaction SQL that loads the reviewed glossary, and prints its sha256 and counts.
 *
 *   npx tsx scripts/nutrition/build-glossary-import-sql.ts --dir <glossary dir> --out <file.sql>
 *
 * The output is deterministic, so its sha256 is pinned in glossary-import-v1 and checked on the server before it runs.
 */
const args = process.argv.slice(2);
const dirArg = args.indexOf('--dir');
const outArg = args.indexOf('--out');
const dir = dirArg >= 0 ? args[dirArg + 1] : undefined;
const out = outArg >= 0 ? args[outArg + 1] : undefined;
if (!dir || !out) {
  console.error('Usage: npx tsx scripts/nutrition/build-glossary-import-sql.ts --dir <glossary dir> --out <file.sql>');
  process.exit(2);
}

const files = readdirSync(dir)
  .filter((name) => /^(input-)?batch-\d+\.tsv$/.test(name))
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
const { rows, problems } = parseGlossaryFiles(files);
if (problems.length > 0) {
  console.error(problems.slice(0, 20).join('\n'));
  throw new Error('The glossary has rows that cannot be loaded; fix them in the batch files first.');
}
const stored = storedTranslations(rows);
const vocabulary = ukrainianVocabulary(stored);
const okRows = stored.filter((row) => row.status === 'ok').length;
const expected = { rows: stored.length, vocabulary: vocabulary.size, okRows };
const sql = buildGlossaryImportSql(stored, vocabulary, expected);
writeFileSync(out, sql, 'utf8');
const sha256 = createHash('sha256').update(sql).digest('hex');
console.log(JSON.stringify({ ...expected, bytes: Buffer.byteLength(sql), sha256 }));
