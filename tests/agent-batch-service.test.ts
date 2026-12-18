import { associateAgentBarcode } from "@/modules/food-catalog/agent-product.service";
import { beforeEach, expect, it, vi } from "vitest";
import { agentBatchDigest, runAgentBatch } from "@/modules/calorie-diary/agent-batch.service";
import { derivedOperationKey, type AgentBatchBody } from "@/modules/calorie-diary/agent-batch-rules";
import { calorieDiaryService } from "@/modules/calorie-diary/calorie-diary.service";
import { foodCatalogService } from "@/modules/food-catalog/food-catalog.service";
import type { FoodCatalogProduct } from "@/modules/food-catalog/food-catalog.types";
import { Prisma, type PrismaClient } from "@prisma/client";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";

vi.mock("@/modules/calorie-diary/calorie-diary.service", () => ({
  calorieDiaryService: { create: vi.fn(), createQuick: vi.fn(), getBatchOperation: vi.fn(), claimBatchOperation: vi.fn(), recordBatchOperation: vi.fn() },
}));
vi.mock("@/modules/food-catalog/agent-product.service", () => ({ associateAgentBarcode: vi.fn() }));
vi.mock("@/modules/food-catalog/food-catalog.service", () => ({
  foodCatalogService: { productByBarcode: vi.fn(), productById: vi.fn(), findExactProductByName: vi.fn(), createAiProduct: vi.fn() },
}));

const BATCH = "6f1c2a3e-9b7d-4c1a-8e2f-0123456789ab";
const DATE = "2026-12-17";
const cucumber: FoodCatalogProduct = {
  id: "p-cucumber", name: "Огірок", brand: null, barcode: null, unit: "g",
  caloriesKcal: 15, proteinG: 0.7, fatG: 0.1, carbsG: 3.6, fibreG: 0.5, portions: [],
};
const body = (entries: AgentBatchBody["entries"]): AgentBatchBody => ({ date: DATE, entries });

it("atomically takes over only an old unfinished claim with the same digest", async () => {
  const now = new Date("2026-12-17T12:00:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  try {
    const row = { profileId: 1, idempotencyKey: BATCH, requestDigest: "same", response: { inProgress: true }, createdAt: new Date(now.getTime() - 61_000) };
    const updateMany = vi.fn(async ({ where, data }) => {
      if (row.profileId !== where.profileId || row.idempotencyKey !== where.idempotencyKey || row.requestDigest !== where.requestDigest || row.createdAt >= where.createdAt.lt || JSON.stringify(row.response) !== JSON.stringify(where.response.equals)) return { count: 0 };
      row.createdAt = data.createdAt;
      return { count: 1 };
    });
    const create = vi.fn().mockRejectedValue(new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" }));
    const repository = new CalorieDiaryRepository({ calorieDiaryOperation: { create, updateMany } } as unknown as PrismaClient);
    expect(await repository.claimBatchOperation(1, BATCH, "different")).toBe(false);
    expect(row.createdAt.getTime()).toBe(now.getTime() - 61_000);
    expect(await repository.claimBatchOperation(1, BATCH, "same")).toBe(true);
    expect(await repository.claimBatchOperation(1, BATCH, "same")).toBe(false);
  } finally { vi.useRealTimers(); }
});

it("runs entries after a stale claim is taken over and reports a fresh claim in progress", async () => {
  const entries = [{ quickReason: "unidentified_dish" as const, name: "Apple", mealSlot: "snack" as const, caloriesKcal: 50, proteinG: 1, fatG: 1, carbsG: 10, fibreG: 2 }];
  vi.mocked(calorieDiaryService.claimBatchOperation).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  vi.mocked(calorieDiaryService.getBatchOperation).mockResolvedValue({ requestDigest: agentBatchDigest(body(entries)), response: { inProgress: true } } as never);
  expect(await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) })).toMatchObject({ status: "created", results: [{ entryId: 8 }] });
  expect(await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) })).toEqual({ status: "in_progress" });
  expect(calorieDiaryService.createQuick).toHaveBeenCalledTimes(1);
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(calorieDiaryService.getBatchOperation).mockResolvedValue(null);
  vi.mocked(calorieDiaryService.claimBatchOperation).mockResolvedValue(true);
  vi.mocked(calorieDiaryService.recordBatchOperation).mockResolvedValue(undefined);
  vi.mocked(calorieDiaryService.create).mockResolvedValue({ id: 7 } as never);
  vi.mocked(calorieDiaryService.createQuick).mockResolvedValue({ id: 8 } as never);
  vi.mocked(foodCatalogService.findExactProductByName).mockResolvedValue(null);
  vi.mocked(foodCatalogService.productById).mockResolvedValue(cucumber);
});

