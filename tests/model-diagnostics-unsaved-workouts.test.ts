import { describe, expect, it, vi } from "vitest";
import type { ModelDatabaseClient } from "@/modules/model-episodes/model-episode.repository";
import { loadUnsavedWorkoutsSummary } from "@/modules/model-diagnostics/model-diagnostics.repository";

function clientWith(rows: unknown[]) {
  return { workout: { findMany: vi.fn().mockResolvedValue(rows) } } as unknown as ModelDatabaseClient;
}

describe("loadUnsavedWorkoutsSummary", () => {
  it("sums device and manual active energy for workouts after the saved model's last day", async () => {
    const client = clientWith([
      { activeEnergyKcal: 300, manualActiveEnergyKcal: null, dailyHealthData: { date: "2026-08-27" } },
      { activeEnergyKcal: null, manualActiveEnergyKcal: 240, dailyHealthData: { date: "2026-08-26" } },
    ]);
    const summary = await loadUnsavedWorkoutsSummary(client, { profileId: 1, afterDate: "2026-08-25" });
    expect(summary).toEqual({ count: 2, activeEnergyKcal: 540, fromDate: "2026-08-26" });
    expect(client.workout.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ profileId: 1, hiddenFromHistory: false, supersededByWorkoutId: null, dailyHealthData: { date: { gt: "2026-08-25" } } }),
    }));
  });

  it("does not present a partial energy total when one workout has no energy", async () => {
    const client = clientWith([
      { activeEnergyKcal: 300, manualActiveEnergyKcal: null, dailyHealthData: { date: "2026-08-26" } },
      { activeEnergyKcal: null, manualActiveEnergyKcal: null, dailyHealthData: { date: "2026-08-26" } },
    ]);
    expect(await loadUnsavedWorkoutsSummary(client, { profileId: 1, afterDate: "2026-08-25" }))
      .toEqual({ count: 2, activeEnergyKcal: null, fromDate: "2026-08-26" });
  });

  it("returns null when nothing was recorded after the saved model", async () => {
    expect(await loadUnsavedWorkoutsSummary(clientWith([]), { profileId: 1, afterDate: "2026-08-25" })).toBeNull();
  });
});
