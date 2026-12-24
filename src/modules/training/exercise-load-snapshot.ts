/** How the load of an exercise is counted, copied into a program or a session when the exercise is added. */

import { Prisma } from "@prisma/client";
import { RESISTANCE, recommendedResistanceTypeForCatalogStableKey, type ResistanceType } from "./training.constants";
import { SetValidationError } from "./training.errors";
import { legacyLoadConfigForIdentityV1, loadConfigV1Schema, type LoadConfigV1 } from "./load-accounting-v1";

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function persistedJson(config: LoadConfigV1 | null): Prisma.InputJsonValue | null {
  return config === null ? null : JSON.parse(JSON.stringify(config)) as Prisma.InputJsonValue;
}

export function legacyConfigForStableKey(stableKey: string | null): LoadConfigV1 | null {
  if (!stableKey) return null;
  const resolved = legacyLoadConfigForIdentityV1({ status: "known-legacy", stableKey });
  return resolved.config ?? null;
}

export function catalogResistanceType(stableKey: string | null, config: LoadConfigV1 | null): ResistanceType {
  if (stableKey !== null) return recommendedResistanceTypeForCatalogStableKey(stableKey);
  switch (config?.resistanceType) {
    case "band-nominal": return RESISTANCE.RESISTANCE_BAND;
    case "bodyweight": return RESISTANCE.BODYWEIGHT;
    default: return RESISTANCE.EXTERNAL_WEIGHT;
  }
}

export function validatedProgramSnapshot(value: unknown, stableKey: string | null): LoadConfigV1 | null {
  if (value === null || value === undefined) return legacyConfigForStableKey(stableKey);
  const parsed = loadConfigV1Schema.safeParse(value);
  if (!parsed.success) throw new SetValidationError("stored program load accounting snapshot is invalid");
  return parsed.data;
}
