import { describe, expect, it, vi } from "vitest";
import { ensureActiveEpisode, isAwaitingModelDataError, modelDataUnavailableError } from "@/modules/model-episodes/awaiting-model-data";
import { EpisodeInitializationError, NoActiveModelEpisodeError } from "@/modules/model-episodes/model-episode.errors";

describe("isAwaitingModelDataError", () => {
  it.each(["profile-missing", "insufficient-baseline-data", "insufficient-weight-bia"] as const)(
    "parks a %s failure until the next daily slot",
    (reason) => {
      expect(isAwaitingModelDataError(new EpisodeInitializationError(reason))).toBe(true);
    },
  );

  it("parks a refresh that finds no active episode", () => {
    expect(isAwaitingModelDataError(new NoActiveModelEpisodeError())).toBe(true);
  });

  it("classifies an insufficient episode or an empty modeled date as awaiting model data", () => {
    expect(modelDataUnavailableError({ initializationStatus: "insufficient", latestModeledDate: null }))
      .toEqual(new EpisodeInitializationError("model-data-unavailable"));
    expect(modelDataUnavailableError({ initializationStatus: "strong", latestModeledDate: null }))
      .toEqual(new EpisodeInitializationError("model-data-unavailable"));
    expect(modelDataUnavailableError({ initializationStatus: "strong", latestModeledDate: "2026-12-09" }))
      .toBeNull();
    expect(isAwaitingModelDataError(modelDataUnavailableError({
      initializationStatus: "insufficient",
      latestModeledDate: null,
    }))).toBe(true);
  });

  it.each(["invalid-initial-state", "start-date-not-complete"] as const)(
    "keeps the bounded backoff for %s",
    (reason) => {
      expect(isAwaitingModelDataError(new EpisodeInitializationError(reason))).toBe(false);
    },
  );

  it("keeps the backoff for unrelated failures", () => {
    expect(isAwaitingModelDataError(new Error("connection reset"))).toBe(false);
  });
});

describe("ensureActiveEpisode", () => {
  it("returns the existing active episode without initializing", async () => {
    const initialize = vi.fn();
    const result = await ensureActiveEpisode(
      { findActive: async () => ({ startDate: "2026-01-01" }), initialize },
      2,
    );
    expect(result).toEqual({ episode: { startDate: "2026-01-01" }, created: false });
    expect(initialize).not.toHaveBeenCalled();
  });

  it("creates the episode for a profile that has none", async () => {
    const initialize = vi.fn(async () => ({ startDate: "2026-02-01" }));
    const result = await ensureActiveEpisode({ findActive: async () => null, initialize }, 2);
    expect(initialize).toHaveBeenCalledWith(2);
    expect(result).toEqual({ episode: { startDate: "2026-02-01" }, created: true });
  });

  it("propagates insufficient history so the caller can park the refresh", async () => {
    const error = new EpisodeInitializationError("insufficient-baseline-data");
    const store = {
      findActive: async () => null,
      initialize: async (): Promise<{ startDate: string }> => {
        throw error;
      },
    };
    await expect(ensureActiveEpisode(store, 2)).rejects.toBe(error);
  });
});
