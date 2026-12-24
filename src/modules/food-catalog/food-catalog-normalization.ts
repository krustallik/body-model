export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .toLocaleLowerCase('und')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
