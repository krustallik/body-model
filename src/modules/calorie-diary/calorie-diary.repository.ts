import { englishNamesForExactUkrainianName } from "@/modules/food-catalog/food-name-ua-index";
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";
import { ukrainianNameForProduct } from "@/modules/food-catalog/food-name-ua-index";
import { readFibreTracking } from "./fibre-tracking";
import { isMealSlot } from "./meal-slots";
import type { AgentEntryPatchInput, DiaryCreateInput, DiaryEntryDto, DiaryPatchInput, DiaryQuickCreateInput, DiaryTotals } from "./calorie-diary.schema";
import { isUsOnlyPortionLabel } from "@/modules/food-catalog/portion-units";
import { unitBasis, type Unit } from "./units";

import { diaryTotals as totals } from "./calorie-diary.totals";

export class DiaryIdempotencyConflictError extends Error {
  constructor() { super("idempotency key was already used with a different request"); this.name = "DiaryIdempotencyConflictError"; }
}

export class DiaryCatalogProductUnavailableError extends Error {
  constructor() { super("catalog product is unavailable to this profile"); this.name = "DiaryCatalogProductUnavailableError"; }
}

export class DiaryQuickEntryAmountError extends Error {
  constructor() { super("a quick entry has no portion to change"); this.name = "DiaryQuickEntryAmountError"; }
}

export class DiaryCatalogPortionUnavailableError extends Error {
  constructor() { super("catalog portion is unavailable for this product"); this.name = "DiaryCatalogPortionUnavailableError"; }
}

export class DiaryPortionAmountError extends Error {
  constructor() { super("a portion entry is sized by its portion count, not by amount"); this.name = "DiaryPortionAmountError"; }
}

export class DiaryQuickEntryOnlyError extends Error {
  constructor() { super("only a quick entry can change its name or nutrition"); this.name = "DiaryQuickEntryOnlyError"; }
}

export class DiaryVariantEntryError extends Error {
  constructor() { super("only a plain grams or millilitres entry can switch its catalog source"); this.name = "DiaryVariantEntryError"; }
}

export class DiaryVariantUnitError extends Error {
  constructor() { super("the chosen catalog product is measured in another unit"); this.name = "DiaryVariantUnitError"; }
}

export class DiaryPortionEntryError extends Error {
  constructor() { super("only a portion entry has a portion count"); this.name = "DiaryPortionEntryError"; }
}

export class DiaryPatchConflictError extends Error {
  constructor() { super("a portion switch cannot be combined with an amount, a portion count or a catalog source"); this.name = "DiaryPatchConflictError"; }
}

// The newest entry of one food: what it was logged as. amount is grams (or millilitres) in total, portionCount is set for a portion.
export type DiaryLastEntry = {
  amount: number;
  unit: Unit;
  portionLabel: string | null;
  portionCount: number | null;
};

export type DiaryRecentProduct = {
  id?: string;
  /** Ukrainian display name of the catalog product, when a reviewed one is stored. The name stays the logged name. */
  nameUa?: string;
  name: string;
  brand: string | null;
  barcode: string | null;
  unit: Unit;
  caloriesKcal: number | null;
  proteinG: number | null;
  fatG: number | null;
  carbsG: number | null;
  // Fibre per 100 as snapshotted; null is unknown. fibreUntracked: logged without fibre accounting.
  fibreG?: number | null;
  fibreUntracked?: boolean;
  verified?: boolean;
  aiAdded?: boolean;
  portions?: Array<{ sortOrder: number; label: string; amount: number }>;
  lastEntry?: DiaryLastEntry;
};

// Entries do not store the catalog id, so a logged food is identified by its barcode, else by its name and brand.
function foodIdentity(row: { name: string; brand: string | null; barcode: string | null }): string {
  return row.barcode ? `barcode:${row.barcode}` : `name:${row.name}\u0000${row.brand ?? ""}`;
}

// A quick entry's source; an entry an AI agent wrote is a quick entry too, marked with its own source value.
const AI_QUICK_SOURCE = "ai-quick";
const AI_CATALOG_SOURCE = "ai-catalog";
// A catalog product an agent added: visible to all, never verified, marked "ШІ" (same rule as food-catalog VERIFIED SQL).
const AI_AGENT_SOURCE = "ai-agent";
const isVerifiedCatalogProduct = (product: { sourceId: string; qualityFlags?: string[] | null }) =>
  product.sourceId !== "user" && product.sourceId !== AI_AGENT_SOURCE && !(product.qualityFlags ?? []).includes("user-corrected");
