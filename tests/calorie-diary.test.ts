import { describe, expect, it, vi } from "vitest";
import { DiaryActivityQuerySchema, DiaryCreateSchema, DiaryDateSchema, DiaryPatchSchema, DiaryQuickCreateSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";
import { currentStreak, streakStatus } from "@/modules/calorie-diary/calorie-diary.streak";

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
    // Rows from before fibre have none: unknown, and counted as written without fibre accounting.
    expect(result.totals).toEqual({ caloriesKcal: 228, proteinG: 7.8, fatG: null, carbsG: 40.8, fibreG: null });
    expect(result.entries[0]).toMatchObject({ fibreG: null, fibreUntracked: true });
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
      profile: { findUnique: vi.fn().mockResolvedValue({ fibreTracking: false }) },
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

  it("marks an agent catalog entry as AI-assisted while preserving the distinct catalog source", async () => {
    const tx = {
      calorieDiaryOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(undefined) },
      calorieDiaryEntry: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, id: 13, createdAt: new Date(), updatedAt: new Date() })),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ sourceId: "usda-branded", unit: "g", fibreG: null, fibreUntracked: true, portionLabel: null, portionAmount: null }]),
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const entry = await new CalorieDiaryRepository(client as never).create(17, { ...validInput, catalogProductId: "usda-branded:123" }, "00000000-0000-4000-8000-000000000006", { aiAssisted: true });
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ source: "ai-catalog" }) }));
    expect(entry).toMatchObject({ aiAssisted: true, quick: false });
  });

  it("stores a one-off intake as a 100-unit snapshot with no catalog product", async () => {
    const tx = {
      calorieDiaryOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue(undefined) },
      profile: { findUnique: vi.fn().mockResolvedValue({ fibreTracking: false }) },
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

describe("calorie diary recent foods", () => {
  it("lists each logged food once, newest first, and reuses a catalog product only when its values match exactly", async () => {
    const apple = { name: "Apple", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 52, proteinGPer100: 0.3, fatGPer100: 0.2, carbsGPer100: 14 };
    const oats = { name: "Oats", brand: "Brand", barcode: null, unit: "g", caloriesKcalPer100: 380, proteinGPer100: 13, fatGPer100: 7, carbsGPer100: 68 };
    const client = {
      calorieDiaryEntry: { findMany: vi.fn()
        .mockResolvedValueOnce([
          { ...apple, id: 30 }, { ...oats, id: 29 }, { ...apple, id: 28 }, { ...oats, id: 27, caloriesKcalPer100: 999 },
        ])
        .mockResolvedValueOnce([]) },
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: "usda-sr-legacy:9003", sourceId: "usda-sr-legacy", name: "Apple", brand: null, barcode: null, unit: "g", caloriesKcal: 52, proteinG: 0.3, fatG: 0.2, carbsG: 14 }])
        .mockResolvedValueOnce([{ productId: "usda-sr-legacy:9003", sortOrder: 0, label: "1 medium", amount: 182 }]),
    };
    const recent = await new CalorieDiaryRepository(client as never).recent(17);
    expect(client.calorieDiaryEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { profileId: 17 }, orderBy: { id: "desc" } }));
    expect(recent).toEqual([
      { id: "usda-sr-legacy:9003", name: "Apple", brand: null, barcode: null, unit: "g", caloriesKcal: 52, proteinG: 0.3, fatG: 0.2, carbsG: 14, verified: true, portions: [{ sortOrder: 0, label: "1 medium", amount: 182 }] },
      { name: "Oats", brand: "Brand", barcode: null, unit: "g", caloriesKcal: 380, proteinG: 13, fatG: 7, carbsG: 68 },
      { name: "Oats", brand: "Brand", barcode: null, unit: "g", caloriesKcal: 999, proteinG: 13, fatG: 7, carbsG: 68 },
    ]);
  });

  it("shows a quick AI food in recents with its mark", async () => {
    const row = { source: "ai-quick", name: "Kiwi", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 50, proteinGPer100: 1, fatGPer100: 0, carbsGPer100: 10 };
    const client = { calorieDiaryEntry: { findMany: vi.fn().mockResolvedValueOnce([row, row]).mockResolvedValueOnce([]) }, $queryRaw: vi.fn().mockResolvedValueOnce([]) };
    const recent = await new CalorieDiaryRepository(client as never).recent(17);
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ name: "Kiwi", aiAdded: true, verified: false });
  });

  it("lists a catalog product once when two snapshots of it differ only in fibre", async () => {
    const egg = { name: "Egg, whole, raw, fresh", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 143, proteinGPer100: 12.6, fatGPer100: 9.5, carbsGPer100: 0.7 };
    const client = {
      calorieDiaryEntry: { findMany: vi.fn()
        .mockResolvedValueOnce([{ ...egg, id: 70, fibreGPer100: 0, fibreUntracked: false }, { ...egg, id: 69, fibreGPer100: null, fibreUntracked: true }])
        .mockResolvedValueOnce([]) },
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([{ id: "user:1:egg", sourceId: "user", qualityFlags: null, name: "Egg, whole, raw, fresh", brand: null, barcode: null, unit: "g", caloriesKcal: 143, proteinG: 12.6, fatG: 9.5, carbsG: 0.7 }])
        .mockResolvedValueOnce([]),
    };
    const recent = await new CalorieDiaryRepository(client as never).recent(17);
    expect(recent.map((product) => product.id)).toEqual(["user:1:egg"]);
    expect(recent[0]).toMatchObject({ name: "Egg, whole, raw, fresh", verified: false });
  });

  it("marks an agent-added food as AI and not verified, and a user-corrected food as not verified", async () => {
    const ai = { name: "Kefir QA", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 60, proteinGPer100: 3, fatGPer100: 3, carbsGPer100: 4 };
    const corrected = { name: "Milk", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 64, proteinGPer100: 3.4, fatGPer100: 3.6, carbsGPer100: 4.8 };
    const client = {
      calorieDiaryEntry: { findMany: vi.fn()
        .mockResolvedValueOnce([{ ...ai, id: 61 }, { ...corrected, id: 60 }])
        .mockResolvedValueOnce([]) },
      $queryRaw: vi.fn()
        .mockResolvedValueOnce([
          { id: "ai:abc", sourceId: "ai-agent", qualityFlags: ["ai-added"], name: "Kefir QA", brand: null, barcode: null, unit: "g", caloriesKcal: 60, proteinG: 3, fatG: 3, carbsG: 4 },
          { id: "usda:1", sourceId: "usda-sr-legacy", qualityFlags: ["user-corrected"], name: "Milk", brand: null, barcode: null, unit: "g", caloriesKcal: 64, proteinG: 3.4, fatG: 3.6, carbsG: 4.8 },
        ])
        .mockResolvedValueOnce([]),
    };
    const recent = await new CalorieDiaryRepository(client as never).recent(17);
    expect(recent).toEqual([
      expect.objectContaining({ id: "ai:abc", name: "Kefir QA", verified: false, aiAdded: true }),
      expect.objectContaining({ id: "usda:1", name: "Milk", verified: false }),
    ]);
    expect(recent[1]).not.toHaveProperty("aiAdded");
  });

  it("prefills each recent food from its newest entry by diary day, then logging time, and matches by barcode or name and brand", async () => {
    const oats = { name: "Oats", brand: "Brand", barcode: null, unit: "g", caloriesKcalPer100: 380, proteinGPer100: 13, fatGPer100: 7, carbsGPer100: 68 };
    const yogurt = { name: "Yogurt", brand: null, barcode: "4820000000017", unit: "g", caloriesKcalPer100: 60, proteinGPer100: 4, fatGPer100: 2, carbsGPer100: 6 };
    const recentRows = [{ ...yogurt, id: 40 }, { ...oats, id: 39 }];
    // Rows in the order the database returns them: diary day, then logging moment, both newest first.
    const lastRows = [
      { name: "Oats", brand: "Brand", barcode: null, unit: "g", amount: 45, portionLabel: null, portionCount: null, date: "2026-12-13", createdAt: new Date("2026-12-13T19:30:00Z"), id: 52 },
      { name: "Oats", brand: "Brand", barcode: null, unit: "g", amount: 90, portionLabel: null, portionCount: null, date: "2026-12-13", createdAt: new Date("2026-12-13T06:00:00Z"), id: 51 },
      { name: "Oats", brand: "Brand", barcode: null, unit: "g", amount: 60, portionLabel: null, portionCount: null, date: "2026-12-12", createdAt: new Date("2026-12-12T08:00:00Z"), id: 50 },
      { name: "Yogurt", brand: null, barcode: "4820000000017", unit: "g", amount: 150, portionLabel: "1 cup", portionCount: 1.5, date: "2026-12-11", createdAt: new Date("2026-12-11T09:00:00Z"), id: 53 },
      // Same name, another brand and no barcode: a different food, so it does not prefill the barcode product.
      { name: "Yogurt", brand: "Other", barcode: null, unit: "g", amount: 999, portionLabel: null, portionCount: null, date: "2026-12-10", createdAt: new Date("2026-12-10T09:00:00Z"), id: 49 },
    ];
    const client = {
      calorieDiaryEntry: { findMany: vi.fn()
        .mockResolvedValueOnce(recentRows)
        .mockResolvedValueOnce(lastRows) },
      $queryRaw: vi.fn().mockResolvedValueOnce([]),
    };
    const recent = await new CalorieDiaryRepository(client as never).recent(17);
    expect(client.calorieDiaryEntry.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { profileId: 17, name: { in: ["Yogurt", "Oats"] } },
      distinct: ["name", "brand", "barcode"],
      orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    }));
    expect(recent[0]).toMatchObject({ name: "Yogurt", lastEntry: { amount: 150, unit: "g", portionLabel: "1 cup", portionCount: 1.5 } });
    expect(recent[1]).toMatchObject({ name: "Oats", lastEntry: { amount: 45, unit: "g", portionLabel: null, portionCount: null } });
  });

  it("keeps the newest entry of each food whatever order the rows arrive in", async () => {
    const oats = { name: "Oats", brand: "Brand", barcode: null, unit: "g", caloriesKcalPer100: 380, proteinGPer100: 13, fatGPer100: 7, carbsGPer100: 68 };
    const older = { name: "Oats", brand: "Brand", barcode: null, unit: "g", amount: 90, portionLabel: null, portionCount: null, date: "2026-12-13", createdAt: new Date("2026-12-13T06:00:00Z"), id: 51 };
    const newest = { name: "Oats", brand: "Brand", barcode: null, unit: "g", amount: 45, portionLabel: null, portionCount: null, date: "2026-12-13", createdAt: new Date("2026-12-13T19:30:00Z"), id: 52 };
    const client = {
      calorieDiaryEntry: { findMany: vi.fn().mockResolvedValueOnce([{ ...oats, id: 39 }]).mockResolvedValueOnce([older, newest]) },
      $queryRaw: vi.fn().mockResolvedValueOnce([]),
    };
    const recent = await new CalorieDiaryRepository(client as never).recent(17);
    expect(recent[0]).toMatchObject({ name: "Oats", lastEntry: { amount: 45 } });
  });

  it("leaves a recent food without a previous entry unprefilled", async () => {
    const apple = { name: "Apple", brand: null, barcode: null, unit: "g", caloriesKcalPer100: 52, proteinGPer100: 0.3, fatGPer100: 0.2, carbsGPer100: 14 };
    const client = {
      calorieDiaryEntry: { findMany: vi.fn().mockResolvedValueOnce([{ ...apple, id: 3 }]).mockResolvedValueOnce([]) },
      $queryRaw: vi.fn().mockResolvedValue([]),
    };
    const [product] = await new CalorieDiaryRepository(client as never).recent(17);
    expect(product).not.toHaveProperty("lastEntry");
  });
});

