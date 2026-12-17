import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";
import type { FoodCatalogProduct } from "@/modules/food-catalog/food-catalog.types";
import {
  derivedOperationKey,
  isKcalConsistent,
  hasSizeWord,
  hasCombinedName,
  validateNewProductName,
  type AgentAmount,
  type AgentBatchBody,
  type AgentBatchEntry,
  type AgentMealSlot,
  type AgentNewProductEntry,
} from "./agent-batch-rules";
import type { DiaryCreateInput } from "./calorie-diary.schema";
import { calorieDiaryService } from "./calorie-diary.service";

export type AgentBatchErrorCode =
  | "product_not_found"
  | "name_not_specific"
  | "unit_needs_portion"
  | "portion_required"
  | "portion_not_found"
  | "idempotency_key_payload_mismatch"
  | "internal_error";

/** One result per entry, in the order the entries were sent. */
export type AgentBatchResult = {
  index: number;
  status: "created" | "linked" | "error";
  entryId?: number;
  productId?: string | null;
  productCreated?: boolean;
  /** "consistency": the product was not added because its kcal and macros disagree; the entry was written as a one-off intake. */
  reason?: "consistency";
  error?: { code: AgentBatchErrorCode };
};

export type AgentBatchOutcome =
  | { status: "conflict" }
  | { status: "created" | "replayed"; date: string; results: AgentBatchResult[] };

/** SHA-256 of the canonical body: the same key with another body is a conflict, not a replay. */
export function agentBatchDigest(body: AgentBatchBody): string {
  return createHash("sha256").update(JSON.stringify(body), "utf8").digest("hex");
}

/**
 * Writes a batch entry by entry. Each entry takes an operation key derived from the batch key and its position, so a
 * retry after a crash replays every entry already written and writes only the rest. Each entry is its own transaction
 * (inside calorieDiaryService); a failed entry does not stop the others.
 */
export async function runAgentBatch(input: { profileId: number; batchKey: string; body: AgentBatchBody }): Promise<AgentBatchOutcome> {
  const { profileId, batchKey, body } = input;
  const digest = agentBatchDigest(body);
  const stored = await calorieDiaryService.getBatchOperation(profileId, batchKey);
  if (stored) {
    if (stored.requestDigest !== digest) return { status: "conflict" };
    return { status: "replayed", date: body.date, results: stored.response as unknown as AgentBatchResult[] };
  }
  const results: AgentBatchResult[] = [];
  for (const [index, entry] of body.entries.entries()) {
    results.push(await writeEntry({ profileId, date: body.date, batchKey, index, entry }));
  }
  await calorieDiaryService.recordBatchOperation(profileId, batchKey, digest, results as unknown as Prisma.InputJsonValue);
  return { status: "created", date: body.date, results };
}

type EntryWrite = { profileId: number; date: string; batchKey: string; index: number; entry: AgentBatchEntry };

async function writeEntry({ profileId, date, batchKey, index, entry }: EntryWrite): Promise<AgentBatchResult> {
  const key = derivedOperationKey(batchKey, index);
  try {
    if ("productId" in entry) {
      const product = await foodCatalogService.productById(entry.productId);
      if (!product) return failed(index, "product_not_found");
      return await writeCatalogEntry({ profileId, date, key, index, product, mealSlot: entry.mealSlot, amount: entry.amount, status: "created" });
    }
    if ("product" in entry) return await writeNewProductEntry({ profileId, date, key, index, entry });
    if (hasSizeWord(entry.name) || hasCombinedName(entry.name)) return failed(index, "name_not_specific");
    const quick = await calorieDiaryService.createQuick(profileId, {
      date,
      name: entry.name,
      mealSlot: entry.mealSlot,
      caloriesKcal: entry.caloriesKcal,
      proteinG: entry.proteinG,
      fatG: entry.fatG,
      carbsG: entry.carbsG,
      fibreG: entry.fibreG,
    }, key, { aiAssisted: true });
    return { index, status: "created", entryId: quick.id };
  } catch (error) {
    return failed(index, errorCode(error));
  }
}

type CatalogWrite = {
  profileId: number;
  date: string;
  key: string;
  index: number;
  product: FoodCatalogProduct;
  mealSlot: AgentMealSlot;
  amount: AgentAmount;
  status: "created" | "linked";
  productCreated?: boolean;
};

/**
 * Writes the diary entry against a catalog product. The nutrition and the name come from the stored product, never from the
 * request, so a retry builds the same entry and the operation key replays it.
 */
