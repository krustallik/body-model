import type { UnifiedNumericEnvelopeV1 } from "./contracts";

export function envelope(
  point: number | null,
  lower: number | null = point,
  upper: number | null = point,
): UnifiedNumericEnvelopeV1 {
  return { point, lower, upper, representation: "engineering-range" };
}

export function addEnvelopes(parts: readonly (UnifiedNumericEnvelopeV1 | null)[]): UnifiedNumericEnvelopeV1 | null {
  if (parts.some((part) => part === null || part.point === null || part.lower === null || part.upper === null)) return null;
  const defined = parts as UnifiedNumericEnvelopeV1[];
  return envelope(
    defined.reduce((sum, part) => sum + part.point!, 0),
    defined.reduce((sum, part) => sum + part.lower!, 0),
    defined.reduce((sum, part) => sum + part.upper!, 0),
  );
}