it("rejects size words in product and free-form names before writing", async () => {
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { product: { name: "Банан великий", caloriesPer100: 100, proteinPer100: 1, fatPer100: 1, carbsPer100: 20, fibrePer100: 1 }, mealSlot: "lunch", amount: { unit: "g", value: 100 } },
    { name: "Яйце мале", mealSlot: "snack", caloriesKcal: 100, proteinG: 1, fatG: 1, carbsG: 1, fibreG: 0 },
  ]) });
  expect(result).toMatchObject({ results: [
    { status: "error", error: { code: "name_not_specific" } },
    { status: "error", error: { code: "name_not_specific" } },
  ] });
  expect(foodCatalogService.findExactProductByName).not.toHaveBeenCalled();
  expect(calorieDiaryService.createQuick).not.toHaveBeenCalled();
});

it("writes a catalog entry against the stored product, with its own operation key", async () => {
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ productId: "p-cucumber", mealSlot: "lunch", amount: { unit: "g", value: 150 } }]) });
  expect(result).toMatchObject({ status: "created", date: DATE, results: [{ index: 0, status: "created", entryId: 7, productId: "p-cucumber" }] });
  expect(calorieDiaryService.create).toHaveBeenCalledWith(1, expect.objectContaining({
    catalogProductId: "p-cucumber", name: "Огірок", amount: 150, unit: "g", basisAmount: 100, mealSlot: "lunch", caloriesKcal: 15,
  }), derivedOperationKey(BATCH, 0), { aiAssisted: true });
  expect(calorieDiaryService.recordBatchOperation).toHaveBeenCalledWith(1, BATCH, expect.any(Array));
});

it("snapshots the mapped Ukrainian name for a catalog product and keeps the entry AI-marked", async () => {
  vi.mocked(foodCatalogService.productById).mockResolvedValue({ ...cucumber, id: "usda-sr-legacy:123", name: "Bananas, raw", nameUa: "Банани свіжі" });
  await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ productId: "usda-sr-legacy:123", displayName: "Банани свіжі", mealSlot: "snack", amount: { unit: "g", value: 100 } }]) });
  expect(calorieDiaryService.create).toHaveBeenCalledWith(1, expect.objectContaining({ name: "Банани свіжі" }), expect.any(String), { aiAssisted: true });
});

it("allows a translated generic snapshot name while preserving branded labels", async () => {
  const entry = { productId: "p-cucumber", displayName: "Pepino", mealSlot: "lunch" as const, amount: { unit: "g" as const, value: 100 } };
  await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([entry]) });
  expect(calorieDiaryService.create).toHaveBeenCalledWith(1, expect.objectContaining({ name: "Pepino", catalogProductId: cucumber.id }), expect.any(String), { aiAssisted: true });
  vi.mocked(calorieDiaryService.create).mockClear();
  vi.mocked(foodCatalogService.productById).mockResolvedValue({ ...cucumber, brand: "Marca" });
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([entry]) });
  expect(result).toMatchObject({ results: [{ status: "error", error: { code: "name_not_specific" } }] });
  expect(calorieDiaryService.create).not.toHaveBeenCalled();
});

it("counts pieces by the product's first portion", async () => {
  vi.mocked(foodCatalogService.productById).mockResolvedValue({ ...cucumber, portions: [{ sortOrder: 0, label: "1 шт", amount: 120 }] });
  await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ productId: "p-cucumber", mealSlot: "snack", amount: { unit: "pc", value: 2 } }]) });
  expect(calorieDiaryService.create).toHaveBeenCalledWith(1, expect.objectContaining({ portion: { position: 0, count: 2 } }), expect.any(String), { aiAssisted: true });
});

