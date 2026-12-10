import { beforeEach, describe, expect, it, vi } from "vitest";

const repository = vi.hoisted(() => ({ constructor: vi.fn() }));

vi.mock("@/modules/model-episodes/model-episode.repository", () => ({
  ModelEpisodeRepository: class {
    constructor(...args: unknown[]) {
      repository.constructor(...args);
      return {};
    }
  },
}));

import { createModelEpisodeRepository } from "@/lib/model-episode-composition";
import { resolveStrengthEnergyMassReferenceV1 } from "@/modules/training/session-mass-reference";

describe("model episode production composition", () => {
  beforeEach(() => repository.constructor.mockClear());

  it("keeps the historical strength energy mass fallback enabled", () => {
    createModelEpisodeRepository(42, {} as never);

    expect(repository.constructor).toHaveBeenCalledWith(
      42,
      {},
      resolveStrengthEnergyMassReferenceV1,
    );
  });
});
