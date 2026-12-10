/**
 * Pure candidate building for Stage 02 session accounting snapshots.
 *
 * The repository still owns every read, row lock, transaction boundary and
 * write order. This module only turns already-loaded session rows into the
 * load-accounting input, the input fingerprint, the persisted payload and the
 * reusable bodyweight reference. It performs no I/O and reads no clock.
 */

import {
  calculateLoadAccountingWithBreakdownV1,
  classifyPersistedExerciseIdentityV1,
  LEGACY_LOAD_INTERPRETATION_V1,
  LOAD_ACCOUNTING_METHOD_V1,
  loadConfigV1Schema,
  type BodyweightReferenceV1,
  type IdentityStatusV1,
} from "./load-accounting-v1";
import { BODYWEIGHT_RESOLUTION_METHOD_V2 } from "./bodyweight-reference-v2";
import {
  isPersistedLoadAccountingPayloadVersion,
  PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
  persistedPayloadFromUnknown,
  sha256Canonical,
  type PersistedLoadAccountingPayload,
} from "./persisted-load-accounting-v1";
import { recommendedResistanceTypeForCatalogStableKey, RESISTANCE, type ResistanceType } from "./training.constants";

/** Structural stand-in for Prisma.Decimal, so this module never imports Prisma. */
export type AccountingDecimalLike = { toNumber(): number };

type LoadAccountingCalculationInput = Parameters<typeof calculateLoadAccountingWithBreakdownV1>[0];
type LoadAccountingSetOverride = LoadAccountingCalculationInput["exercises"][number]["sets"][number]["override"];

export type AccountingSetSourceV1 = {
  id: number;
  setNumber: number;
  reps: number;
  weightKg: AccountingDecimalLike | null;
  bandNominalResistanceKg: AccountingDecimalLike | null;
  loadAccountingOverride: LoadAccountingSetOverride;
};

export type AccountingExerciseSourceV1 = {
  id: number;
  sourceExerciseCatalogId: number | null;
  snapshotExerciseName: string;
  sortOrder: number;
  resistanceType: string;
  muscleMappingSnapshot: unknown;
  loadAccountingConfigSnapshot: unknown;
  sourceExerciseCatalog: { stableKey: string | null } | null;
  sets: readonly AccountingSetSourceV1[];
};

/**
 * Resolves the identity a historical exercise snapshot was written with.
 * Injected by the repository, which owns the exercise-mapping-snapshot module.
 */
export type HistoricalStableKeyResolver = (
  snapshotValue: unknown,
  currentCatalogStableKey: string | null | undefined,
) => string | null;

export function accountingDecimalToNumber(value: AccountingDecimalLike | null): number | null {
  return value === null ? null : value.toNumber();
}

/** Full per-exercise and per-set load-accounting input for one session. */
export function buildSessionLoadAccountingCalculationV1(input: {
  sessionId: number;
  localDate: string;
  bodyweightReference: BodyweightReferenceV1;
  exercises: readonly AccountingExerciseSourceV1[];
  historicalStableKey: HistoricalStableKeyResolver;
}) {
  return calculateLoadAccountingWithBreakdownV1({
    sessionId: input.sessionId,
    localDate: input.localDate,
    bodyweightReference: input.bodyweightReference,
    exercises: input.exercises.map((exercise) => {
      const stableKey = input.historicalStableKey(
        exercise.muscleMappingSnapshot,
        exercise.sourceExerciseCatalog?.stableKey,
      );
      const identityClass = classifyPersistedExerciseIdentityV1({
        sourceExerciseCatalogId: exercise.sourceExerciseCatalogId,
        snapshotStableKey: exercise.muscleMappingSnapshot ? stableKey : null,
        catalogStableKey: exercise.sourceExerciseCatalog?.stableKey ?? null,
      });
      const identity: IdentityStatusV1 = identityClass === "canonical"
        ? "canonical-snapshot"
        : identityClass === "legacy" ? "known-legacy"
          : identityClass === "custom" ? "custom" : "ambiguous";
      const catalogCategory = identityClass === "canonical" || identityClass === "legacy"
        ? recommendedResistanceTypeForCatalogStableKey(stableKey)
        : exercise.resistanceType as ResistanceType;
      const config = exercise.loadAccountingConfigSnapshot;
      const configParsed = config == null ? null : loadConfigV1Schema.safeParse(config);
      const configValue = configParsed?.success ? configParsed.data : config;
      const provenance = configParsed?.success
        ? {
          kind: configParsed.data.configVersion === LEGACY_LOAD_INTERPRETATION_V1
            ? "legacy-interpretation" as const : "session-snapshot" as const,
          version: configParsed.data.configVersion,
          stableKey: stableKey ?? undefined,
        }
        : undefined;
      return {
        sessionExerciseId: exercise.id,
        exerciseOrder: exercise.sortOrder,
        exerciseName: exercise.snapshotExerciseName,
        identity: { status: identity, stableKey },
        resistanceHint: catalogCategory === RESISTANCE.RESISTANCE_BAND ? "band-nominal" as const
          : catalogCategory === RESISTANCE.BODYWEIGHT || catalogCategory === RESISTANCE.ASSISTANCE ? "bodyweight" as const
            : "external" as const,
        configSnapshot: configValue,
        configProvenance: provenance,
        sets: exercise.sets.map((set) => ({
          strengthSetId: set.id,
          setNumber: set.setNumber,
          reps: set.reps,
          weightKg: accountingDecimalToNumber(set.weightKg),
          bandNominalResistanceKg: accountingDecimalToNumber(set.bandNominalResistanceKg),
          override: set.loadAccountingOverride,
        })),
      };
    }),
  });
}

