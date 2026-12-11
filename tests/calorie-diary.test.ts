import { describe, expect, it, vi } from "vitest";
import { DiaryCreateSchema, DiaryDateSchema } from "@/modules/calorie-diary/calorie-diary.schema";
import { CalorieDiaryRepository } from "@/modules/calorie-diary/calorie-diary.repository";

const validInput = {
  date: "2026-12-11", name: "Oats", brand: null, barcode: null, amount: 50, unit: "g" as const,
  basisAmount: 100 as const, caloriesKcal: 380, proteinG: 13, fatG: null, carbsG: 68,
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
});

describe("calorie diary repository", () => {
  it("scales snapshot nutrients by amount and marks a total unknown if any entry is unknown", async () => {
    const row = {
      id: 8, profileId: 17, date: validInput.date, name: validInput.name, brand: null, barcode: null,
      amount: 50, unit: "g", basisAmount: 100, caloriesKcalPer100: 380, proteinGPer100: 13,
      fatGPer100: null, carbsGPer100: 68,
    };
    const client = { calorieDiaryEntry: { findMany: vi.fn().mockResolvedValue([row, { ...row, id: 9, amount: 10, fatGPer100: 2 }]) } };
    const result = await new CalorieDiaryRepository(client as never).list(17, validInput.date);
    expect(client.calorieDiaryEntry.findMany).toHaveBeenCalledWith({ where: { profileId: 17, date: validInput.date }, orderBy: { id: "asc" } });
    expect(result.entries[0]).toMatchObject({ id: 8, caloriesKcal: 190, proteinG: 6.5, fatG: null, carbsG: 34 });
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
    expect(tx.calorieDiaryEntry.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ source: "user" }) }));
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
});
