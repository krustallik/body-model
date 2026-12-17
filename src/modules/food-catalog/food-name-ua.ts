import { hasCyrillic } from './food-word-translation';

/** Longest Ukrainian display name the catalog stores; the table has the same limit. */
export const NAME_UA_MAX_LENGTH = 200;

export type NameUaRecord = { nameEn: string; nameUk: string; source: string };

export type NameUaRejection = { line: number; reason: string };

/**
 * Parses the reviewed translation file: one JSON object per line with name_en, name_uk and source. A row that cannot be
 * used is reported with its line number and left out, so a bad line never reaches the catalog. Each English name occurs
 * once; a repeat is rejected rather than silently choosing one of two translations.
 */
export function parseNameUaFile(text: string): { records: NameUaRecord[]; rejected: NameUaRejection[] } {
  const records: NameUaRecord[] = [];
  const rejected: NameUaRejection[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const lineNo = index + 1;
    let row: { name_en?: unknown; name_uk?: unknown; source?: unknown };
    try {
      row = JSON.parse(line);
    } catch {
      rejected.push({ line: lineNo, reason: 'not JSON' });
      continue;
    }
    const nameEn = typeof row.name_en === 'string' ? row.name_en.trim() : '';
    const nameUk = typeof row.name_uk === 'string' ? row.name_uk.trim() : '';
    const source = typeof row.source === 'string' ? row.source.trim() : '';
    let reason: string | null = null;
    if (!nameEn) reason = 'no English name';
    else if (!nameUk) reason = 'no Ukrainian name';
    else if (!hasCyrillic(nameUk)) reason = 'Ukrainian name has no Cyrillic letters';
    else if (nameUk.length > NAME_UA_MAX_LENGTH) reason = 'Ukrainian name is too long';
    else if (nameUk.includes('?')) reason = 'question mark in the Ukrainian name (characters were lost)';
    else if (!source) reason = 'no source';
    else if (seen.has(nameEn)) reason = 'English name appears twice';
    if (reason) {
      rejected.push({ line: lineNo, reason });
      continue;
    }
    seen.add(nameEn);
    records.push({ nameEn, nameUk, source });
  }
  return { records, rejected };
}

/**
 * The name a person reads in a list: the Ukrainian name when one is stored, otherwise the original name, which is shown
 * grey with a marker. Only the display changes; search still matches the original name and the glossary.
 */
export function displayFoodName(product: { name: string; nameUa?: string | null }): { text: string; original: boolean } {
  const ukrainian = product.nameUa?.trim();
  return ukrainian ? { text: ukrainian, original: false } : { text: product.name, original: true };
}
