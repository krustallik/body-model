import { describe, expect, it, vi } from "vitest";
import { DiaryCreateSchema, DiaryDateSchema, DiaryQuickCreateSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";

const validInput = {
  date: "2026-12-11", name: "Oats", brand: null, barcode: null, amount: 50, unit: "g" as const,
  basisAmount: 100 as const, caloriesKcal: 380, proteinG: 13, fatG: null, carbsG: 68, mealSlot: "breakfast" as const,
};

describe("calorie diary contract", () => {
  it("accepts real calendar dates and rejects impossible dates", () => {
    expect(DiaryDateSchema.safeParse("2024-02-29").success).toBe(true);
    expect(DiaryDateSchema.safeParse("2025-02-29").success).toBe(false);
    expect(DiaryDateSchema.safeParse("2026-13-01").success).toBe(false);
  });

  it("preserves null nutrient values and enforces the 100-unit basis", () => {
    expect(DiaryCreateSchema.parse(validInput).fatG).toBeNull();
    expect(DiaryCreateSchema.safeParse({ ...validInput, basisAmount: 1 }).success).toBe(false);
    expect(DiaryCreateSchema.safeParse({ ...validInput, fatG: -1 }).success).toBe(false);
  });

  it("defaults a new entry to the snack slot and rejects unknown meal slots", () => {
    expect(DiaryCreateSchema.parse({ ...validInput, mealSlot: undefined }).mealSlot).toBe("snack");
    expect(DiaryCreateSchema.safeParse({ ...validInput, mealSlot: "brunch" }).success).toBe(false);
  });

  it("accepts a one-off macro entry and rejects a catalog link or a missing macro", () => {
    const quick = { date: "2026-12-11", name: "Cafe lunch", mealSlot: "lunch" as const, caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70 };
    expect(DiaryQuickCreateSchema.parse(quick)).toMatchObject(quick);
    expect(DiaryQuickCreateSchema.safeParse({ ...quick, fatG: null }).success).toBe(false);
    expect(DiaryQuickCreateSchema.safeParse({ ...quick, catalogProductId: "usda-branded:123" }).success).toBe(false);
  });
});

describe("calorie diary repository", () => {
  it("scales snapshot nutrients by amount and marks a total unknown if any entry is unknown", async () => {
    const row = {
      id: 8, profileId: 17, date: validInput.date, name: validInput.name, brand: null, barcode: null,
      amount: 50, unit: "g", basisAmount: 100, caloriesKcalPer100: 380, proteinGPer100: 13,
      fatGPer100: null, carbsGPer100: 68, mealSlot: "breakfast", source: "manual",
    };
    const client = { calorieDiaryEntry: { findMany: vi.fn().mockResolvedValue([row, { ...row, id: 9, amount: 10, fatGPer100: 2 }]) } };
    const result = await new CalorieDiaryRepository(client as never).list(17, validInput.date);
    expect(client.calorieDiaryEntry.findMany).toHaveBeenCalledWith({ where: { profileId: 17, date: validInput.date }, orderBy: { id: "asc" } });
    expect(result.entries[0]).toMatchObject({ id: 8, caloriesKcal: 190, proteinG: 6.5, fatG: null, carbsG: 34, mealSlot: "breakfast", quick: false });
    expect(result.totals).toEqual({ caloriesKcal: 228, proteinG: 7.8, fatG: null, carbsG: 40.8 });
  });

  it("replays a repeated create key without duplicating an entry and rejects changed payloads", async () => {
    const operations = new Map<string, { requestDigest: string; response: unknown }>();
    let nextId = 1;
    const tx = {
      calorieDiaryOperation: {
        findUnique: vi.fn(async ({ where }: { where: { profileId_idempotencyKey: { profileId: number; idempotencyKey: string } } }) =>
          operations.get(`${where.profileId_idempotencyKey.profileId}:${where.profileId_idempotencyKey.idempotencyKey}`) ?? null),
        create: vi.fn(async ({ data }: { data: { profileId: number; idempotencyKey: string; requestDigest: string; response: unknown } }) => {
          operations.set(`${data.profileId}:${data.idempotencyKey}`, { requestDigest: data.requestDigest, response: data.response });
        }),
      },
      calorieDiaryEntry: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: nextId++, createdAt: new Date(), updatedAt: new Date() })),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ id: "user:17:custom", sourceId: "user" }]),
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const repository = new CalorieDiaryRepository(client as never);
    const first = await repository.create(17, validInput, "00000000-0000-4000-8000-000000000001");
    const replay = await repository.create(17, validInput, "00000000-0000-4000-8000-000000000001");
    expect(replay).toEqual(first);
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledTimes(1);
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ source: "user", mealSlot: "breakfast" }) }));
    await expect(repository.create(17, { ...validInput, amount: 60 }, "00000000-0000-4000-8000-000000000001"))
      .rejects.toMatchObject({ name: "DiaryIdempotencyConflictError" });
  });

  it("snapshots the catalog source when an existing product is logged", async () => {
    const tx = {
      calorieDiaryOperation: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(undefined),
      },
      calorieDiaryEntry: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: 12, createdAt: new Date(), updatedAt: new Date() })),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ sourceId: "usda-branded" }]),
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const repository = new CalorieDiaryRepository(client as never);
    await repository.create(17, { ...validInput, catalogProductId: "usda-branded:123" }, "00000000-0000-4000-8000-000000000002");
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ source: "usda-branded" }) }));
  });

  it("stores a one-off intake as a 100-unit snapshot with no catalog product", async () => {
    const tx = {
      calorieDiaryOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(undefined) },
      calorieDiaryEntry: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: 20, createdAt: new Date(), updatedAt: new Date() })),
      },
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const entry = await new CalorieDiaryRepository(client as never).createQuick(17, {
      date: validInput.date, name: "Cafe lunch", mealSlot: "lunch", caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70,
    }, "00000000-0000-4000-8000-000000000003");
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      source: "quick", amount: 100, basisAmount: 100, mealSlot: "lunch", caloriesKcalPer100: 640, brand: null, barcode: null,
    }) });
    expect(entry).toMatchObject({ quick: true, mealSlot: "lunch", amount: 100, caloriesKcal: 640, proteinG: 30, fatG: 22, carbsG: 70 });
  });

  it("refuses to resize a quick entry", async () => {
    const tx = { calorieDiaryEntry: { findUnique: vi.fn().mockResolvedValue({ source: "quick" }), update: vi.fn() } };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    await expect(new CalorieDiaryRepository(client as never).update(17, 20, { amount: 50 }))
      .rejects.toMatchObject({ name: "DiaryQuickEntryAmountError" });
    expect(tx.calorieDiaryEntry.update).not.toHaveBeenCalled();
  });
});

