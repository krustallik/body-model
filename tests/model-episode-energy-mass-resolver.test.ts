import { describe, expect, it } from "vitest";
import { ModelEpisodeRepository } from "@/modules/model-episodes/model-episode.repository";
import { STAGE02_ONLY_ENERGY_MASS } from "@/modules/model-episodes/energy-mass-resolver";

describe("ModelEpisodeRepository energy mass resolver", () => {
  it("requires the resolver argument, so strength energy mass cannot be dropped silently", () => {
    // @ts-expect-error the resolver is required; omitting it must not type-check.
    const omitted = new ModelEpisodeRepository(1, {} as never);
    const explicit = new ModelEpisodeRepository(1, {} as never, STAGE02_ONLY_ENERGY_MASS);

    expect(omitted).toBeInstanceOf(ModelEpisodeRepository);
    expect(explicit).toBeInstanceOf(ModelEpisodeRepository);
  });
});
