import type { StrengthSetDto } from "@/modules/training/training.types";

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** The server stores loads with two decimals, so the comparison rounds the same way. */
function storedLoad(value: unknown): number | null {
  return value === null ? null : Math.round(Number(value) * 100) / 100;
}

/** Whether a stored set holds what this request asked for; a field the request left out is not compared. */
export function setMatchesPayload(
  set: StrengthSetDto,
  payload: Record<string, unknown>,
  omittedOverrideMeansNull = false,
): boolean {
  if (payload.setNumber !== undefined && set.setNumber !== payload.setNumber) return false;
  if (payload.reps !== undefined && set.reps !== payload.reps) return false;
  if (payload.weightKg !== undefined && set.weightKg !== storedLoad(payload.weightKg)) return false;
  if (payload.bandNominalResistanceKg !== undefined
      && set.bandNominalResistanceKg !== storedLoad(payload.bandNominalResistanceKg)) return false;
  if (payload.rir !== undefined && set.rir !== payload.rir) return false;
  if (payload.restBeforeSeconds !== undefined && (set.restBeforeSeconds ?? null) !== payload.restBeforeSeconds) return false;
  if (payload.comment !== undefined && set.comment !== payload.comment) return false;
  if (payload.loadAccountingOverride !== undefined
      && stableJson(set.loadAccountingOverride ?? null) !== stableJson(payload.loadAccountingOverride)) return false;
  return !(omittedOverrideMeansNull && payload.loadAccountingOverride === undefined && set.loadAccountingOverride !== null);
}

/** Digest of a set creation; the server computes the same one to answer whether that request was stored. */
export async function setCreatePayloadDigest(input: {
  sessionId: number;
  exerciseId: number;
  payload: Record<string, unknown>;
}): Promise<string> {
  const payload = input.payload;
  const canonical = {
    version: payload.restBeforeSeconds === undefined ? 1 : 2,
    sessionId: input.sessionId,
    exerciseId: input.exerciseId,
    requestedSetNumber: payload.setNumber ?? null,
    reps: payload.reps,
    weightKg: payload.weightKg ?? null,
    bandNominalResistanceKg: payload.bandNominalResistanceKg ?? null,
    rir: payload.rir ?? null,
    ...(payload.restBeforeSeconds === undefined ? {} : { restBeforeSeconds: payload.restBeforeSeconds ?? null }),
    comment: typeof payload.comment === "string" ? payload.comment.trim() || null : null,
    completedAt: payload.completedAt ?? null,
    loadAccountingOverride: payload.loadAccountingOverride ?? null,
  };
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stableJson(canonical)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function readTrainingErrorCode(response: Response): Promise<string | null> {
  try {
    const body = await response.clone().json() as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}