describe("calorie diary portions", () => {
  const portionRow = {
    id: 14, profileId: 17, date: validInput.date, name: "Kiwifruit, green, raw", brand: null, barcode: null,
    amount: 138, unit: "g", basisAmount: 100, caloriesKcalPer100: 58, proteinGPer100: 1.06,
    fatGPer100: 0.44, carbsGPer100: 14, mealSlot: "breakfast", source: "usda-sr-legacy",
    portionLabel: '1 fruit (2" dia)', portionAmount: 69, portionCount: 2,
  };
  const portionInput = { ...validInput, amount: undefined, catalogProductId: "usda-sr-legacy:168153", portion: { position: 0, count: 2 } };

  it("takes a portion amount from the catalog and needs a catalog product for it", () => {
    expect(DiaryCreateSchema.parse(portionInput).portion).toEqual({ position: 0, count: 2 });
    expect(DiaryCreateSchema.safeParse({ ...portionInput, amount: 50 }).success).toBe(false);
    expect(DiaryCreateSchema.safeParse({ ...portionInput, catalogProductId: null }).success).toBe(false);
    expect(DiaryCreateSchema.safeParse({ ...validInput, amount: undefined }).success).toBe(false);
  });

  it("logs a catalog portion at its amount times the count and keeps the portion label", async () => {
    const tx = {
      calorieDiaryOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(undefined) },
      calorieDiaryEntry: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...portionRow, ...data, id: 14 })) },
      $queryRaw: vi.fn().mockResolvedValue([{ sourceId: "usda-sr-legacy", unit: "g", portionLabel: '1 fruit (2" dia)', portionAmount: 69 }]),
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const entry = await new CalorieDiaryRepository(client as never).create(17, portionInput, "00000000-0000-4000-8000-000000000004");
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ amount: 138, unit: "g", portionLabel: '1 fruit (2" dia)', portionAmount: 69, portionCount: 2, source: "usda-sr-legacy" }),
    }));
    expect(entry).toMatchObject({ amount: 138, portionLabel: '1 fruit (2" dia)', portionCount: 2, quick: false });
  });

  it("refuses a portion that the catalog product does not have", async () => {
    const tx = {
      calorieDiaryOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(undefined) },
      calorieDiaryEntry: { create: vi.fn() },
      $queryRaw: vi.fn().mockResolvedValue([{ sourceId: "usda-sr-legacy", unit: "g", portionLabel: null, portionAmount: null }]),
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    await expect(new CalorieDiaryRepository(client as never).create(17, portionInput, "00000000-0000-4000-8000-000000000005"))
      .rejects.toMatchObject({ name: "DiaryCatalogPortionUnavailableError" });
    expect(tx.calorieDiaryEntry.create).not.toHaveBeenCalled();
  });

  it("resizes a portion entry by its count and refuses a direct amount change", async () => {
    const tx = {
      calorieDiaryEntry: {
        findUnique: vi.fn().mockResolvedValue({ source: "usda-sr-legacy", portionAmount: 69 }),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...portionRow, ...data })),
      },
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const repository = new CalorieDiaryRepository(client as never);
    const entry = await repository.update(17, 14, { portionCount: 3 });
    expect(tx.calorieDiaryEntry.update).toHaveBeenCalledWith(expect.objectContaining({ data: { portionCount: 3, amount: 207 } }));
    expect(entry).toMatchObject({ amount: 207, portionCount: 3 });
    await expect(repository.update(17, 14, { amount: 100 })).rejects.toMatchObject({ name: "DiaryPortionAmountError" });
  });
});
