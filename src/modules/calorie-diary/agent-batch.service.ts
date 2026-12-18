import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { associateAgentBarcode } from "@/modules/food-catalog/agent-product.service";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";

import type { FoodCatalogProduct } from "@/modules/food-catalog/food-catalog.types";
import {
  derivedOperationKey,
  isKcalConsistent,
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
  | "product_needs_correction"
  | "quick_reason_required"
  | "consistency"
  | "barcode_conflict"
  | "product_not_found"
  | "name_not_specific"
  | "unit_mismatch"
  | "unit_needs_portion"
  | "portion_required"
  | "portion_not_found"
  | "idempotency_key_payload_mismatch"
  | "internal_error";

/** One result per entry, in the order the entries were sent. */
export type AgentBatchResult = {
  index: number;
  date?: string;
  status: "created" | "linked" | "error";
  entryId?: number;
  productId?: string | null;
  productCreated?: boolean;
  message?: string;
  error?: { code: AgentBatchErrorCode; message: string; reason?: string; availablePortions?: string[]; statedKcal?: number; macroKcal?: number };
};

export type AgentBatchOutcome =
  | { status: "conflict" }
  | { status: "in_progress" }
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
  const date = body.date ?? body.entries[0].date!;
  const digest = agentBatchDigest(body);
  const claimed = await calorieDiaryService.claimBatchOperation(profileId, batchKey, digest);
  if (!claimed) {
    const stored = await calorieDiaryService.getBatchOperation(profileId, batchKey);
    if (!stored) throw new Error("Batch claim disappeared");
    if (stored.requestDigest !== digest) return { status: "conflict" };
    if (!Array.isArray(stored.response)) return { status: "in_progress" };
    return { status: "replayed", date, results: stored.response as unknown as AgentBatchResult[] };
  }
  const results: AgentBatchResult[] = [];
  for (const [index, entry] of body.entries.entries()) {
    const result = await writeEntry({ profileId, date: entry.date ?? date, batchKey, index, entry });
    results.push(entry.date ? { ...result, date: entry.date } : result);
  }
  await calorieDiaryService.recordBatchOperation(profileId, batchKey, results as unknown as Prisma.InputJsonValue);
  return { status: "created", date, results };
}

type EntryWrite = { profileId: number; date: string; batchKey: string; index: number; entry: AgentBatchEntry };

