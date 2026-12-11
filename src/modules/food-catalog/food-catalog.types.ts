export type FoodCatalogUnit = 'g' | 'ml';

/** API-facing, normalized values are expressed per 100 g or 100 ml. */
export type FoodCatalogProduct = {
  id: string;
  name: string;
  brand: string | null;
  barcode: string | null;
  unit: FoodCatalogUnit;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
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
