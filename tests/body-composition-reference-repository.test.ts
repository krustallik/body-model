import { Prisma, type PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { BodyCompositionReferenceConflictError, BodyCompositionReferenceMeasurementRepository } from "@/modules/body-composition/reference-measurement.repository";
import type { BodyCompositionReferenceMeasurementInput } from "@/modules/body-composition/reference-measurement.schema";

const enteredAt = new Date("2026-12-02T09:30:00.000Z");
const input: BodyCompositionReferenceMeasurementInput = {
  measuredOn: "2026-12-01",
  source: "INBODY",
  deviceModel: "InBody 770",
  protocolNotes: "standardized morning",
  weightKg: 80.125,
  bodyFatPercent: 21.5,
  weightUncertaintyKg: 0.2,
  bodyFatUncertaintyPercentagePoints: 2.8,
  uncertaintyBasis: "published-study",
};

function record(data: Record<string, unknown>, id = 4) {
  const numeric = (name: string) => data[name] === null ? null : ({ toNumber: () => data[name] as number });
  return {
    ...data,
    id,
    measuredOn: data.measuredOn instanceof Date
      ? data.measuredOn
      : new Date(`${(data.measuredOn as string | undefined) ?? "2026-12-01"}T00:00:00.000Z`),
    enteredAt,
    source: data.source ?? "INBODY",
    deviceModel: data.deviceModel ?? "InBody 770",
    protocolNotes: data.protocolNotes ?? "standardized morning",
    reportData: data.reportData === Prisma.DbNull ? null : data.reportData ?? null,
    weightKg: numeric("weightKg"),
    bodyFatPercent: numeric("bodyFatPercent"),
    weightUncertaintyKg: numeric("weightUncertaintyKg"),
    bodyFatUncertaintyPercentagePoints: numeric("bodyFatUncertaintyPercentagePoints"),
    uncertaintyBasis: data.uncertaintyBasis ?? "published-study",
    schemaVersion: data.schemaVersion ?? 1,
  };
}

function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("unique violation", {
    code: "P2002",
    clientVersion: "test",
  });
}

describe("BodyCompositionReferenceMeasurementRepository", () => {
  it("stores a profile-owned immutable reference without touching daily health rows", async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => record(data));
    const dailyHealthData = { update: vi.fn(), upsert: vi.fn(), create: vi.fn() };
    const client = {
      bodyCompositionReferenceMeasurement: { create, findMany: vi.fn(), findUnique: vi.fn() },
      dailyHealthData,
    } as unknown as PrismaClient;
    const repository = new BodyCompositionReferenceMeasurementRepository(client);

    await expect(repository.create(42, input)).resolves.toMatchObject({
      created: true,
      measurement: { id: 4, measuredOn: "2026-12-01", weightKg: 80.125, schemaVersion: 1 },
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        profileId: 42,
        measuredOn: new Date("2026-12-01T00:00:00.000Z"),
        source: "INBODY",
        deviceModelKey: "inbody 770",
      }),
    }));
    expect(dailyHealthData.update).not.toHaveBeenCalled();
    expect(dailyHealthData.upsert).not.toHaveBeenCalled();
    expect(dailyHealthData.create).not.toHaveBeenCalled();
  });

  it("preserves explicitly unquantified uncertainty on a confirmed device reference", async () => {
    const unknownUncertainty = {
      ...input,
      deviceModel: "InBody 580",
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified" as const,
    };
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => record(data));
    const repository = new BodyCompositionReferenceMeasurementRepository({
      bodyCompositionReferenceMeasurement: { create, findMany: vi.fn(), findUnique: vi.fn() },
    } as unknown as PrismaClient);

    await expect(repository.create(42, unknownUncertainty)).resolves.toMatchObject({
      created: true,
      measurement: {
        deviceModel: "InBody 580",
        weightUncertaintyKg: null,
        bodyFatUncertaintyPercentagePoints: null,
        uncertaintyBasis: "unquantified",
      },
    });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      profileId: 42,
      deviceModel: "InBody 580",
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
    }) }));
  });

  it("lists only this profile and applies both date and entry-time as-of bounds", async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const client = {
      bodyCompositionReferenceMeasurement: { findMany },
    } as unknown as PrismaClient;
    const repository = new BodyCompositionReferenceMeasurementRepository(client);
    await repository.list(42, {
      measuredOnThrough: "2026-12-01",
      enteredBefore: "2026-12-02T00:00:00.000Z",
    });
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        profileId: 42,
        measuredOn: { lte: new Date("2026-12-01T00:00:00.000Z") },
        enteredAt: { lt: new Date("2026-12-02T00:00:00.000Z") },
      },
      orderBy: [{ measuredOn: "asc" }, { enteredAt: "asc" }, { id: "asc" }],
    }));
  });

  it("reads a legacy Prisma row when the optional reportData field is omitted", async () => {
    const legacyRow = record(input as unknown as Record<string, unknown>);
    delete (legacyRow as { reportData?: unknown }).reportData;
    const repository = new BodyCompositionReferenceMeasurementRepository({
      bodyCompositionReferenceMeasurement: { findMany: vi.fn().mockResolvedValue([legacyRow]) },
    } as unknown as PrismaClient);

    await expect(repository.list(42)).resolves.toMatchObject([{
      schemaVersion: 1,
      reportData: null,
      weightKg: input.weightKg,
    }]);
  });

  it("treats identical natural-key retries as idempotent and conflicts on changed payloads", async () => {
    const existing = record(input as unknown as Record<string, unknown>);
    const client = {
      bodyCompositionReferenceMeasurement: {
        create: vi.fn().mockRejectedValue(uniqueViolation()),
        findUnique: vi.fn().mockResolvedValue(existing),
      },
    } as unknown as PrismaClient;
    const repository = new BodyCompositionReferenceMeasurementRepository(client);
    await expect(repository.create(42, input)).resolves.toMatchObject({ created: false, measurement: { id: 4 } });

    const changed = { ...input, weightKg: 79.9 };
    await expect(repository.create(42, changed)).rejects.toBeInstanceOf(BodyCompositionReferenceConflictError);
  });
});
