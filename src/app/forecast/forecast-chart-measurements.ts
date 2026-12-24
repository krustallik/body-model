import type { InBodyTrendAnchor } from "@/modules/body-composition/inbody-calibrated-trend";

/**
 * Dated InBody body-fat anchors, read the same way as the History chart. Any
 * failure returns no anchors, so the model line is simply not drawn.
 */
export async function loadInBodyFatAnchors(signal: AbortSignal): Promise<InBodyTrendAnchor[]> {
  try {
    const response = await fetch("/api/v1/profile/body-composition-reference-measurements", { cache: "no-store", signal });
    if (!response.ok) return [];
    const body = await response.json() as { measurements?: Array<{ measuredOn: string; bodyFatPercent: number }> };
    return Array.isArray(body.measurements)
      ? body.measurements.map(({ measuredOn, bodyFatPercent }) => ({ measuredOn, bodyFatPercent }))
      : [];
  } catch (error) {
    if (signal.aborted) throw error;
    return [];
  }
}