describe("calorie diary catalog source and activity", () => {
  const oatsRow = {
    id: 8, date: validInput.date, name: "Oats", brand: null, barcode: null, amount: 50, unit: "g", basisAmount: 100,
    caloriesKcalPer100: 380, proteinGPer100: 13, fatGPer100: 7, carbsGPer100: 68, mealSlot: "breakfast", source: "manual",
    portionLabel: null, portionCount: null, portionAmount: null,
  };

  it("keeps a streak alive through one missed day and burns it after two", () => {
    const logged = ["2026-12-07", "2026-12-09", "2026-12-10", "2026-12-11"];
    expect(streakStatus(logged, "2026-12-11")).toEqual({ streak: 4, state: "lit", daysSinceLastEntry: 0 });
    expect(streakStatus(logged, "2026-12-12")).toEqual({ streak: 4, state: "crying", daysSinceLastEntry: 1 });
    expect(streakStatus(logged, "2026-12-13")).toEqual({ streak: 4, state: "crying", daysSinceLastEntry: 2 });
    expect(streakStatus(logged, "2026-12-14")).toEqual({ streak: 0, state: "burnt", daysSinceLastEntry: 3 });
    expect(streakStatus([], "2026-12-11")).toEqual({ streak: 0, state: "none", daysSinceLastEntry: null });
    expect(currentStreak(logged, "2026-12-11")).toBe(4);
  });

  it("breaks the run when two days in a row are missing and ignores future days", () => {
    expect(streakStatus(["2026-12-05", "2026-12-08", "2026-12-09"], "2026-12-09").streak).toBe(2);
    expect(streakStatus(["2026-12-10", "2026-12-20"], "2026-12-10")).toEqual({ streak: 1, state: "lit", daysSinceLastEntry: 0 });
  });

  it("validates the activity range and the catalog source switch on a patch", () => {
    expect(DiaryActivityQuerySchema.safeParse({ today: "2026-12-11", from: "2026-12-01", to: "2026-12-31" }).success).toBe(true);
    expect(DiaryActivityQuerySchema.safeParse({ today: "2026-12-11", from: "2026-12-31", to: "2026-12-01" }).success).toBe(false);
    expect(DiaryPatchSchema.safeParse({}).success).toBe(false);
    expect(DiaryPatchSchema.safeParse({ catalogProductId: "openfoodfacts:1" }).success).toBe(true);
  });

  it("switches a grams entry to another catalog source of the same unit and keeps its amount", async () => {
    const tx = {
      calorieDiaryEntry: {
        findUnique: vi.fn().mockResolvedValue({ source: "manual", unit: "g", portionAmount: null }),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...oatsRow, ...data })),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ sourceId: "openfoodfacts", name: "Oats", brand: "Silpo", barcode: null, unit: "g", caloriesKcal: 360, proteinG: 12, fatG: 6, carbsG: 60 }]),
    };
    const client = { $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) };
    const entry = await new CalorieDiaryRepository(client as never).update(17, 8, { catalogProductId: "openfoodfacts:1" });
    expect(tx.calorieDiaryEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ brand: "Silpo", source: "openfoodfacts", caloriesKcalPer100: 360 }),
    }));
    expect(entry).toMatchObject({ amount: 50, brand: "Silpo", per100: { caloriesKcal: 360, proteinG: 12, fatG: 6, carbsG: 60 } });
  });

  it("refuses a source switch on a quick entry, a portion, or a product measured in another unit", async () => {
    const make = (current: Record<string, unknown>, product: Record<string, unknown> | null) => {
      const tx = {
        calorieDiaryEntry: { findUnique: vi.fn().mockResolvedValue(current), update: vi.fn() },
        $queryRaw: vi.fn().mockResolvedValue(product ? [product] : []),
      };
      return new CalorieDiaryRepository({ $transaction: (action: (transaction: typeof tx) => unknown) => action(tx) } as never);
    };
    const millilitres = { sourceId: "x", name: "Milk", brand: null, barcode: null, unit: "ml", caloriesKcal: 40, proteinG: 3, fatG: 1, carbsG: 5 };
    await expect(make({ source: "quick", unit: "g", portionAmount: null }, null).update(17, 8, { catalogProductId: "x" })).rejects.toMatchObject({ name: "DiaryVariantEntryError" });
    await expect(make({ source: "manual", unit: "g", portionAmount: 69 }, null).update(17, 8, { catalogProductId: "x" })).rejects.toMatchObject({ name: "DiaryVariantEntryError" });
    await expect(make({ source: "manual", unit: "g", portionAmount: null }, millilitres).update(17, 8, { catalogProductId: "x" })).rejects.toMatchObject({ name: "DiaryVariantUnitError" });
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
