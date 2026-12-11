import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { PrismaFoodCatalogRepository } from "@/modules/food-catalog/food-catalog.postgres";
import type { DiaryCreateInput, DiaryEntryDto, DiaryTotals } from "./calorie-diary.schema";

const nutrients = ["caloriesKcal", "proteinG", "fatG", "carbsG"] as const;

export class DiaryIdempotencyConflictError extends Error {
  constructor() { super("idempotency key was already used with a different request"); this.name = "DiaryIdempotencyConflictError"; }
}

export class DiaryCatalogProductUnavailableError extends Error {
  constructor() { super("catalog product is unavailable to this profile"); this.name = "DiaryCatalogProductUnavailableError"; }
}

function amountValue(per100: number | null, amount: number): number | null {
  return per100 === null ? null : per100 * amount / 100;
}

function toEntry(row: {
  id: number; date: string; name: string; brand: string | null; barcode: string | null;
  amount: number; unit: string; caloriesKcalPer100: number | null; proteinGPer100: number | null;
  fatGPer100: number | null; carbsGPer100: number | null;
}): DiaryEntryDto {
  return {
    id: row.id, date: row.date, name: row.name, brand: row.brand, barcode: row.barcode,
    amount: row.amount, unit: row.unit as "g" | "ml",
    caloriesKcal: amountValue(row.caloriesKcalPer100, row.amount),
    proteinG: amountValue(row.proteinGPer100, row.amount), fatG: amountValue(row.fatGPer100, row.amount),
    carbsG: amountValue(row.carbsGPer100, row.amount),
  };
}

function totals(entries: DiaryEntryDto[]): DiaryTotals {
  return Object.fromEntries(nutrients.map((key) => [key,
    entries.some((entry) => entry[key] === null) ? null : entries.reduce((sum, entry) => sum + (entry[key] ?? 0), 0),
  ])) as DiaryTotals;
}

function digest(input: DiaryCreateInput): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export class CalorieDiaryRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  async list(profileId: number, date: string): Promise<{ entries: DiaryEntryDto[]; totals: DiaryTotals }> {
    const rows = await this.client.calorieDiaryEntry.findMany({ where: { profileId, date }, orderBy: { id: "asc" } });
    const entries = rows.map(toEntry);
    return { entries, totals: totals(entries) };
  }

  async create(profileId: number, input: DiaryCreateInput, idempotencyKey: string): Promise<DiaryEntryDto> {
    const requestDigest = digest(input);
    try {
      return await this.client.$transaction(async (tx) => {
        const existing = await tx.calorieDiaryOperation.findUnique({
          where: { profileId_idempotencyKey: { profileId, idempotencyKey } },
        });
        if (existing) {
          if (existing.requestDigest !== requestDigest) throw new DiaryIdempotencyConflictError();
          return existing.response as unknown as DiaryEntryDto;
        }
        let source = "manual";
        if (input.catalogProductId) {
          const products = await tx.$queryRaw<Array<{ sourceId: string }>>(Prisma.sql`
            SELECT source_id AS "sourceId"
            FROM food_catalog_products
            WHERE id = ${input.catalogProductId}
              AND (profile_id IS NULL OR profile_id = ${profileId})
            LIMIT 1
          `);
          if (!products[0]) throw new DiaryCatalogProductUnavailableError();
          source = products[0].sourceId;
        } else {
          await new PrismaFoodCatalogRepository(tx, profileId).createProfileProduct(profileId, {
            name: input.name,
            brand: input.brand,
            barcode: input.barcode,
            unit: input.unit,
            caloriesKcal: input.caloriesKcal,
            proteinG: input.proteinG,
            fatG: input.fatG,
            carbsG: input.carbsG,
          });
          source = "user";
        }
        const row = await tx.calorieDiaryEntry.create({ data: {
          profileId, date: input.date, name: input.name, brand: input.brand, barcode: input.barcode,
          amount: input.amount, unit: input.unit, basisAmount: 100,
          caloriesKcalPer100: input.caloriesKcal, proteinGPer100: input.proteinG,
          fatGPer100: input.fatG, carbsGPer100: input.carbsG, source,
        } });
        const entry = toEntry(row);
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

  async updateAmount(profileId: number, id: number, amount: number): Promise<DiaryEntryDto | null> {
    try {
      return await this.client.$transaction(async (tx) => {
        const row = await tx.calorieDiaryEntry.update({ where: { profileId_id: { profileId, id } }, data: { amount } });
        return toEntry(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") return null;
      throw error;
    }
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
}

export const calorieDiaryRepository = new CalorieDiaryRepository();