it("refuses pieces when the product has no portion", async () => {
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ productId: "p-cucumber", mealSlot: "snack", amount: { unit: "pc", value: 2 } }]) });
  expect(result).toMatchObject({ status: "created", results: [{ index: 0, status: "error", error: { code: "unit_needs_portion" } }] });
  expect(calorieDiaryService.create).not.toHaveBeenCalled();
});

it("answers product_not_found for a product that does not exist", async () => {
  vi.mocked(foodCatalogService.productById).mockResolvedValue(null);
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ productId: "missing", mealSlot: "snack", amount: { unit: "g", value: 50 } }]) });
  expect(result).toMatchObject({ results: [{ index: 0, status: "error", error: { code: "product_not_found" } }] });
});

it("links a new product to an existing exact name and adds nothing", async () => {
  vi.mocked(foodCatalogService.findExactProductByName).mockResolvedValue({ ...cucumber });
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "Огірок", caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0, fibrePer100: 0.5 },
    mealSlot: "lunch", amount: { unit: "g", value: 100 },
  }]) });
  expect(result).toMatchObject({ results: [{ index: 0, status: "linked", productId: "p-cucumber" }] });
  expect(foodCatalogService.createAiProduct).not.toHaveBeenCalled();
});

it("adds a new product when no name matches and the values agree", async () => {
  const id = `ai:${derivedOperationKey(BATCH, 0)}`;
  vi.mocked(foodCatalogService.createAiProduct).mockResolvedValue({ ...cucumber, id, aiAdded: true });
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "Огірок", caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0, fibrePer100: 0.5 },
    mealSlot: "lunch", amount: { unit: "g", value: 100 },
  }]) });
  expect(foodCatalogService.createAiProduct).toHaveBeenCalledWith(expect.objectContaining({ id, name: "Огірок", caloriesKcal: 15 }));
  expect(result).toMatchObject({ results: [{ index: 0, status: "created", productCreated: true, productId: id }] });
});

it("refuses a new product whose kcal and macros disagree", async () => {
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "Сир", caloriesPer100: 300, proteinPer100: 1, fatPer100: 1, carbsPer100: 1, fibrePer100: 0 },
    mealSlot: "dinner", amount: { unit: "g", value: 200 },
  }]) });
  expect(calorieDiaryService.createQuick).not.toHaveBeenCalled();
  expect(calorieDiaryService.create).not.toHaveBeenCalled();
  expect(foodCatalogService.createAiProduct).not.toHaveBeenCalled();
  expect(result).toMatchObject({ results: [{ index: 0, status: "error", error: { code: "consistency", statedKcal: 300, macroKcal: 17, message: "The calories and macros disagree by more than 15%: calories from the macros are about 17, stated 300. Check the values and send the entry again." } }] });
});

it("refuses a name that is too generic to add a product", async () => {
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "a".repeat(61), caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0, fibrePer100: 0.5 },
    mealSlot: "lunch", amount: { unit: "g", value: 100 },
  }]) });
  expect(result).toMatchObject({ results: [{ index: 0, status: "error", error: { code: "name_not_specific" } }] });
  expect(foodCatalogService.createAiProduct).not.toHaveBeenCalled();
});

it("writes one-off intakes as given and keeps going after a failed entry", async () => {
  vi.mocked(foodCatalogService.productById).mockResolvedValue(null);
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { productId: "missing", mealSlot: "snack", amount: { unit: "g", value: 50 } },
    { quickReason: "unidentified_dish", name: "Кефір", mealSlot: "breakfast", caloriesKcal: 120, proteinG: 6, fatG: 4, carbsG: 9, fibreG: 0 },
  ]) });
  expect(result).toMatchObject({ results: [
    { index: 0, status: "error", error: { code: "product_not_found" } },
    { index: 1, status: "created", entryId: 8 },
  ] });
  expect(calorieDiaryService.createQuick).toHaveBeenCalledWith(1, expect.objectContaining({ name: "Кефір" }), derivedOperationKey(BATCH, 1), { aiAssisted: true });
});