async function writeCatalogEntry(write: CatalogWrite): Promise<AgentBatchResult> {
  const { product, amount } = write;
  const base = {
    date: write.date,
    name: product.name,
    brand: product.brand,
    barcode: product.barcode,
    unit: product.unit === "ml" ? ("ml" as const) : ("g" as const),
    basisAmount: 100 as const,
    catalogProductId: product.id,
    mealSlot: write.mealSlot,
    caloriesKcal: product.caloriesKcal,
    proteinG: product.proteinG,
    fatG: product.fatG,
    carbsG: product.carbsG,
    fibreG: product.fibreG ?? null,
  };
  let input: DiaryCreateInput;
  if (amount.unit === "g") {
    input = { ...base, amount: amount.value };
  } else {
    const choice = choosePortion(amount, product.portions);
    if (typeof choice === "string") return failed(write.index, choice);
    const portion = choice;
    input = { ...base, portion: { position: portion.sortOrder, count: amount.value } };
  }
  const entry = await calorieDiaryService.create(write.profileId, input, write.key);
  return {
    index: write.index,
    status: write.status,
    entryId: entry.id,
    productId: product.id,
    ...(write.productCreated === undefined ? {} : { productCreated: write.productCreated }),
  };
}

async function writeNewProductEntry({ profileId, date, key, index, entry }: {
  profileId: number;
  date: string;
  key: string;
  index: number;
  entry: AgentNewProductEntry;
}): Promise<AgentBatchResult> {
  const { product, mealSlot, amount } = entry;
  if (hasSizeWord(product.name)) return failed(index, "name_not_specific");
  // A product with this name already exists (in any profile): the entry is linked to it, nothing is added.
  const existing = await foodCatalogService.findExactProductByName(profileId, product.name);
  if (existing) {
    const linked = await foodCatalogService.productById(existing.id);
    if (!linked) return failed(index, "product_not_found");
    return writeCatalogEntry({ profileId, date, key, index, product: linked, mealSlot, amount, status: "linked" });
  }
  const name = validateNewProductName(product.name);
  if (!name.ok) return failed(index, name.reason);
  if (!isKcalConsistent({ caloriesPer100: product.caloriesPer100, proteinPer100: product.proteinPer100, fatPer100: product.fatPer100, carbsPer100: product.carbsPer100 })) {
    // The values disagree with each other, so no catalog product is added. The entry is written as a one-off intake with the
    // per-100 values scaled to the amount the user stated.
    const choice = amount.unit === "pc" ? choosePortion(amount, product.portions) : null;
    if (typeof choice === "string") return failed(index, choice);
    const grams = choice ? choice.amount * amount.value : amount.value;
    const factor = grams / 100;
    const quick = await calorieDiaryService.createQuick(profileId, {
      date,
      name: name.name,
      mealSlot,
      caloriesKcal: product.caloriesPer100 * factor,
      proteinG: product.proteinPer100 * factor,
      fatG: product.fatPer100 * factor,
      carbsG: product.carbsPer100 * factor,
      fibreG: product.fibrePer100 * factor,
    }, key, { aiAssisted: true });
    return { index, status: "created", entryId: quick.id, productId: null, productCreated: false, reason: "consistency" };
  }
  // The id is derived from the operation key, so a retry that reaches this line again inserts no second product.
  const created = await foodCatalogService.createAiProduct({
    id: `ai:${key}`,
    name: name.name,
    caloriesKcal: product.caloriesPer100,
    proteinG: product.proteinPer100,
    fatG: product.fatPer100,
    carbsG: product.carbsPer100,
    fibreG: product.fibrePer100,
    portions: product.portions ?? [],
  });
  if (!created) return failed(index, "internal_error");
  return writeCatalogEntry({ profileId, date, key, index, product: created, mealSlot, amount, status: "created", productCreated: true });
}

function choosePortion<T extends { label: string }>(amount: AgentAmount, portions: T[] | undefined): T | "unit_needs_portion" | "portion_required" | "portion_not_found" {
  const available = portions ?? [];
  if (amount.portion) return available.find((portion) => portion.label.trim().toLocaleLowerCase() === amount.portion!.trim().toLocaleLowerCase()) ?? "portion_not_found";
  if (available.length === 0) return "unit_needs_portion";
  if (available.length > 1) return "portion_required";
  return available[0];
}

function failed(index: number, code: AgentBatchErrorCode): AgentBatchResult {
  return { index, status: "error", error: { code } };
}

function errorCode(error: unknown): AgentBatchErrorCode {
  const name = error instanceof Error ? error.name : "";
  if (name === "DiaryCatalogProductUnavailableError") return "product_not_found";
  if (name === "DiaryCatalogPortionUnavailableError") return "unit_needs_portion";
  if (name === "DiaryIdempotencyConflictError") return "idempotency_key_payload_mismatch";
  return "internal_error";
}
