import { describe, expect, it } from 'vitest';
import nameUaFile from '../src/modules/food-catalog/data/food-name-ua-v1.json';
import { displayFoodName } from '../src/modules/food-catalog/food-name-ua';
import { englishNamesForExactUkrainianName, ukrainianNameForProduct, ukrainianNameMatches } from '../src/modules/food-catalog/food-name-ua-index';

describe('food-name-ua-v1 data', () => {
  it('finds English names by exact normalized Ukrainian name', () => {
    expect(englishNamesForExactUkrainianName(' банани   СВІЖІ ')).toContain('Bananas, raw');
    expect(englishNamesForExactUkrainianName('not a Ukrainian catalog name')).toEqual([]);
  });

  it('has a complete, usable versioned glossary', () => {
    expect(nameUaFile.version).toBe(1);
    expect(nameUaFile.source.trim()).not.toBe('');
    expect(Object.keys(nameUaFile.names).length).toBeGreaterThan(6000);
    for (const [englishName, nameUa] of Object.entries(nameUaFile.names)) {
      expect(englishName.trim()).not.toBe('');
      expect(nameUa.trim()).not.toBe('');
      expect(/[\u0400-\u04ff]/.test(nameUa)).toBe(true);
      expect(nameUa).not.toContain('?');
      expect(nameUa.length).toBeLessThanOrEqual(200);
    }
  });
});

describe('ukrainianNameForProduct', () => {
  it('returns a glossary name only for supported generic USDA products', () => {
    const [name, nameUa] = Object.entries(nameUaFile.names)[0];
    expect(ukrainianNameForProduct({ id: `usda-sr-legacy:${name}`, name })).toBe(nameUa);
    expect(ukrainianNameForProduct({ id: 'openfoodfacts:123', name })).toBeNull();
    expect(ukrainianNameForProduct({ id: 'usda-foundation:123', name: 'Unknown food name' })).toBeNull();
  });
});

describe('ukrainianNameMatches', () => {
  it('matches a Ukrainian prefix or a word after a space', () => {
    const matches = ukrainianNameMatches('сир', 500);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every(({ nameUa }) => {
      const lower = nameUa.toLowerCase();
      return lower.startsWith('сир') || lower.includes(' сир');
    })).toBe(true);
  });

  it('requires three characters and respects the limit', () => {
    expect(ukrainianNameMatches('си', 20)).toEqual([]);
    expect(ukrainianNameMatches('сир', 3)).toHaveLength(3);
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
