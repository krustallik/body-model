import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FoodBarcodeTakenError, gtinKey, PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";
import { CorrectFoodProductSchema, CreateFoodProductSchema } from "@/modules/food-catalog/food-catalog.schema";

const sqlOf = (call: unknown[]) => (call[0] as { sql: string }).sql;
const owner = { id: "openfoodfacts:1", name: "Kefir", brand: "Farm", barcode: "04820000000019", unit: "ml" as const, caloriesKcal: 60, proteinG: 3, fatG: 3, carbsG: 4, verified: true };
const input = { name: "My kefir", brand: null, barcode: "4820000000019", unit: "ml" as const, caloriesKcal: 50, proteinG: 3, fatG: 2, carbsG: 4 };

describe("one barcode, one product", () => {
  it("treats leading zeros as the same barcode", () => {
    expect(gtinKey("04820000000019")).toBe("4820000000019");
    expect(gtinKey("4820000000019")).toBe("4820000000019");
    expect(gtinKey("00012345678905")).toBe("12345678905");
  });

  it("refuses to add a product whose barcode already belongs to another product", async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([owner]);
    const create = new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 3).createProfileProduct(3, input);
    await expect(create).rejects.toBeInstanceOf(FoodBarcodeTakenError);
    await expect(create).rejects.toMatchObject({ existing: owner });
    expect(queryRaw.mock.calls.some((call) => sqlOf(call).includes("INSERT"))).toBe(false);
    expect(sqlOf(queryRaw.mock.calls[1])).toContain("ltrim(barcode, '0')");
  });

  it("answers a race on the unique index with the stored product", async () => {
    const queryRaw = vi.fn()
      .mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('duplicate key value violates unique constraint "food_catalog_gtin_unique"'))
      .mockResolvedValueOnce([owner]);
    await expect(new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 3).createProfileProduct(3, input))
      .rejects.toMatchObject({ existing: owner });
  });

  it("still adds a product that has no barcode", async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...owner, barcode: null }]);
    const created = await new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 3).createProfileProduct(3, { ...input, barcode: null });
    expect(created.barcode).toBeNull();
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("corrects in place, keeps the previous values for audit, and drops the verified flag", async () => {
    const queryRaw = vi.fn().mockResolvedValueOnce([{ ...owner, caloriesKcal: 55, verified: false }]);
    const result = await new PrismaFoodCatalogRepository({ $queryRaw: queryRaw } as never, 3)
      .correctProduct(3, owner.id, { name: "Kefir", brand: "Farm", caloriesKcal: 55, proteinG: 3, fatG: 3, carbsG: 4 });
    expect(result).toMatchObject({ status: "ok", product: { caloriesKcal: 55, verified: false } });
    const text = sqlOf(queryRaw.mock.calls[0]);
    expect(text).toContain("food_catalog_corrections");
    expect(text).toContain("'user-corrected'");
    expect(text).toMatch(/old\.barcode IS NOT NULL OR old\.profile_id = \?/);
  });

  it("reports a product that cannot be corrected or does not exist", async () => {
    const forbidden = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: "x" }]);
    await expect(new PrismaFoodCatalogRepository({ $queryRaw: forbidden } as never, 3).correctProduct(3, "x", { name: "A", brand: null, caloriesKcal: 1, proteinG: 1, fatG: 1, carbsG: 1 }))
      .resolves.toEqual({ status: "not-allowed" });
    const missing = vi.fn().mockResolvedValue([]);
    await expect(new PrismaFoodCatalogRepository({ $queryRaw: missing } as never, 3).correctProduct(3, "x", { name: "A", brand: null, caloriesKcal: 1, proteinG: 1, fatG: 1, carbsG: 1 }))
      .resolves.toEqual({ status: "not-found" });
  });

  it("validates barcodes as digits and corrections as complete numbers", () => {
    expect(CreateFoodProductSchema.safeParse({ ...input, barcode: "abc" }).success).toBe(false);
    expect(CreateFoodProductSchema.safeParse({ ...input, barcode: "4820000000019" }).success).toBe(true);
    expect(CorrectFoodProductSchema.safeParse({ name: "A", brand: null, caloriesKcal: 1, proteinG: 1, fatG: 1, carbsG: null }).success).toBe(false);
    expect(CorrectFoodProductSchema.safeParse({ name: "A", brand: null, caloriesKcal: 1, proteinG: 1, fatG: 1, carbsG: 1, barcode: "1" }).success).toBe(false);
  });

  it("migrates existing duplicates before it enforces the unique index", () => {
    const sql = readFileSync("prisma/migrations/20261212171000_food_catalog_unique_barcode/migration.sql", "utf8");
    const merge = sql.indexOf("DELETE FROM food_catalog_products");
    const index = sql.indexOf("CREATE UNIQUE INDEX food_catalog_gtin_unique");
    expect(merge).toBeGreaterThan(-1);
    expect(index).toBeGreaterThan(merge);
    expect(sql).toContain("ltrim(barcode, '0')");
  });
});

const access = vi.hoisted(() => ({
  getSessionPrincipal: vi.fn().mockResolvedValue({ profileId: 42, userId: "user-42", method: "session" }),
  isTrustedOrigin: vi.fn().mockReturnValue(true),
  originRejected: vi.fn(() => Response.json({ error: "origin_rejected" }, { status: 403 })),
}));
const service = vi.hoisted(() => ({ createProfileProduct: vi.fn(), correctProduct: vi.fn(), search: vi.fn() }));
vi.mock("@/modules/auth/access", () => access);
vi.mock("@/modules/food-catalog/food-catalog.service", () => ({ foodCatalogService: service }));

describe("food catalog routes", () => {
  beforeEach(() => {
    service.createProfileProduct.mockReset();
    service.correctProduct.mockReset();
    access.getSessionPrincipal.mockResolvedValue({ profileId: 42, userId: "user-42", method: "session" });
    access.isTrustedOrigin.mockReturnValue(true);
  });

  it("answers a taken barcode with 409 and the product that owns it", async () => {
    const { POST } = await import("@/app/api/v1/food-catalog/route");
    service.createProfileProduct.mockRejectedValue(new FoodBarcodeTakenError(owner));
    const response = await POST(new Request("http://localhost/api/v1/food-catalog", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost" }, body: JSON.stringify(input) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "barcode_taken", product: owner });
  });

  it("corrects a product through PATCH and maps refusals to 404 and 403", async () => {
    const { PATCH } = await import("@/app/api/v1/food-catalog/[id]/route");
    const body = JSON.stringify({ name: "Kefir", brand: "Farm", caloriesKcal: 55, proteinG: 3, fatG: 3, carbsG: 4 });
    const call = () => PATCH(new Request("http://localhost/api/v1/food-catalog/openfoodfacts%3A1", { method: "PATCH", headers: { "content-type": "application/json", origin: "http://localhost" }, body }), { params: Promise.resolve({ id: "openfoodfacts%3A1" }) });
    service.correctProduct.mockResolvedValueOnce({ status: "ok", product: owner });
    expect((await call()).status).toBe(200);
    expect(service.correctProduct).toHaveBeenCalledWith(42, "openfoodfacts:1", expect.objectContaining({ caloriesKcal: 55 }));
    service.correctProduct.mockResolvedValueOnce({ status: "not-found" });
    expect((await call()).status).toBe(404);
    service.correctProduct.mockResolvedValueOnce({ status: "not-allowed" });
    expect((await call()).status).toBe(403);
  });
});
