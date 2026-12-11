import type { FoodCatalogNutrients, FoodCatalogUnit } from './food-catalog.types';

export const KCAL_PER_KJ = 1 / 4.184;
export const GRAMS_PER_OUNCE = 28.349523125;
export const GRAMS_PER_POUND = 453.59237;

export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .toLocaleLowerCase('und')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function parseNullableNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value.trim().replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

export function kcalFromKj(value: number | null): number | null {
  return value === null ? null : value * KCAL_PER_KJ;
}

export function per100(
  value: number | null,
  amount: number,
  unit: 'g' | 'ml' | 'oz' | 'lb',
): number | null {
  if (value === null || !Number.isFinite(amount) || amount <= 0) return null;
  const base = unit === 'oz' ? GRAMS_PER_OUNCE : unit === 'lb' ? GRAMS_PER_POUND : amount;
  const baseAmount = unit === 'oz' || unit === 'lb' ? amount * base : amount;
  return (value * 100) / baseAmount;
}

export type NutrientInput = {
  caloriesKcal?: unknown;
  energyKj?: unknown;
  proteinG?: unknown;
  fatG?: unknown;
  carbsG?: unknown;
};

/** Null stays null. An explicit 0 remains a meaningful nutrient value. */
export function normalizeNutrients(input: NutrientInput): FoodCatalogNutrients {
  const kcal = parseNullableNumber(input.caloriesKcal);
  const kj = parseNullableNumber(input.energyKj);
  return {
    caloriesKcal: kcal ?? kcalFromKj(kj),
    proteinG: parseNullableNumber(input.proteinG),
    fatG: parseNullableNumber(input.fatG),
    carbsG: parseNullableNumber(input.carbsG),
  };
}

export function nutrientQualityFlags(
  nutrients: FoodCatalogNutrients,
  unit: FoodCatalogUnit,
): string[] {
  const flags: string[] = [];
  const ranges: Array<[keyof FoodCatalogNutrients, number]> = [
    ['caloriesKcal', 1000],
    ['proteinG', 100],
    ['fatG', 100],
    ['carbsG', 100],
  ];
  for (const [key, maximum] of ranges) {
    const value = nutrients[key];
    if (value !== null && (value < 0 || value > maximum)) flags.push(`out-of-range:${key}`);
  }
  if (unit === 'ml') flags.push('volume-basis');
  if (Object.values(nutrients).every((value) => value === null)) flags.push('no-macros');
  return flags;
}
