/** Longest Ukrainian display name the catalog stores; the table has the same limit. */
export const NAME_UA_MAX_LENGTH = 200;

/**
 * The name a person reads in a list: the Ukrainian name when one is stored, otherwise the original name, which is shown
 * grey with a marker. Only the display changes; search still matches the original name and the glossary.
 */
export function displayFoodName(product: { name: string; nameUa?: string | null }): { text: string; original: boolean } {
  const ukrainian = product.nameUa?.trim();
  return ukrainian ? { text: ukrainian, original: false } : { text: product.name, original: true };
}
