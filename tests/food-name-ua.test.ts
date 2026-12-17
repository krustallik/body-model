import { describe, expect, it } from 'vitest';
import { displayFoodName, NAME_UA_MAX_LENGTH, parseNameUaFile } from '../src/modules/food-catalog/food-name-ua';

const row = (fields: Record<string, unknown>) => JSON.stringify(fields);

describe('parseNameUaFile', () => {
  it('keeps every usable row and trims the names', () => {
    const text = [
      row({ name_en: 'Carrots, raw', name_uk: '  Морква сира ', source: 'llm:x' }),
      row({ name_en: 'Milk, whole', name_uk: 'Молоко цільне', source: 'llm:x' }),
    ].join('\n');
    const { records, rejected } = parseNameUaFile(text);
    expect(rejected).toEqual([]);
    expect(records).toEqual([
      { nameEn: 'Carrots, raw', nameUk: 'Морква сира', source: 'llm:x' },
      { nameEn: 'Milk, whole', nameUk: 'Молоко цільне', source: 'llm:x' },
    ]);
  });

  it('rejects a row with a reason and a line number instead of loading it', () => {
    const text = [
      'not json',
      row({ name_en: '', name_uk: 'Морква', source: 'llm:x' }),
      row({ name_en: 'Carrots', name_uk: '', source: 'llm:x' }),
      row({ name_en: 'Carrots', name_uk: 'Carrots', source: 'llm:x' }),
      row({ name_en: 'Apple', name_uk: 'Яблуко?', source: 'llm:x' }),
      row({ name_en: 'Pear', name_uk: 'Груша', source: '' }),
      row({ name_en: 'Plum', name_uk: 'Слива', source: 'llm:x' }),
      row({ name_en: 'Plum', name_uk: 'Слива солодка', source: 'llm:x' }),
      row({ name_en: 'Long', name_uk: 'я'.repeat(NAME_UA_MAX_LENGTH + 1), source: 'llm:x' }),
    ].join('\n');
    const { records, rejected } = parseNameUaFile(text);
    expect(records.map((r) => r.nameEn)).toEqual(['Plum']);
    expect(rejected.map((r) => [r.line, r.reason])).toEqual([
      [1, 'not JSON'],
      [2, 'no English name'],
      [3, 'no Ukrainian name'],
      [4, 'Ukrainian name has no Cyrillic letters'],
      [5, 'question mark in the Ukrainian name (characters were lost)'],
      [6, 'no source'],
      [8, 'English name appears twice'],
      [9, 'Ukrainian name is too long'],
    ]);
  });

  it('accepts Latin vitamin letters inside a Ukrainian name', () => {
    const { records, rejected } = parseNameUaFile(row({ name_en: 'Milk, with vitamin D', name_uk: 'Молоко з вітаміном D', source: 'llm:x' }));
    expect(rejected).toEqual([]);
    expect(records[0].nameUk).toBe('Молоко з вітаміном D');
  });
});

describe('displayFoodName', () => {
  it('shows the Ukrainian name when one is stored', () => {
    expect(displayFoodName({ name: 'Carrots, raw', nameUa: 'Морква сира' })).toEqual({ text: 'Морква сира', original: false });
  });

  it('falls back to the original name, marked as original, when there is no Ukrainian name', () => {
    expect(displayFoodName({ name: 'Archway Home Style Cookies', nameUa: null })).toEqual({ text: 'Archway Home Style Cookies', original: true });
    expect(displayFoodName({ name: 'Cookies' })).toEqual({ text: 'Cookies', original: true });
  });

  it('treats a blank stored name as missing', () => {
    expect(displayFoodName({ name: 'Cookies', nameUa: '   ' })).toEqual({ text: 'Cookies', original: true });
  });
});
