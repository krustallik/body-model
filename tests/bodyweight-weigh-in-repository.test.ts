import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({
  prisma: { dailyHealthData: { findMany: mocks.findMany } },
}));

import { BodyweightWeighInRepository } from "@/modules/training/bodyweight-weigh-in.repository";

describe("BodyweightWeighInRepository", () => {
  beforeEach(() => mocks.findMany.mockReset());

  it("reads only the profile's dated rows that carry a weight within the window", async () => {
    mocks.findMany.mockResolvedValue([{ date: "2026-12-10" }, { date: "2026-12-14" }]);
    const dates = await new BodyweightWeighInRepository().listWeighInDates(42, "2026-12-01", "2026-12-29");

    expect(dates).toEqual(["2026-12-10", "2026-12-14"]);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { profileId: 42, weightKg: { not: null }, date: { gte: "2026-12-01", lte: "2026-12-29" } },
      select: { date: true },
    });
  });

  it("returns an empty list when there is no weigh-in in the window", async () => {
    mocks.findMany.mockResolvedValue([]);
    await expect(new BodyweightWeighInRepository().listWeighInDates(42, "2026-12-01", "2026-12-29")).resolves.toEqual([]);
  });
});
