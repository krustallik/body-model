import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import type {
  BodyCompositionReferenceMeasurementDto,
  BodyCompositionReferenceMeasurementInput,
} from "./reference-measurement.schema";
import {
  BODY_COMPOSITION_UNCERTAINTY_BASES,
  BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION,
  LEGACY_BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION,
  BODY_COMPOSITION_REFERENCE_SOURCE,
  InBodyReportDataSchema,
} from "./reference-measurement.schema";

const measurementSelect = {
  id: true,
  measuredOn: true,
  enteredAt: true,
  source: true,
  deviceModel: true,
  protocolNotes: true,
  weightKg: true,
  bodyFatPercent: true,
  weightUncertaintyKg: true,
  bodyFatUncertaintyPercentagePoints: true,
  uncertaintyBasis: true,
  schemaVersion: true,
  reportData: true,
} satisfies Prisma.BodyCompositionReferenceMeasurementSelect;

type MeasurementRecord = Prisma.BodyCompositionReferenceMeasurementGetPayload<{
  select: typeof measurementSelect;
}>;

export class BodyCompositionReferenceConflictError extends Error {
  constructor() {
    super("a different reference measurement already exists for this profile, date, and device model");
    this.name = "BodyCompositionReferenceConflictError";
  }
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function toDto(record: MeasurementRecord): BodyCompositionReferenceMeasurementDto {
  const reportData = record.reportData == null
    ? null
    : InBodyReportDataSchema.parse(record.reportData);
  if (record.source !== BODY_COMPOSITION_REFERENCE_SOURCE
      || ![LEGACY_BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION, BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION]
        .includes(record.schemaVersion as 1 | 2)
      || (record.schemaVersion === LEGACY_BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION && reportData !== null)
      || (record.schemaVersion === BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION && reportData === null)
      || !BODY_COMPOSITION_UNCERTAINTY_BASES.includes(
        record.uncertaintyBasis as (typeof BODY_COMPOSITION_UNCERTAINTY_BASES)[number],
      )) {
    throw new Error("unsupported body-composition reference measurement schema");
  }
  return {
    id: record.id,
    measuredOn: dateOnly(record.measuredOn),
    enteredAt: record.enteredAt.toISOString(),
    source: BODY_COMPOSITION_REFERENCE_SOURCE,
    deviceModel: record.deviceModel,
    protocolNotes: record.protocolNotes,
    weightKg: record.weightKg.toNumber(),
    bodyFatPercent: record.bodyFatPercent.toNumber(),
    weightUncertaintyKg: record.weightUncertaintyKg?.toNumber() ?? null,
    bodyFatUncertaintyPercentagePoints: record.bodyFatUncertaintyPercentagePoints?.toNumber() ?? null,
    uncertaintyBasis: record.uncertaintyBasis as BodyCompositionReferenceMeasurementDto["uncertaintyBasis"],
    schemaVersion: record.schemaVersion as 1 | 2,
    reportData,
  };
}

function modelKey(deviceModel: string): string {
  return deviceModel.trim().toLocaleLowerCase("en-US");
}

function samePayload(
  record: BodyCompositionReferenceMeasurementDto,
  input: BodyCompositionReferenceMeasurementInput,
): boolean {
  return record.measuredOn === input.measuredOn
    && record.source === input.source
    && record.deviceModel === input.deviceModel
    && record.protocolNotes === input.protocolNotes
    && record.weightKg === input.weightKg
    && record.bodyFatPercent === input.bodyFatPercent
    && record.weightUncertaintyKg === input.weightUncertaintyKg
    && record.bodyFatUncertaintyPercentagePoints === input.bodyFatUncertaintyPercentagePoints
    && record.uncertaintyBasis === input.uncertaintyBasis
    && stableJson(record.reportData) === stableJson(input.reportData ?? null);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Immutable profile-scoped persistence for InBody reference reports. */
export class BodyCompositionReferenceMeasurementRepository {
  constructor(private readonly client: PrismaClient = prisma) {}

  /**
   * All dated references for a profile, read through the caller's transaction
   * when given. Used by the model replay to anchor saved state on InBody dates.
   */
  async listForModelAnchors(
    profileId: number,
    client: Pick<PrismaClient, "bodyCompositionReferenceMeasurement"> = this.client,
  ): Promise<BodyCompositionReferenceMeasurementDto[]> {
    const records = await client.bodyCompositionReferenceMeasurement.findMany({
      where: { profileId },
      orderBy: [{ measuredOn: "asc" }, { enteredAt: "asc" }, { id: "asc" }],
      select: measurementSelect,
    });
    return records.map(toDto);
  }

  async list(
    profileId: number,
    cutoff?: { measuredOnThrough: string; enteredBefore: string },
  ): Promise<BodyCompositionReferenceMeasurementDto[]> {
    const records = await this.client.bodyCompositionReferenceMeasurement.findMany({
      where: {
        profileId,
        ...(cutoff === undefined ? {} : {
          measuredOn: { lte: new Date(`${cutoff.measuredOnThrough}T00:00:00.000Z`) },
          enteredAt: { lt: new Date(cutoff.enteredBefore) },
        }),
      },
      orderBy: [{ measuredOn: "asc" }, { enteredAt: "asc" }, { id: "asc" }],
      select: measurementSelect,
    });
    return records.map(toDto);
  }

  /** One page of a profile's references, newest first, with the total so a list can show page numbers. */
  async listPage(
    profileId: number,
    page: { page: number; pageSize: number },
  ): Promise<{ measurements: BodyCompositionReferenceMeasurementDto[]; total: number }> {
    const [total, records] = await Promise.all([
      this.client.bodyCompositionReferenceMeasurement.count({ where: { profileId } }),
      this.client.bodyCompositionReferenceMeasurement.findMany({
        where: { profileId },
        orderBy: [{ measuredOn: "desc" }, { enteredAt: "desc" }, { id: "desc" }],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
        select: measurementSelect,
      }),
    ]);
    return { measurements: records.map(toDto), total };
  }

  async create(
    profileId: number,
    input: BodyCompositionReferenceMeasurementInput,
  ): Promise<{ measurement: BodyCompositionReferenceMeasurementDto; created: boolean }> {
    const key = modelKey(input.deviceModel);
    const uniqueWhere = {
      profileId_measuredOn_deviceModelKey: {
        profileId,
        measuredOn: new Date(`${input.measuredOn}T00:00:00.000Z`),
        deviceModelKey: key,
      },
    } as const;
    try {
      const created = await this.client.bodyCompositionReferenceMeasurement.create({
        data: {
          profileId,
          measuredOn: new Date(`${input.measuredOn}T00:00:00.000Z`),
          source: input.source,
          deviceModel: input.deviceModel,
          deviceModelKey: key,
          protocolNotes: input.protocolNotes,
          weightKg: input.weightKg,
          bodyFatPercent: input.bodyFatPercent,
          weightUncertaintyKg: input.weightUncertaintyKg,
          bodyFatUncertaintyPercentagePoints: input.bodyFatUncertaintyPercentagePoints,
          uncertaintyBasis: input.uncertaintyBasis,
          schemaVersion: input.reportData ? BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION
            : LEGACY_BODY_COMPOSITION_REFERENCE_SCHEMA_VERSION,
          reportData: input.reportData
            ? input.reportData as Prisma.InputJsonValue
            : Prisma.DbNull,
        },
        select: measurementSelect,
      });
      return { measurement: toDto(created), created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.client.bodyCompositionReferenceMeasurement.findUnique({
        where: uniqueWhere,
        select: measurementSelect,
      });
      if (!existing) throw error;
      const measurement = toDto(existing);
      if (!samePayload(measurement, input)) throw new BodyCompositionReferenceConflictError();
      return { measurement, created: false };
    }
  }
}

export const bodyCompositionReferenceMeasurementRepository =
  new BodyCompositionReferenceMeasurementRepository();
