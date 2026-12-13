import { logEvent } from "@/lib/logger";
import { recalculateActiveEnergyChangesV1 } from "@/modules/activity/active-energy-publication";
import { trainingRefreshFallbackDays, trainingRefreshFallbackNow } from "./training-refresh-worker-decisions";

type ProductionRecalculationInput = Parameters<typeof recalculateActiveEnergyChangesV1>[0];

/**
 * Rebuild the production model for one claimed attempt. The first attempts use the full
 * period. After repeated failures each attempt leaves out one more of the newest days, so a
 * problem in recent data cannot keep the whole model from being rebuilt. The model then ends
 * earlier and is reported as behind; the next nightly or manual run starts from the full period.
 */
export async function recalculateProductionForAttempt(
  job: Readonly<{ requestedGeneration: number; attemptCount: number }>,
  input: Omit<ProductionRecalculationInput, "now">,
  clock: Date = new Date(),
): Promise<Awaited<ReturnType<typeof recalculateActiveEnergyChangesV1>>> {
  const fallbackDays = trainingRefreshFallbackDays(job.attemptCount);
  const fallbackNow = trainingRefreshFallbackNow(clock, fallbackDays);
  if (fallbackNow !== undefined) {
    logEvent("warn", "training_refresh_fallback_window", {
      generation: job.requestedGeneration,
      attempt: job.attemptCount,
      fallbackDays,
    });
  }
  return recalculateActiveEnergyChangesV1({
    ...input,
    ...(fallbackNow === undefined ? {} : { now: fallbackNow }),
  });
}