it("replays a batch whose body is already recorded, and writes nothing", async () => {
  const entries = [{ productId: "p-cucumber", mealSlot: "lunch" as const, amount: { unit: "g" as const, value: 150 } }];
  vi.mocked(calorieDiaryService.claimBatchOperation).mockResolvedValue(false);
  vi.mocked(calorieDiaryService.getBatchOperation).mockResolvedValue({ requestDigest: agentBatchDigest(body(entries)), response: [{ index: 0, status: "created", entryId: 7 }] } as never);
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) });
  expect(result).toMatchObject({ status: "replayed", results: [{ index: 0, status: "created", entryId: 7 }] });
  expect(calorieDiaryService.create).not.toHaveBeenCalled();
});

it("reports a conflict when the same batch key carries another body", async () => {
  vi.mocked(calorieDiaryService.claimBatchOperation).mockResolvedValue(false);
  vi.mocked(calorieDiaryService.getBatchOperation).mockResolvedValue({ requestDigest: "different", response: [] } as never);
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ productId: "p-cucumber", mealSlot: "lunch", amount: { unit: "g", value: 150 } }]) });
  expect(result).toEqual({ status: "conflict" });
  expect(calorieDiaryService.create).not.toHaveBeenCalled();
});

it("uses the same operation key for the same batch and position on every attempt", async () => {
  const entries = [{ productId: "p-cucumber", mealSlot: "lunch" as const, amount: { unit: "g" as const, value: 150 } }];
  await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) });
  await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) });
  const keys = vi.mocked(calorieDiaryService.create).mock.calls.map((call) => call[2]);
  expect(keys).toEqual([derivedOperationKey(BATCH, 0), derivedOperationKey(BATCH, 0)]);
  expect(derivedOperationKey(BATCH, 0)).toHaveLength(36);
});


it("selects a named portion and rejects ambiguous or unknown portions", async () => {
  vi.mocked(foodCatalogService.productById).mockResolvedValue({ ...cucumber, portions: [
    { sortOrder: 0, label: "small", amount: 80 }, { sortOrder: 1, label: "large", amount: 150 },
  ] });
  const entry = { productId: "p-cucumber", mealSlot: "snack" as const };
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { ...entry, amount: { unit: "pc", value: 1, portion: " LARGE " } },
    { ...entry, amount: { unit: "pc", value: 1 } },
    { ...entry, amount: { unit: "pc", value: 1, portion: "missing" } },
  ]) });
  expect(calorieDiaryService.create).toHaveBeenCalledWith(1, expect.objectContaining({ portion: { position: 1, count: 1 } }), expect.any(String), { aiAssisted: true });
  expect(result).toMatchObject({ results: [{ status: "created" }, { error: { code: "portion_required", availablePortions: ["small", "large"] } }, { error: { code: "portion_not_found", availablePortions: ["small", "large"] } }] });
});


it("refuses an inconsistent product with a valid named portion", async () => {
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "Cheese", caloriesPer100: 300, proteinPer100: 1, fatPer100: 1, carbsPer100: 1, fibrePer100: 0, portions: [{ label: "small", amount: 50 }, { label: "large", amount: 150 }] },
    mealSlot: "dinner", amount: { unit: "pc", value: 2, portion: "large" },
  }]) });
  expect(calorieDiaryService.createQuick).not.toHaveBeenCalled();
  expect(result).toMatchObject({ results: [{ status: "error", error: { code: "consistency" } }] });
});

it("rejects a combined free-form name without stopping the batch", async () => {
  const entry = { quickReason: "unidentified_dish" as const, name: "Kiwi + banana", mealSlot: "lunch" as const, caloriesKcal: 50, proteinG: 1, fatG: 1, carbsG: 10, fibreG: 1 };
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([entry, { ...entry, name: "Kiwi" }]) });
  expect(result).toMatchObject({ results: [{ index: 0, status: "error", error: { code: "name_not_specific" } }, { index: 1, status: "created" }] });
});


it("rejects combined product names and mismatched units", async () => {
  const product = { name: "Kiwi + banana", caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0, fibrePer100: 0.5 };
  vi.mocked(foodCatalogService.productById).mockImplementation(async (id) => ({ ...cucumber, unit: id === "liquid" ? "ml" : "g" }));
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { product, mealSlot: "lunch", amount: { unit: "g", value: 100 } },
    { productId: "liquid", mealSlot: "lunch", amount: { unit: "g", value: 100 } },
    { productId: "solid", mealSlot: "lunch", amount: { unit: "ml", value: 100 } },
  ]) });
  expect(result).toMatchObject({ results: [{ error: { code: "name_not_specific", reason: "combined_items", message: expect.any(String) } }, { error: { code: "unit_mismatch" } }, { error: { code: "unit_mismatch" } }] });
});

