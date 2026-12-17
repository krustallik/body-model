import type { Unit } from "../calorie-diary/units";
export type FoodCatalogUnit = Unit;

/** A named household or piece portion; its amount is in the product's own unit. */
export type FoodCatalogPortion = {
  sortOrder: number;
  label: string;
  amount: number;
};

/** API-facing, normalized values are expressed per 100 g or 100 ml. */
export type FoodCatalogProduct = {
  id: string;
  aiAdded?: boolean;
  name: string;
  /** Ukrainian display name from the reviewed translation file; null or absent when none is stored. The name stays the original. */
  nameUa?: string | null;
  brand: string | null;
  barcode: string | null;
  unit: FoodCatalogUnit;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  /** Dietary fibre per 100 g or 100 ml. null is unknown; 0 is a stated zero. Optional for older callers and fixtures. */
  fibreG?: number | null;
  /** True when a user who was not tracking fibre created the product: an unknown fibre then means "not accounted". */
  fibreUntracked?: boolean;
  portions?: FoodCatalogPortion[];
  /** True for products from the imported reference datasets; false for products entered by users. */
  verified?: boolean;
  /** Facts that tell similar products apart; all optional, filled from the source datasets. */
  category?: string | null;
  foodGroup?: string | null;
  description?: string | null;
  packageQuantity?: string | null;
  labels?: string[];
  ingredients?: string | null;
  nutriscore?: 'a' | 'b' | 'c' | 'd' | 'e' | null;
  novaGroup?: 1 | 2 | 3 | 4 | null;
  /** Import files only: how often the source's users scanned the product, used to rank identical names. */
  popularity?: number;
};

/** Provenance carried by import files; it is deliberately not part of the API DTO. */
export type FoodCatalogImportRecord = FoodCatalogProduct & {
  sourceId: string;
  sourceRecordId: string;
  sourceVersion: string;
  sourceUpdatedAt: string;
  countries: string[];
  sourceCountryTags: string[];
  sourceBarcode: string | null;
  qualityFlags: string[];
};

export type FoodCatalogNutrients = Pick<
  FoodCatalogProduct,
  'caloriesKcal' | 'proteinG' | 'fatG' | 'carbsG'
>;