export const isQuickSource = (source: string): boolean => source === "quick" || source === AI_QUICK_SOURCE;

function roundAmount(value: number): number {
  return Math.round(value * 100) / 100;
}

// The catalog product an entry was logged from. Entries keep no catalog id, so the match is the food's own identity:
// its name and unit, with its barcode when it has one (one barcode is one product) or its brand when it has none.
async function catalogProductForEntry(db: Prisma.TransactionClient, profileId: number, entry: { name: string; brand: string | null; barcode: string | null; unit: string }): Promise<string | null> {
  const identity = entry.barcode === null
    ? Prisma.sql`p.barcode IS NULL AND p.brand IS NOT DISTINCT FROM ${entry.brand}`
    : Prisma.sql`p.barcode = ${entry.barcode}`;
  const names = [entry.name, ...englishNamesForExactUkrainianName(entry.name)];
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p.id AS "id" FROM food_catalog_products p
    WHERE p.duplicate_of IS NULL AND p.name IN (${Prisma.join(names)}) AND p.unit = ${entry.unit}
      AND (p.profile_id IS NULL OR p.profile_id = ${profileId}) AND ${identity}
    ORDER BY (p.name = ${entry.name}) DESC, (p.profile_id IS NULL) DESC, p.id
    LIMIT 1
  `);
  return rows[0]?.id ?? null;
}

// The portions of the entry's own catalog product, in sort order. Only grams and millilitres foods have portions here.
async function catalogPortionsOf(db: Prisma.TransactionClient, productId: string): Promise<Array<{ sortOrder: number; label: string; amount: number }>> {
  const rows = await db.$queryRaw<Array<{ sortOrder: number; label: string; amount: number }>>(Prisma.sql`
    SELECT sort_order AS "sortOrder", label, amount FROM food_catalog_portions WHERE product_id = ${productId} ORDER BY sort_order
  `);
  return rows.filter((portion) => !isUsOnlyPortionLabel(portion.label));
}

function amountValue(per: number | null, amount: number, basis: number): number | null {
  return per === null ? null : per * amount / basis;
}

function toEntry(row: {
  id: number; date: string; name: string; brand: string | null; barcode: string | null;
  amount: number; unit: string; caloriesKcalPer100: number | null; proteinGPer100: number | null;
  fatGPer100: number | null; carbsGPer100: number | null; mealSlot: string; source: string;
  portionLabel: string | null; portionCount: number | null;
  // Absent only on a test double or an old stored response; an entry from before fibre was written without accounting.
  fibreGPer100?: number | null; fibreUntracked?: boolean;
}): DiaryEntryDto {
  const basis = unitBasis(row.unit as Unit);
  return {
    id: row.id, date: row.date, name: row.name, brand: row.brand, barcode: row.barcode,
    amount: row.amount, unit: row.unit as Unit,
    caloriesKcal: amountValue(row.caloriesKcalPer100, row.amount, basis),
    proteinG: amountValue(row.proteinGPer100, row.amount, basis), fatG: amountValue(row.fatGPer100, row.amount, basis),
    carbsG: amountValue(row.carbsGPer100, row.amount, basis),
    fibreG: amountValue(row.fibreGPer100 ?? null, row.amount, basis),
    fibreUntracked: row.fibreUntracked ?? true,
    per100: { caloriesKcal: row.caloriesKcalPer100, proteinG: row.proteinGPer100, fatG: row.fatGPer100, carbsG: row.carbsGPer100, fibreG: row.fibreGPer100 ?? null },
    mealSlot: isMealSlot(row.mealSlot) ? row.mealSlot : "snack",
    quick: isQuickSource(row.source),
    aiAssisted: row.source === AI_QUICK_SOURCE || row.source === AI_CATALOG_SOURCE,
    portionLabel: row.portionLabel,
    portionCount: row.portionCount,
  };
}


function digest(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export class CalorieDiaryRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async list(profileId: number, date: string): Promise<{ entries: DiaryEntryDto[]; totals: DiaryTotals }> {
    const rows = await this.client.calorieDiaryEntry.findMany({ where: { profileId, date }, orderBy: { id: "asc" } });
    const entries = rows.map(toEntry);
    return { entries, totals: totals(entries) };
  }

  // Foods this profile logged before, newest first, one per distinct snapshot. A food that still matches a catalog
  // row exactly carries that row's id and portions, so logging it again reuses the catalog product instead of
  // creating a new profile product each time. Entries an AI agent wrote are left out: neither the list nor the last
  // amount follows them, so the amount is always the one the person typed last.
  async recent(profileId: number, limit = 30): Promise<DiaryRecentProduct[]> {
    const rows = await this.client.calorieDiaryEntry.findMany({
      where: { profileId },
      orderBy: { id: "desc" },
      take: 300,
      select: { source: true, name: true, brand: true, barcode: true, unit: true, caloriesKcalPer100: true, proteinGPer100: true, fatGPer100: true, carbsGPer100: true, fibreGPer100: true, fibreUntracked: true },
    });
    const seen = new Set<string>();
    const picked: typeof rows = [];
    for (const row of rows) {
      const key = JSON.stringify([row.name, row.brand, row.barcode, row.unit, row.caloriesKcalPer100, row.proteinGPer100, row.fatGPer100, row.carbsGPer100, row.fibreGPer100, row.fibreUntracked]);
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(row);
      if (picked.length === limit) break;
    }
    if (picked.length === 0) return [];
    const names = [...new Set(picked.map((row) => row.name))];
    const candidates = await this.client.$queryRaw<Array<{ id: string; sourceId: string; qualityFlags: string[] | null; name: string; brand: string | null; barcode: string | null; unit: string; caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null }>>(Prisma.sql`
      SELECT id, source_id AS "sourceId", quality_flags AS "qualityFlags", name, brand, barcode, unit, calories_kcal AS "caloriesKcal", protein_g AS "proteinG",
             fat_g AS "fatG", carbs_g AS "carbsG"
      FROM food_catalog_products
      WHERE name IN (${Prisma.join(names)})
    `);
    const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-6);
    const matched = picked.map((row) => {
      const found = candidates.find((candidate) =>
        candidate.name === row.name && (candidate.brand ?? null) === (row.brand ?? null) && (candidate.barcode ?? null) === (row.barcode ?? null)
        && candidate.unit === row.unit && same(candidate.caloriesKcal, row.caloriesKcalPer100) && same(candidate.proteinG, row.proteinGPer100)
        && same(candidate.fatG, row.fatGPer100) && same(candidate.carbsG, row.carbsGPer100));
      return { row, id: found?.id ?? null, verified: row.source === AI_QUICK_SOURCE ? false : found ? isVerifiedCatalogProduct(found) : false, aiAdded: row.source === AI_QUICK_SOURCE || found?.sourceId === AI_AGENT_SOURCE, nameUa: found ? ukrainianNameForProduct(found) : null };
    });
    const ids = matched.flatMap((item) => (item.id ? [item.id] : []));
    const portions = ids.length === 0 ? [] : await this.client.$queryRaw<Array<{ productId: string; sortOrder: number; label: string; amount: number }>>(Prisma.sql`
      SELECT product_id AS "productId", sort_order AS "sortOrder", label, amount
      FROM food_catalog_portions
      WHERE product_id IN (${Prisma.join(ids)})
      ORDER BY product_id, sort_order
    `);
    // The newest entry of each food: diary day, then the moment it was logged, then id. Dates are the diary days (Europe/Bratislava).
    // One row per (name, brand, barcode) is enough, since the newest entry of a food is the newest of its own combination.
    // The row order is not relied on: each food keeps the entry that ranks highest.
    const lastRows = await this.client.calorieDiaryEntry.findMany({
      where: { profileId, name: { in: names } },
      distinct: ["name", "brand", "barcode"],
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      select: { id: true, date: true, createdAt: true, name: true, brand: true, barcode: true, unit: true, amount: true, portionLabel: true, portionCount: true },
    });
    const ranksAfter = (a: [string, number, number], b: [string, number, number]) => (a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]);
    const newest = new Map<string, { rank: [string, number, number]; last: DiaryLastEntry }>();
    for (const row of lastRows) {
      const key = foodIdentity(row);
      const rank: [string, number, number] = [row.date, row.createdAt.getTime(), row.id];
      const current = newest.get(key);
      if (!current || ranksAfter(rank, current.rank)) {
        newest.set(key, { rank, last: { amount: row.amount, unit: row.unit as Unit, portionLabel: row.portionLabel, portionCount: row.portionCount } });
      }
    }
    const lastByFood = new Map([...newest].map(([key, value]) => [key, value.last]));
    // Snapshots that differ only in fibre (or a value the catalog row does not separate) map to one catalog product:
    // list it once, at its newest snapshot, so a product id is never repeated in the list.
    const listedIds = new Set<string>();
    const unique = matched.filter(({ id }) => {
      if (!id) return true;
      if (listedIds.has(id)) return false;
      listedIds.add(id);
      return true;
    });
    return unique.map(({ row, id, verified, aiAdded, nameUa }) => {
      const lastEntry = lastByFood.get(foodIdentity(row));
      return {
        ...(id ? { id, verified, ...(nameUa ? { nameUa } : {}) } : {}),
        ...(aiAdded ? { aiAdded: true, verified: false } : {}),
        name: row.name,
        brand: row.brand,
        barcode: row.barcode,
        unit: row.unit as Unit,
        caloriesKcal: row.caloriesKcalPer100,
        proteinG: row.proteinGPer100,
        fatG: row.fatGPer100,
        carbsG: row.carbsGPer100,
        fibreG: row.fibreGPer100,
        fibreUntracked: row.fibreUntracked,
        ...(id ? { portions: portions.filter((portion) => portion.productId === id && !isUsOnlyPortionLabel(portion.label)).map(({ sortOrder, label, amount }) => ({ sortOrder, label, amount })) } : {}),
        ...(lastEntry ? { lastEntry } : {}),
      };
    });
  }

  async create(profileId: number, input: DiaryCreateInput, idempotencyKey: string, options: { aiAssisted?: boolean } = {}): Promise<DiaryEntryDto> {
    const aiAssisted = options.aiAssisted === true;
    return this.runIdempotent(profileId, idempotencyKey, digest({ ...input, ...(aiAssisted ? { aiAssisted } : {}) }), async (tx) => {
      let source = "manual";
      let unit = input.unit;
      let amount = input.amount;
      let portionLabel: string | null = null;
      let portionAmount: number | null = null;
      let portionCount: number | null = null;
      let caloriesKcalPer100 = input.caloriesKcal, proteinGPer100 = input.proteinG, fatGPer100 = input.fatG, carbsGPer100 = input.carbsG;
      let fibreGPer100: number | null = null;
      let fibreUntracked = true;
      if (input.catalogProductId) {
        const portion = input.portion;
        const products = await tx.$queryRaw<Array<{ sourceId: string; unit: string; caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null; fibreG: number | null; fibreUntracked: boolean; portionLabel: string | null; portionAmount: number | null }>>(Prisma.sql`
          SELECT p.source_id AS "sourceId", p.unit AS "unit", p.calories_kcal AS "caloriesKcal", p.protein_g AS "proteinG", p.fat_g AS "fatG", p.carbs_g AS "carbsG", p.fibre_g AS "fibreG", p.fibre_untracked AS "fibreUntracked",
                 fp.label AS "portionLabel", fp.amount AS "portionAmount"
          FROM food_catalog_products p
          LEFT JOIN food_catalog_portions fp
            ON fp.product_id = p.id AND ${portion ? Prisma.sql`fp.sort_order = ${portion.position}` : Prisma.sql`FALSE`}
          WHERE p.id = ${input.catalogProductId}
          LIMIT 1
        `);
        const product = products[0];
        if (!product) throw new DiaryCatalogProductUnavailableError();
        source = aiAssisted ? AI_CATALOG_SOURCE : product.sourceId;
        // The server takes fibre from the catalog row it is logging, whatever the client sent, like the other nutrients' source.
        if (aiAssisted) {
          caloriesKcalPer100 = product.caloriesKcal; proteinGPer100 = product.proteinG;
          fatGPer100 = product.fatG; carbsGPer100 = product.carbsG;
        }
        fibreGPer100 = product.fibreG;
        fibreUntracked = product.fibreUntracked;
        if (portion) {
          if (product.portionLabel === null || product.portionAmount === null) throw new DiaryCatalogPortionUnavailableError();
          // A portion is measured in the product's own unit, so the entry takes that unit whatever the client sent.
          unit = product.unit === "ml" || product.unit === "pc" || product.unit === "sv" ? product.unit : "g";
          portionLabel = product.portionLabel;
          portionAmount = product.portionAmount;
          portionCount = portion.count;
          amount = roundAmount(portionAmount * portionCount);
        }
      } else {
        // A profile that does not count fibre cannot have stated it: whatever arrives is dropped, and the entry says so.
        const fibreTracked = await readFibreTracking(tx, profileId);
        const product = await new PrismaFoodCatalogRepository(tx, profileId).createProfileProduct(profileId, {
          name: input.name,
          brand: input.brand,
          barcode: input.barcode,
          unit: input.unit,
          caloriesKcal: input.caloriesKcal,
          proteinG: input.proteinG,
          fatG: input.fatG,
          carbsG: input.carbsG,
          fibreG: fibreTracked ? input.fibreG ?? null : null,
        }, { fibreTracked });
        source = "user";
        fibreGPer100 = product.fibreG ?? null;
        fibreUntracked = product.fibreUntracked ?? !fibreTracked;
      }
      if (amount === undefined) throw new Error("amount is required without a portion");
      const row = await tx.calorieDiaryEntry.create({ data: {
        profileId, date: input.date, name: input.name, brand: input.brand, barcode: input.barcode,
        amount, unit, basisAmount: unitBasis(unit),
        caloriesKcalPer100, proteinGPer100, fatGPer100, carbsGPer100, fibreGPer100, fibreUntracked, source, mealSlot: input.mealSlot,
        portionLabel, portionAmount, portionCount, catalogProductId: input.catalogProductId ?? null,
      } });
      return toEntry(row);
    });
  }

  // A one-off intake. Values are stored per 100 with amount 100, so totals equal the entered values.
  // It creates no catalog product and no dish.
  async createQuick(profileId: number, input: DiaryQuickCreateInput, idempotencyKey: string, options: { aiAssisted?: boolean } = {}): Promise<DiaryEntryDto> {
    const aiAssisted = options.aiAssisted === true;
    return this.runIdempotent(profileId, idempotencyKey, digest({ quick: true, ...input, ...(aiAssisted ? { aiAssisted } : {}) }), async (tx) => {
      // The agent endpoint requires fibre, so what an agent states is accounted for whatever the owner's switch says.
      // A person's entry counts fibre only while the profile tracks it.
      const fibreAccounted = aiAssisted || await readFibreTracking(tx, profileId);
      const row = await tx.calorieDiaryEntry.create({ data: {
        profileId, date: input.date, name: input.name, brand: null, barcode: null,
        amount: 100, unit: "g", basisAmount: 100,
        caloriesKcalPer100: input.caloriesKcal, proteinGPer100: input.proteinG,
        fatGPer100: input.fatG, carbsGPer100: input.carbsG, source: aiAssisted ? AI_QUICK_SOURCE : "quick", mealSlot: input.mealSlot,
        fibreGPer100: fibreAccounted ? input.fibreG ?? null : null, fibreUntracked: !fibreAccounted,
      } });
      return toEntry(row);
    });
  }

  async update(profileId: number, id: number, patch: DiaryPatchInput): Promise<DiaryEntryDto | null> {
    try {
      return await this.client.$transaction(async (tx) => {
        const current = await tx.calorieDiaryEntry.findUnique({
          where: { profileId_id: { profileId, id } },
          select: { source: true, unit: true, amount: true, portionAmount: true, name: true, brand: true, barcode: true, catalogProductId: true },
        });
        if (!current) return null;
        const data: Prisma.CalorieDiaryEntryUpdateInput = {};
        if (patch.mealSlot !== undefined) data.mealSlot = patch.mealSlot;
        if (patch.portion !== undefined) {
          // A portion switch sets the whole measure: only a grams amount may come with the switch back to grams.
          if (patch.portion === null ? patch.portionCount !== undefined || patch.catalogProductId !== undefined : patch.amount !== undefined || patch.portionCount !== undefined || patch.catalogProductId !== undefined) {
            throw new DiaryPatchConflictError();
          }
          if (isQuickSource(current.source)) throw new DiaryQuickEntryAmountError();
          if (patch.portion === null) {
            if (current.portionAmount !== null) {
              // Back to grams: the entry keeps its total amount unless a new one is sent.
              data.portionLabel = null;
              data.portionAmount = null;
              data.portionCount = null;
              if (patch.amount === undefined) data.amount = current.amount;
            }
          } else {
            if (current.unit !== "g" && current.unit !== "ml") throw new DiaryVariantUnitError();
            const productId = current.catalogProductId ?? await catalogProductForEntry(tx, profileId, { name: current.name, brand: current.brand, barcode: current.barcode, unit: current.unit });
            const option = productId ? (await catalogPortionsOf(tx, productId)).find((portion) => portion.sortOrder === patch.portion?.sortOrder) : undefined;
            if (!option) throw new DiaryCatalogPortionUnavailableError();
            data.portionLabel = option.label;
            data.portionAmount = option.amount;
            data.portionCount = patch.portion.count;
            data.amount = roundAmount(option.amount * patch.portion.count);
          }
        }
        if (patch.amount !== undefined) {
          if (isQuickSource(current.source)) throw new DiaryQuickEntryAmountError();
          // A portion entry keeps its amount from its portion count; only a switch back to grams may set it.
          if (current.portionAmount !== null && patch.portion !== null) throw new DiaryPortionAmountError();
          data.amount = patch.amount;
        }
        if (patch.catalogProductId !== undefined) {
          if (isQuickSource(current.source) || current.portionAmount !== null) throw new DiaryVariantEntryError();
          const products = await tx.$queryRaw<Array<{ fibreG: number | null; fibreUntracked: boolean; sourceId: string; name: string; brand: string | null; barcode: string | null; unit: string; caloriesKcal: number | null; proteinG: number | null; fatG: number | null; carbsG: number | null }>>(Prisma.sql`
            SELECT p.source_id AS "sourceId", p.name AS "name", p.brand AS "brand", p.barcode AS "barcode", p.unit AS "unit",
                   p.calories_kcal AS "caloriesKcal", p.protein_g AS "proteinG", p.fat_g AS "fatG", p.carbs_g AS "carbsG",
                   p.fibre_g AS "fibreG", p.fibre_untracked AS "fibreUntracked"
            FROM food_catalog_products p
            WHERE p.id = ${patch.catalogProductId}
          `);
          const product = products[0];
          if (!product) throw new DiaryCatalogProductUnavailableError();
          if (product.unit !== current.unit) throw new DiaryVariantUnitError();
          data.name = product.name;
          data.brand = product.brand;
          data.barcode = product.barcode;
          data.source = product.sourceId;
          data.catalogProductId = patch.catalogProductId;
          data.caloriesKcalPer100 = product.caloriesKcal;
          data.proteinGPer100 = product.proteinG;
          data.fatGPer100 = product.fatG;
          data.carbsGPer100 = product.carbsG;
          data.fibreGPer100 = product.fibreG;
          data.fibreUntracked = product.fibreUntracked;
        }
        const nutritionPatch = [patch.name, patch.caloriesKcal, patch.proteinG, patch.fatG, patch.carbsG].some((item) => item !== undefined);
        if (nutritionPatch) {
          if (!isQuickSource(current.source)) throw new DiaryQuickEntryOnlyError();
          if (patch.name !== undefined) data.name = patch.name;
          if (patch.caloriesKcal !== undefined) data.caloriesKcalPer100 = patch.caloriesKcal;
          if (patch.proteinG !== undefined) data.proteinGPer100 = patch.proteinG;
          if (patch.fatG !== undefined) data.fatGPer100 = patch.fatG;
          if (patch.carbsG !== undefined) data.carbsGPer100 = patch.carbsG;
        }
        // A profile that does not count fibre never saw the field, so a fibre in its patch is ignored.
        if (patch.fibreG !== undefined && isQuickSource(current.source) && await readFibreTracking(tx, profileId)) {
          data.fibreGPer100 = patch.fibreG;
          data.fibreUntracked = false;
        }
        if (patch.portionCount !== undefined) {
          if (current.portionAmount === null) throw new DiaryPortionEntryError();
          data.portionCount = patch.portionCount;
          data.amount = roundAmount(current.portionAmount * patch.portionCount);
        }
        const row = await tx.calorieDiaryEntry.update({ where: { profileId_id: { profileId, id } }, data });
        return toEntry(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
      throw error;
    }
  }

  // The portions an entry can switch to: its own catalog food's portions. null when the entry does not exist.
  async portionsForEntry(profileId: number, id: number): Promise<Array<{ sortOrder: number; label: string; amount: number }> | null> {
    const entry = await this.client.calorieDiaryEntry.findUnique({
      where: { profileId_id: { profileId, id } },
      select: { source: true, name: true, brand: true, barcode: true, unit: true, catalogProductId: true },
    });
    if (!entry) return null;
    if (isQuickSource(entry.source) || (entry.unit !== "g" && entry.unit !== "ml")) return [];
    const productId = entry.catalogProductId ?? await catalogProductForEntry(this.client, profileId, entry);
    return productId ? catalogPortionsOf(this.client, productId) : [];
  }

  async entryById(profileId: number, id: number): Promise<DiaryEntryDto | null> {
    const row = await this.client.calorieDiaryEntry.findUnique({ where: { profileId_id: { profileId, id } } });
    return row ? toEntry(row) : null;
  }

  /**
   * An agent's edit of any entry of its profile. Values are for the whole entry, as a read returns them, and are stored as
   * the entry's own per-basis snapshot, so a catalog product is never touched. A stated fibre is accounted for, whatever
   * the owner's switch says. Quick and portion entries keep their fixed amount.
   */
  async agentUpdate(profileId: number, id: number, patch: AgentEntryPatchInput): Promise<DiaryEntryDto | null> {
    try {
      return await this.client.$transaction(async (tx) => {
        const current = await tx.calorieDiaryEntry.findUnique({
          where: { profileId_id: { profileId, id } },
          select: { source: true, unit: true, amount: true, portionAmount: true },
        });
        if (!current) return null;
        const data: Prisma.CalorieDiaryEntryUpdateInput = {};
        if (patch.name !== undefined) data.name = patch.name;
        if (patch.date !== undefined) data.date = patch.date;
        if (patch.mealSlot !== undefined) data.mealSlot = patch.mealSlot;
        if (patch.amount !== undefined) {
          if (isQuickSource(current.source)) throw new DiaryQuickEntryAmountError();
          if (current.portionAmount !== null) throw new DiaryPortionAmountError();
          data.amount = patch.amount;
        }
        const amount = patch.amount ?? current.amount;
        const basis = unitBasis(current.unit as Unit);
        const perBasis = (total: number) => total * basis / amount;
        if (patch.caloriesKcal !== undefined) data.caloriesKcalPer100 = perBasis(patch.caloriesKcal);
        if (patch.proteinG !== undefined) data.proteinGPer100 = perBasis(patch.proteinG);
        if (patch.fatG !== undefined) data.fatGPer100 = perBasis(patch.fatG);
        if (patch.carbsG !== undefined) data.carbsGPer100 = perBasis(patch.carbsG);
        if (patch.fibreG !== undefined) {
          data.fibreGPer100 = perBasis(patch.fibreG);
          data.fibreUntracked = false;
        }
        const row = await tx.calorieDiaryEntry.update({ where: { profileId_id: { profileId, id } }, data });
        return toEntry(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
      throw error;
    }
  }

  // Days that have at least one entry, newest first. Used for the streak; capped so the query stays small.
  async recentLoggedDates(profileId: number, limit = 1000): Promise<string[]> {
    const rows = await this.client.calorieDiaryEntry.findMany({ where: { profileId }, distinct: ["date"], orderBy: { date: "desc" }, select: { date: true }, take: limit });
    return rows.map((row) => row.date);
  }

  // Every entry of this profile on the days from `from` to `to`, both inclusive, in diary order (day, then logging order).
  async entriesBetween(profileId: number, from: string, to: string): Promise<DiaryEntryDto[]> {
    const rows = await this.client.calorieDiaryEntry.findMany({ where: { profileId, date: { gte: from, lte: to } }, orderBy: [{ date: "asc" }, { id: "asc" }] });
    return rows.map(toEntry);
  }

  async loggedDatesBetween(profileId: number, from: string, to: string): Promise<string[]> {
    const rows = await this.client.calorieDiaryEntry.findMany({ where: { profileId, date: { gte: from, lte: to } }, distinct: ["date"], orderBy: { date: "asc" }, select: { date: true } });
    return rows.map((row) => row.date);
  }

  // Entries an AI agent wrote for one day since a moment, newest first. The agent's duplicate guard compares them.
  async recentAgentEntries(profileId: number, date: string, since: Date): Promise<DiaryEntryDto[]> {
    const rows = await this.client.calorieDiaryEntry.findMany({
      where: { profileId, date, source: AI_QUICK_SOURCE, createdAt: { gte: since } },
      orderBy: { id: "desc" },
      take: 50,
    });
    return rows.map(toEntry);
  }

  async hasOperation(profileId: number, idempotencyKey: string): Promise<boolean> {
    const existing = await this.client.calorieDiaryOperation.findUnique({
      where: { profileId_idempotencyKey: { profileId, idempotencyKey } },
      select: { id: true },
    });
    return existing !== null;
  }

  async delete(profileId: number, id: number): Promise<boolean> {
    try {
      return await this.client.$transaction(async (tx) => {
        const row = await tx.calorieDiaryEntry.findUnique({ where: { profileId_id: { profileId, id } }, select: { date: true } });
        if (!row) return false;
        await tx.calorieDiaryEntry.delete({ where: { profileId_id: { profileId, id } } });
        return true;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return false;
      throw error;
    }
  }

  async getBatchOperation(profileId: number, idempotencyKey: string) {
    return this.client.calorieDiaryOperation.findUnique({
      where: { profileId_idempotencyKey: { profileId, idempotencyKey } },
      select: { requestDigest: true, response: true },
    });
  }

  async claimBatchOperation(profileId: number, idempotencyKey: string, requestDigest: string) {
    try {
      await this.client.calorieDiaryOperation.create({ data: { profileId, idempotencyKey, requestDigest, response: { inProgress: true } } });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const now = new Date();
        const taken = await this.client.calorieDiaryOperation.updateMany({
          where: { profileId, idempotencyKey, requestDigest, createdAt: { lt: new Date(now.getTime() - 60_000) }, response: { equals: { inProgress: true } } },
          data: { createdAt: now },
        });
        return taken.count === 1;
      }
      throw error;
    }
  }

  async recordBatchOperation(profileId: number, idempotencyKey: string, results: Prisma.InputJsonValue) {
    await this.client.calorieDiaryOperation.update({ where: { profileId_idempotencyKey: { profileId, idempotencyKey } }, data: { response: results } });
  }

  // Replays a repeated key with the stored response and rejects a changed payload under the same key.
  private async runIdempotent(
    profileId: number,
    idempotencyKey: string,
    requestDigest: string,
    action: (tx: Prisma.TransactionClient) => Promise<DiaryEntryDto>,
  ): Promise<DiaryEntryDto> {
    try {
      return await this.client.$transaction(async (tx) => {
        const existing = await tx.calorieDiaryOperation.findUnique({
          where: { profileId_idempotencyKey: { profileId, idempotencyKey } },
        });
        if (existing) {
          if (existing.requestDigest !== requestDigest) throw new DiaryIdempotencyConflictError();
          return existing.response as unknown as DiaryEntryDto;
        }
        const entry = await action(tx);
        await tx.calorieDiaryOperation.create({ data: { profileId, idempotencyKey, requestDigest, response: entry as unknown as Prisma.InputJsonValue } });
        return entry;
      });
    } catch (error) {
      if (error instanceof DiaryIdempotencyConflictError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.client.calorieDiaryOperation.findUnique({ where: { profileId_idempotencyKey: { profileId, idempotencyKey } } });
        if (existing) {
          if (existing.requestDigest !== requestDigest) throw new DiaryIdempotencyConflictError();
          return existing.response as unknown as DiaryEntryDto;
        }
      }
      throw error;
    }
  }
}

export const calorieDiaryRepository = new CalorieDiaryRepository();
