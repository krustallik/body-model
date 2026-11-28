import { beforeEach, describe, expect, it, vi } from "vitest";

const { findLatestHealthDate } = vi.hoisted(() => ({ findLatestHealthDate: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({
  prisma: { dailyHealthData: { findFirst: findLatestHealthDate } },
}));

import { recordExperimentalGlycogenStateShadow } from "@/modules/model-episodes/experimental-glycogen-state-shadow.service";

describe("experimental glycogen shadow profile scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findLatestHealthDate.mockResolvedValue(null);
  });

  it("limits the latest durable date lookup to the requested profile", async () => {
    await recordExperimentalGlycogenStateShadow({ profileId: 23, date: "2026-10-01" });

    expect(findLatestHealthDate).toHaveBeenCalledWith({
      where: { profileId: 23, date: { gte: "2026-10-01" } },
      orderBy: { date: "desc" },
      select: { date: true },
    });
  });
});
