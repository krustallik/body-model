import nameUaFile from './data/food-name-ua-v1.json';

// A Map, not a plain object: a product named like an Object.prototype member must not read a prototype value.
const namesByEnglish = new Map<string, string>(Object.entries(nameUaFile.names));
const GENERIC_PRODUCT_PREFIXES = ['usda-sr-legacy:', 'usda-foundation:'];

export function ukrainianNameForProduct(product: { id: string; name: string }): string | null {
  return GENERIC_PRODUCT_PREFIXES.some((prefix) => product.id.startsWith(prefix))
    ? namesByEnglish.get(product.name) ?? null
    : null;
}

export function ukrainianNameMatches(query: string, limit: number): Array<{ englishName: string; nameUa: string }> {
  const normalized = query.toLowerCase().trim().replace(/\s+/g, ' ');
  if (normalized.length < 3 || limit <= 0) return [];
  return [...namesByEnglish.entries()]
    .filter(([, nameUa]) => {
      const lower = nameUa.toLowerCase();
      return lower.startsWith(normalized) || lower.includes(` ${normalized}`);
    })
    .sort(([englishA, nameA], [englishB, nameB]) => {
      const lowerA = nameA.toLowerCase();
      const lowerB = nameB.toLowerCase();
      const exactOrder = Number(lowerB === normalized) - Number(lowerA === normalized);
      return exactOrder || nameA.length - nameB.length || englishA.localeCompare(englishB);
    })
    .slice(0, limit)
    .map(([englishName, nameUa]) => ({ englishName, nameUa }));
}