it("creates and uses an ml product", async () => {
  vi.mocked(foodCatalogService.createAiProduct).mockResolvedValue({ ...cucumber, unit: "ml" });
  await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "Milk", unit: "ml", caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.0, fibrePer100: 0.5 },
    mealSlot: "lunch", amount: { unit: "ml", value: 100 },
  }]) });
  expect(foodCatalogService.createAiProduct).toHaveBeenCalledWith(expect.objectContaining({ unit: "ml" }));
  expect(calorieDiaryService.create).toHaveBeenCalledWith(1, expect.objectContaining({ unit: "ml" }), expect.any(String), { aiAssisted: true });
});


it("checks new product portions and units before creating a product", async () => {
  const product = { name: "Apple", caloriesPer100: 52, proteinPer100: 0.3, fatPer100: 0.2, carbsPer100: 14, fibrePer100: 2, portions: [{ label: "small", amount: 80 }] };
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { product, mealSlot: "snack", amount: { unit: "pc", value: 1, portion: "large" } },
    { product, mealSlot: "snack", amount: { unit: "ml", value: 1 } },
    { product: { ...product, caloriesPer100: 300 }, mealSlot: "snack", amount: { unit: "g", value: 100 } },
  ]) });
  expect(result).toMatchObject({ results: [
    { error: { code: "portion_not_found", availablePortions: ["small"] } },
    { error: { code: "unit_mismatch" } },
    { status: "error", error: { code: "consistency" } },
  ] });
  expect(foodCatalogService.createAiProduct).not.toHaveBeenCalled();
});

it("returns the product ID if the subsequent diary write fails", async () => {
  vi.mocked(foodCatalogService.createAiProduct).mockResolvedValue({ ...cucumber, id: "ai:orphan" });
  vi.mocked(calorieDiaryService.create).mockRejectedValue(new Error("database failure"));
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{
    product: { name: "Apple", caloriesPer100: 52, proteinPer100: 0.3, fatPer100: 0.2, carbsPer100: 14, fibrePer100: 2 },
    mealSlot: "snack", amount: { unit: "g", value: 100 },
  }]) });
  expect(result).toMatchObject({ results: [{ error: { code: "internal_error", message: expect.stringContaining("ai:orphan") } }] });
});


it("claims before writing and replays or rejects subsequent requests", async () => {
  const entries = [{ quickReason: "unidentified_dish" as const, name: "Apple", mealSlot: "snack" as const, caloriesKcal: 50, proteinG: 1, fatG: 1, carbsG: 10, fibreG: 2 }];
  let saved: { requestDigest: string; response: unknown } | null = null;
  vi.mocked(calorieDiaryService.claimBatchOperation).mockImplementation(async (_profile, _key, digest) => {
    if (saved) return false;
    saved = { requestDigest: digest, response: { inProgress: true } };
    return true;
  });
  vi.mocked(calorieDiaryService.getBatchOperation).mockImplementation(async () => saved as never);
  vi.mocked(calorieDiaryService.recordBatchOperation).mockImplementation(async (_profile, _key, result) => { saved!.response = result; });
  vi.mocked(calorieDiaryService.createQuick).mockResolvedValue({ id: 7 } as never);
  const first = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) });
  const retry = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body(entries) });
  const conflict = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ ...entries[0], name: "Pear" }]) });
  expect(retry).toEqual({ ...first, status: "replayed" });
  expect(conflict).toEqual({ status: "conflict" });
  expect(calorieDiaryService.createQuick).toHaveBeenCalledTimes(1);
});

