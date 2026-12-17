/**
 * A query equal to a product's own name is that product's direct match, so those products lead the page ahead of
 * any ranking. The ranked list keeps its order; a product that appears in both lists keeps its first (exact) place.
 */
export function withExactMatchesFirst<T extends { id: string }>(exact: readonly T[], ranked: readonly T[]): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const product of [...exact, ...ranked]) {
    if (seen.has(product.id)) continue;
    seen.add(product.id);
    merged.push(product);
  }
  return merged;
}