/** Stable, order-independent fingerprint of every accounting input that reaches the payload. */
export function buildAccountingInputFingerprintV1(input: {
  localDate: string;
  timeZone: string;
  timeZoneProvenance: string;
  massResolutionIdentity: string;
  exercises: readonly AccountingExerciseSourceV1[];
  historicalStableKey: HistoricalStableKeyResolver;
}): string {
  return sha256Canonical({
    effectiveLocalDate: input.localDate,
    timeZone: input.timeZone,
    timeZoneProvenance: input.timeZoneProvenance,
    accountingMethodVersion: LOAD_ACCOUNTING_METHOD_V1,
    massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
    massResolutionIdentity: input.massResolutionIdentity,
    exercises: input.exercises.map((exercise) => ({
      stableKey: input.historicalStableKey(
        exercise.muscleMappingSnapshot,
        exercise.sourceExerciseCatalog?.stableKey,
      ),
      identityStatus: classifyPersistedExerciseIdentityV1({
        sourceExerciseCatalogId: exercise.sourceExerciseCatalogId,
        snapshotStableKey: exercise.muscleMappingSnapshot
          ? input.historicalStableKey(exercise.muscleMappingSnapshot, exercise.sourceExerciseCatalog?.stableKey)
          : null,
        catalogStableKey: exercise.sourceExerciseCatalog?.stableKey ?? null,
      }),
      resistanceType: exercise.resistanceType,
      config: exercise.loadAccountingConfigSnapshot,
      sets: [...exercise.sets].sort((left, right) => left.setNumber - right.setNumber).map((set) => ({
        setNumber: set.setNumber,
        reps: set.reps,
        weightKg: accountingDecimalToNumber(set.weightKg),
        bandNominalResistanceKg: accountingDecimalToNumber(set.bandNominalResistanceKg),
        override: set.loadAccountingOverride,
      })),
    })),
  });
}

/** Builds and strictly validates the V2 persisted payload. Throws if validation fails. */
export function buildAccountingSnapshotPayloadV2(input: {
  sessionId: number;
  snapshotRevision: number;
  accountingInputRevision: number;
  effectiveAt: Date;
  localDate: string;
  timeZone: string;
  timeZoneProvenance: string;
  inputFingerprint: string;
  massResolutionIdentity: string;
  massReference: BodyweightReferenceV1;
  result: ReturnType<typeof calculateLoadAccountingWithBreakdownV1>["result"];
  breakdown: ReturnType<typeof calculateLoadAccountingWithBreakdownV1>["breakdown"];
}): PersistedLoadAccountingPayload {
  const payload = {
    schemaVersion: PERSISTED_LOAD_ACCOUNTING_PAYLOAD_V2,
    sessionId: input.sessionId,
    snapshotRevision: input.snapshotRevision,
    accountingInputRevision: input.accountingInputRevision,
    effectiveAccountingAt: input.effectiveAt.toISOString(),
    effectiveLocalDate: input.localDate,
    timeZone: input.timeZone,
    timeZoneProvenance: input.timeZoneProvenance,
    inputFingerprint: input.inputFingerprint,
    accountingMethodVersion: LOAD_ACCOUNTING_METHOD_V1,
    massResolutionMethodVersion: BODYWEIGHT_RESOLUTION_METHOD_V2,
    massResolutionIdentity: input.massResolutionIdentity,
    massReference: input.massReference,
    result: input.result,
    breakdown: input.breakdown,
  };
  const parsedPayload = persistedPayloadFromUnknown(payload);
  if (!parsedPayload) throw new Error("generated Stage 02 payload failed strict validation");
  return parsedPayload;
}

/**
 * Picks the newest previous snapshot whose bodyweight reference is usable.
 * Input rows must already be ordered newest-first by the caller.
 */
export function reusableMassReferenceV1(
  previous: ReadonlyArray<{ payloadVersion: string; payload: unknown }>,
): BodyweightReferenceV1 | null {
  for (const candidate of previous) {
    if (!isPersistedLoadAccountingPayloadVersion(candidate.payloadVersion)) continue;
    const parsed = persistedPayloadFromUnknown(candidate.payload);
    if (parsed && parsed.schemaVersion === candidate.payloadVersion
        && parsed.massReference.status !== "unavailable") {
      return parsed.massReference;
    }
  }
  return null;
}