async function writeEntry({ profileId, date, batchKey, index, entry }: EntryWrite): Promise<AgentBatchResult> {
  const key = derivedOperationKey(batchKey, index);
  try {
    if ("productId" in entry) {
      const product = await foodCatalogService.productById(entry.productId);
      if (!product) return failed(index, "product_not_found");
      return await writeCatalogEntry({ profileId, date, key, index, product, displayName: entry.displayName, mealSlot: entry.mealSlot, amount: entry.amount, status: "created" });
    }
    if ("product" in entry) return await writeNewProductEntry({ profileId, date, key, index, entry });
    const name = validateNewProductName(entry.name);
    if (!name.ok) return failed(index, "name_not_specific", { reason: name.reason });
    if (entry.quickReason !== "unidentified_dish") return failed(index, "quick_reason_required");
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
  displayName?: string;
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
  if (!validateNewProductName(write.displayName ?? product.name, true).ok) return failed(write.index, "name_not_specific");
  if ([product.caloriesKcal, product.proteinG, product.fatG, product.carbsG, product.fibreG].some(value => value == null)) {
    return { index: write.index, status: "error", productId: product.id, error: { code: "product_needs_correction", message: "Read and complete the product nutrition before recording." } };
  }
  if (write.displayName && write.displayName !== product.name) {
    // Generic foods can be translated for the diary snapshot. A branded
    // package keeps its printed name.
    if (product.brand || (write.displayName !== product.nameUa && !validateNewProductName(write.displayName).ok)) {
      return failed(write.index, "name_not_specific");
    }
  }
  const base = {
    date: write.date,
    name: write.displayName ?? product.name,
    brand: product.brand,
    barcode: product.barcode,
    unit: product.unit,
    basisAmount: product.unit === "pc" || product.unit === "sv" ? (1 as const) : (100 as const),
    catalogProductId: product.id,
    mealSlot: write.mealSlot,
    caloriesKcal: product.caloriesKcal,
    proteinG: product.proteinG,
    fatG: product.fatG,
    carbsG: product.carbsG,
    fibreG: product.fibreG ?? null,
  };
  let input: DiaryCreateInput;
  if ((amount.unit === "g" || amount.unit === "ml") && amount.unit !== base.unit) return failed(write.index, "unit_mismatch", { unit: base.unit });
  if (amount.unit === base.unit && !amount.portion) {
    input = { ...base, amount: amount.value };
  } else {
    const choice = choosePortion(amount, product.portions);
    if (typeof choice === "string") return failed(write.index, choice, { availablePortions: (product.portions ?? []).map(p => p.label), portion: amount.portion });
    const portion = choice;
    input = { ...base, portion: { position: portion.sortOrder, count: amount.value } };
  }
  const entry = await calorieDiaryService.create(write.profileId, input, write.key, { aiAssisted: true });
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
  const name = validateNewProductName(product.name, product.labelSource === "package");
  if (!name.ok) return failed(index, "name_not_specific", { reason: name.reason });
  // A product with this name already exists (in any profile): the entry is linked to it, nothing is added.
  const byBarcode = product.barcode ? await foodCatalogService.productByBarcode(product.barcode) : null;
  if (byBarcode && (byBarcode.name !== name.name || byBarcode.brand !== (product.brand ?? null))) return failed(index, "barcode_conflict");
  const existing = byBarcode ?? await foodCatalogService.findExactProductByName(profileId, product.name, product.brand);
  if (existing && (existing.brand ?? null) === (product.brand ?? null)) {
    const linked = await foodCatalogService.productById(existing.id);
    if (!linked) return failed(index, "product_not_found");
    const matches = linked.caloriesKcal != null && Math.abs(linked.caloriesKcal - product.caloriesPer100) <= Math.max(product.caloriesPer100, 1) * 0.1
      && linked.proteinG != null && Math.abs(linked.proteinG - product.proteinPer100) <= 1
      && linked.fatG != null && Math.abs(linked.fatG - product.fatPer100) <= 1
      && linked.carbsG != null && Math.abs(linked.carbsG - product.carbsPer100) <= 1
      && linked.fibreG != null && Math.abs(linked.fibreG - product.fibrePer100) <= 1;
    if (!matches) return { index, status: "error", productId: linked.id, error: { code: "product_needs_correction", message: "A matching name has different or unknown nutrition. Read and correct the product before recording." } };
    if (product.barcode && !byBarcode) {
      if (linked.name !== name.name || (linked.brand ?? null) !== (product.brand ?? null)
        || linked.barcode || !await associateAgentBarcode(profileId, linked.id, product.barcode, name.name, product.brand ?? null)) {
        return failed(index, "barcode_conflict");
      }
      const refreshed = await foodCatalogService.productById(linked.id);
      if (!refreshed) return failed(index, "product_not_found");
      return writeCatalogEntry({ profileId, date, key, index, product: refreshed, mealSlot, amount, status: "linked" });
    }
    return writeCatalogEntry({ profileId, date, key, index, product: linked, displayName: product.name === linked.nameUa ? linked.nameUa : undefined, mealSlot, amount, status: "linked" });
  }
  if ((amount.unit === "g" || amount.unit === "ml") && amount.unit !== (product.unit ?? "g")) return failed(index, "unit_mismatch", { unit: product.unit ?? "g" });
  const choice = amount.unit === "pc" || amount.unit === "sv" ? choosePortion(amount, product.portions) : null;
  if (typeof choice === "string") return failed(index, choice, { availablePortions: (product.portions ?? []).map(p => p.label), portion: amount.portion });
  if (!isKcalConsistent({ caloriesPer100: product.caloriesPer100, proteinPer100: product.proteinPer100, fatPer100: product.fatPer100, carbsPer100: product.carbsPer100 })) {
    const statedKcal = product.caloriesPer100;
    const macroKcal = Math.round(4 * product.proteinPer100 + 4 * product.carbsPer100 + 9 * product.fatPer100);
    return { index, status: "error", error: { code: "consistency", statedKcal, macroKcal, message: `The calories and macros disagree by more than 15%: calories from the macros are about ${macroKcal}, stated ${statedKcal}. Check the values and send the entry again.` } };
  }
  // The id is derived from the operation key, so a retry that reaches this line again inserts no second product.
  const created = await foodCatalogService.createAiProduct({
    id: `ai:${key}`,
    unit: product.unit ?? "g",
    name: name.name,
    brand: product.brand ?? null,
    barcode: product.barcode ?? null,
    caloriesKcal: product.caloriesPer100,
    proteinG: product.proteinPer100,
    fatG: product.fatPer100,
    carbsG: product.carbsPer100,
    fibreG: product.fibrePer100,
    portions: product.portions ?? [],
  });
  if (!created) return failed(index, product.barcode ? "barcode_conflict" : "internal_error");
  try {
    return await writeCatalogEntry({ profileId, date, key, index, product: created, mealSlot, amount, status: "created", productCreated: true });
  } catch {
    return { index, status: "error", error: { code: "internal_error", message: `The entry could not be saved; try again later. Product ID: ${created.id}` } };
  }
}

function choosePortion<T extends { label: string }>(amount: AgentAmount, portions: T[] | undefined): T | "unit_needs_portion" | "portion_required" | "portion_not_found" {
  const available = portions ?? [];
  if (amount.portion) return available.find((portion) => portion.label.trim().toLocaleLowerCase() === amount.portion!.trim().toLocaleLowerCase()) ?? "portion_not_found";
  if (available.length === 0) return "unit_needs_portion";
  if (available.length > 1) return "portion_required";
  return available[0];
}

function failed(index: number, code: AgentBatchErrorCode, extra: { reason?: string; availablePortions?: string[]; portion?: string; unit?: string } = {}): AgentBatchResult {
  const messages: Record<AgentBatchErrorCode, string> = {
    product_needs_correction: "Read and correct the matching product first.",
    quick_reason_required: "Use a product unless the dish cannot reasonably be identified.",
    consistency: "The calories and macros disagree by more than 15%.",
    name_not_specific: "The name is not specific to one food; use a single food name without a size.",
    unit_needs_portion: "This product has no matching portion; use its own unit or a named portion.",
    portion_required: "This product has several portions; choose one from availablePortions.",
    portion_not_found: `Portion '${extra.portion ?? ""}' is not a portion of this product; choose one from availablePortions or send g or ml.`,
    unit_mismatch: `The amount unit does not match the product; use ${extra.unit}.`,
    barcode_conflict: "The barcode belongs to another or changed product. Read the existing product and verify the package before retrying.",
    product_not_found: "The product was not found; search for an available product.",
    idempotency_key_payload_mismatch: "The key was used with different data; use a new key.",
    internal_error: "The entry could not be saved; try again later.",
  };
  return { index, status: "error", error: { code, message: messages[code], ...(extra.reason ? { reason: extra.reason } : {}), ...((code === "portion_required" || code === "portion_not_found") ? { availablePortions: extra.availablePortions ?? [] } : {}) } };
}

function errorCode(error: unknown): AgentBatchErrorCode {
  const name = error instanceof Error ? error.name : "";
  if (name === "DiaryCatalogProductUnavailableError") return "product_not_found";
  if (name === "DiaryCatalogPortionUnavailableError") return "unit_needs_portion";
  if (name === "DiaryIdempotencyConflictError") return "idempotency_key_payload_mismatch";
  return "internal_error";
}
