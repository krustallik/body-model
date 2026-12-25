import { describe, expect, it } from "vitest";
import { ACTIVITY_GAP_BRIDGE_V1 } from "@/modules/model-episodes/activity-gap-bridge";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";
import type { HistoricalModelSources } from "@/modules/model-episodes/model-episode.types";
import { buildSimulationDays } from "@/modules/model-episodes/simulation-input-builder";
import { calculateEpisodeHistory } from "@/modules/model-episodes/episode-calculation";
import { persistedEpisodeFixture, sourceDay } from "./model-episode-fixtures";

const start = "2026-11-01";
const modelVersion = "bodycast-physiology-v7";

/** One entry per day: kilometres, `null` for a phone row without distance, `undefined` for no row. */
function build(walks: readonly (number | null | undefined)[], options: { maxBridgeDays?: number } = {}) {
  const days = walks.flatMap((walkingDistanceKm, index) => walkingDistanceKm === undefined ? [] : [
    sourceDay(addCalendarDays(start, index), { walkingDistanceKm }),
  ]);
  const sources: HistoricalModelSources = { days, snapshots: [], workIntervals: [] };
  return buildSimulationDays({
    from: start,
    to: addCalendarDays(start, walks.length - 1),
    sources,
    modelVersion,
    ...(options.maxBridgeDays === undefined ? {} : { nutritionGapPolicy: { maxBridgeDays: options.maxBridgeDays } }),
  });
}

const walks = (days: ReturnType<typeof build>) => days.map(({ input }) => input.outsideWorkWalkingDistanceKm ?? null);

describe("activity gap bridging", () => {
  it("fills the last day before the phone has synced it", () => {
    const days = build([4, 6, 5, undefined]);
    expect(walks(days)).toEqual([4, 6, 5, 5]);
    expect(days[3]!.input.occupationalActivity).toMatchObject({ durationHours: 0, intervals: [] });
    expect(days[3]!.sourceQuality).toMatchObject({
      status: "missing-activity",
      activityGap: {
        revision: ACTIVITY_GAP_BRIDGE_V1,
        gapLength: 1,
        referenceDates: ["2026-11-01", "2026-11-02", "2026-11-03"],
        outsideWorkWalkingDistanceKm: 5,
      },
    });
    expect(days[2]!.sourceQuality.activityGap).toBeUndefined();
  });

  it("uses the nearest three recorded days on each side", () => {
    expect(walks(build([20, 2, 4, 6, null, null, 8, 10, 12, 20]))[4]).toBe(7);
  });

  it("fills a week and leaves a longer gap unknown", () => {
    const gap = (length: number) => build([5, ...Array.from({ length }, () => undefined), 5]);
    expect(walks(gap(7))).toEqual(Array.from({ length: 9 }, () => 5));
    expect(walks(gap(8)).filter((walk) => walk === null)).toHaveLength(8);
  });

  it("does not invent a walk for a person without any recorded one", () => {
    expect(walks(build([null, null, null]))).toEqual([null, null, null]);
  });

  it("keeps a recorded zero as a zero", () => {
    expect(walks(build([5, 0, 5]))).toEqual([5, 0, 5]);
  });

  it("stays off where only observed days may count", () => {
    expect(walks(build([5, undefined, 5], { maxBridgeDays: 0 }))).toEqual([5, null, 5]);
  });

  it.each([1, 2, 7])("a gap of %i days leaves no unknown interval", (length) => {
    const days = build([5, 5, 5, ...Array.from({ length }, () => undefined)]);
    const result = calculateEpisodeHistory({ episode: persistedEpisodeFixture(start), days });
    expect(result.unknownIntervals).toEqual([]);
    expect(result.dailyStates.map(({ status, dataQuality }) => [status, dataQuality])).toEqual([
      ...Array.from({ length: 3 }, () => ["complete", "observed"]),
      ...Array.from({ length }, () => ["complete", "estimated"]),
    ]);
  });
});