it("accepts 14% disagreement and refuses 16% without a one-off", async () => {
  vi.mocked(foodCatalogService.createAiProduct).mockResolvedValue(cucumber);
  const product = { name: "Food", caloriesPer100: 100, proteinPer100: 0, fatPer100: 0, carbsPer100: 28.5, fibrePer100: 0 };
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { product, mealSlot: "snack", amount: { unit: "g", value: 100 } },
    { product: { ...product, carbsPer100: 29 }, mealSlot: "snack", amount: { unit: "g", value: 100 } },
  ]) });
  expect(result).toMatchObject({ results: [{ status: "created" }, { status: "error", error: { code: "consistency", statedKcal: 100, macroKcal: 116 } }] });
  expect(foodCatalogService.createAiProduct).toHaveBeenCalledTimes(1);
  expect(calorieDiaryService.create).toHaveBeenCalledTimes(1);
  expect(calorieDiaryService.createQuick).not.toHaveBeenCalled();
});

it("records native servings and named servings with their correct basis", async () => {
  vi.mocked(foodCatalogService.productById).mockResolvedValueOnce({ ...cucumber, unit: "sv" })
    .mockResolvedValueOnce({ ...cucumber, portions: [{ sortOrder: 0, label: "Порція", amount: 150 }] });
  const result = await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([
    { productId: "native", mealSlot: "lunch", amount: { unit: "sv", value: 2 } },
    { productId: "named", mealSlot: "lunch", amount: { unit: "sv", value: 2, portion: "Порція" } },
  ]) });
  expect(result).toMatchObject({ results: [{ status: "created" }, { status: "created" }] });
  expect(calorieDiaryService.create).toHaveBeenNthCalledWith(1, 1, expect.objectContaining({ unit: "sv", basisAmount: 1, amount: 2 }), expect.any(String), { aiAssisted: true });
  expect(calorieDiaryService.create).toHaveBeenNthCalledWith(2, 1, expect.objectContaining({ unit: "g", basisAmount: 100, portion: { position: 0, count: 2 } }), expect.any(String), { aiAssisted: true });
});

it("reuses a matching barcode and refuses a different package with that barcode", async () => {
  const packaged = { ...cucumber, name: "Penne 5", brand: "Marca", barcode: "4006381333931" };
  vi.mocked(foodCatalogService.productByBarcode).mockResolvedValue(packaged);
  vi.mocked(foodCatalogService.productById).mockResolvedValue(packaged);
  const product = { name: "Penne 5", brand: "Marca", barcode: packaged.barcode, labelSource: "package" as const,
    caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.6, fibrePer100: 0.5 };
  const entry = { product, mealSlot: "lunch" as const, amount: { unit: "g" as const, value: 100 } };
  expect(await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([entry]) }))
    .toMatchObject({ results: [{ status: "linked", productId: cucumber.id }] });
  expect(foodCatalogService.createAiProduct).not.toHaveBeenCalled();
  vi.mocked(calorieDiaryService.create).mockClear();
  expect(await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ ...entry, product: { ...product, name: "Other" } }]) }))
    .toMatchObject({ results: [{ status: "error", error: { code: "barcode_conflict" } }] });
  expect(calorieDiaryService.create).not.toHaveBeenCalled();
});
it("attaches a clear barcode to the exact existing product without creating a duplicate", async () => {
  const packaged = { ...cucumber, name: "Penne 5", brand: "Marca" };
  vi.mocked(foodCatalogService.productByBarcode).mockResolvedValue(null);
  vi.mocked(foodCatalogService.findExactProductByName).mockResolvedValue(packaged);
  vi.mocked(foodCatalogService.productById).mockResolvedValueOnce(packaged).mockResolvedValueOnce({ ...packaged, barcode: "4006381333931" });
  vi.mocked(associateAgentBarcode).mockResolvedValue(true);
  const product = { name: "Penne 5", brand: "Marca", barcode: "4006381333931", labelSource: "package" as const,
    caloriesPer100: 15, proteinPer100: 0.7, fatPer100: 0.1, carbsPer100: 3.6, fibrePer100: 0.5 };
  expect(await runAgentBatch({ profileId: 1, batchKey: BATCH, body: body([{ product, mealSlot: "lunch", amount: { unit: "g", value: 100 } }]) }))
    .toMatchObject({ results: [{ status: "linked" }] });
  expect(associateAgentBarcode).toHaveBeenCalledWith(1, cucumber.id, "4006381333931", "Penne 5", "Marca");
  expect(foodCatalogService.createAiProduct).not.toHaveBeenCalled();
});
