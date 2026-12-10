import { beforeEach, describe, expect, it, vi } from "vitest";

// A zero-row replacement must never erase persisted DailyModelState rows through
// the staged selection-v1 persist or rollback callers: those callers bypass the
// production switch policy, so an empty history would clear the horizon while the
// episode still reports productionCurrent.

vi.mock("@/modules/model-episodes/episode-calculation", () => ({
  calculateEpisodeHistory: vi.fn(),
}));
vi.mock("@/modules/model-episodes/simulation-input-builder", () => ({
  buildSimulationDays: vi.fn(() => []),
  eligibleHistoricalDonors: vi.fn(() => []),
}));

import { calculateEpisodeHistory } from "@/modules/model-episodes/episode-calculation";
import {
  persistSelectionEpisodeHistoryV1,
  rollbackSelectionEpisodeActivationV1,
} from "@/modules/model-episodes/selection-v1-episode-ops";

const episode = {
  id: 7,
  profileId: 1,
  modelVersion: "bodycast-physiology-v7",
  active: true,
  timezone: "UTC",
  startDate: "2026-01-01",
  baselineNutritionFallback: null,
} as never;

function makeRepository() {
  return {
    loadSources: vi.fn(async () => ({ days: [] })),
    persistCalculation: vi.fn(async () => undefined),
  };
}

function makeClient(previousValue: string | null) {
  return {
    activationRollbackEntry: {
      createMany: vi.fn(async () => ({ count: 0 })),
      findMany: vi.fn(async () => (previousValue === null ? [] : [{ previousValue }])),
    },
  };
}

const emptyHistory = { dailyStates: [], unknownIntervals: [] };
const oneDayHistory = {
  dailyStates: [{
    date: "2026-01-01",
    status: "complete",
    sourceQuality: {},
    nutrition: {},
  }],
  unknownIntervals: [],
};

describe("selection-v1 callers guard zero-row replacement", () => {
  beforeEach(() => {
    vi.mocked(calculateEpisodeHistory).mockReset();
  });

  it("does not persist an empty staged history over existing rows", async () => {
    vi.mocked(calculateEpisodeHistory).mockReturnValue(emptyHistory as never);
    const repository = makeRepository();
    const client = makeClient(null);

    const result = await persistSelectionEpisodeHistoryV1({
      client: client as never,
      repository: repository as never,
      episode,
      from: "2026-01-01",
      to: "2026-01-01",
      generationId: "gen-1",
    });

    expect(repository.persistCalculation).not.toHaveBeenCalled();
    expect(result.persisted).toBe(false);
    expect(result.activated).toBe(false);
  });

  it("persists a non-empty staged history (control)", async () => {
    vi.mocked(calculateEpisodeHistory).mockReturnValue(oneDayHistory as never);
    const repository = makeRepository();
    const client = makeClient(null);

    const result = await persistSelectionEpisodeHistoryV1({
      client: client as never,
      repository: repository as never,
      episode,
      from: "2026-01-01",
      to: "2026-01-01",
      generationId: "gen-1",
    });

    expect(repository.persistCalculation).toHaveBeenCalledTimes(1);
    expect(result.persisted).toBe(true);
  });

  it("does not roll back onto an empty history over existing rows", async () => {
    vi.mocked(calculateEpisodeHistory).mockReturnValue(emptyHistory as never);
    const repository = makeRepository();
    const client = makeClient("bodycast-physiology-v7");

    const result = await rollbackSelectionEpisodeActivationV1({
      client: client as never,
      repository: repository as never,
      episode,
      from: "2026-01-01",
      to: "2026-01-01",
      generationId: "gen-1",
    });

    expect(repository.persistCalculation).not.toHaveBeenCalled();
    expect(result.conflicts).toBe(true);
  });
});
