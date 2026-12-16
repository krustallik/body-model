type StoredTranslation = { word: string; lang: string; ua: string; status: string; freq: number };

/** Counts the production import must reach. The transaction rolls back if any of them differs. */
export type GlossaryImportExpectations = {
  rows: number;
  vocabulary: number;
  okRows: number;
};

const CHUNK = 1000;

function literal(value: string): string {
  if (value.includes('\u0000')) throw new Error('A glossary value contains a NUL byte.');
  return `'${value.replace(/'/g, "''")}'`;
}

function integer(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`A glossary frequency is not a non-negative integer: ${value}.`);
  return String(value);
}

function insertInChunks<T>(table: string, columns: string, items: readonly T[], render: (item: T) => string): string[] {
  const statements: string[] = [];
  for (let start = 0; start < items.length; start += CHUNK) {
    const values = items.slice(start, start + CHUNK).map(render).join(',\n');
    statements.push(`INSERT INTO ${table} (${columns}) VALUES\n${values};`);
  }
  return statements;
}

/**
 * Builds the one-transaction SQL that replaces the glossary tables. Pure: the same reviewed rows always give the same text,
 * so the archive can be pinned by sha256. The closing DO block asserts the expected counts and raises, which rolls back
 * the whole import when the rows differ from the reviewed dry run.
 */
export function buildGlossaryImportSql(stored: readonly StoredTranslation[], vocabulary: ReadonlyMap<string, number>, expected: GlossaryImportExpectations): string {
  const statements = [
    'SET LOCAL statement_timeout = 0;',
    'DELETE FROM food_word_translation;',
    'DELETE FROM food_word_translation_ua_vocab;',
    ...insertInChunks(
      'food_word_translation',
      'word, lang, ua, status, freq',
      stored,
      (row) => `(${literal(row.word)}, ${literal(row.lang)}, ${literal(row.ua)}, ${literal(row.status)}, ${integer(row.freq)})`,
    ),
    ...insertInChunks(
      'food_word_translation_ua_vocab',
      'word, freq',
      [...vocabulary.entries()],
      ([word, freq]) => `(${literal(word)}, ${integer(freq)})`,
    ),
    `DO $$
BEGIN
  IF (SELECT count(*) FROM food_word_translation) <> ${integer(expected.rows)}
     OR (SELECT count(*) FROM food_word_translation WHERE status = 'ok') <> ${integer(expected.okRows)}
     OR (SELECT count(*) FROM food_word_translation_ua_vocab) <> ${integer(expected.vocabulary)} THEN
    RAISE EXCEPTION 'glossary import counts differ from the reviewed dry run; rolled back';
  END IF;
END
$$;`,
  ];
  return `${statements.join('\n')}\n`;
}
