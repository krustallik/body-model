import { describe, expect, it, vi } from "vitest";
import { getModelPrerequisites } from "@/modules/model-episodes/model-prerequisites";

function client(profile: unknown, weighIns: number) {
  const findUnique = vi.fn().mockResolvedValue(profile);
  const count = vi.fn().mockResolvedValue(weighIns);
  return { client: { profile: { findUnique }, dailyHealthData: { count } } as never, findUnique, count };
}

describe("model prerequisites", () => {
  it("reports every missing profile field and no weigh-ins", async () => {
    const { client: c, count } = client({ sex: null, dateOfBirth: null, heightCm: null }, 0);
    expect(await getModelPrerequisites(7, c)).toEqual({ missingProfileFields: ["sex", "dateOfBirth", "heightCm"], weighInCount: 0 });
    expect(count).toHaveBeenCalledWith({ where: { profileId: 7, weightKg: { gt: 0 } } });
  });

  it("is satisfied by a complete profile and one weigh-in", async () => {
    const { client: c } = client({ sex: "male", dateOfBirth: new Date("1990-01-01"), heightCm: 180 }, 1);
    expect(await getModelPrerequisites(7, c)).toEqual({ missingProfileFields: [], weighInCount: 1 });
  });

  it("treats a missing profile row as all fields missing", async () => {
    const { client: c } = client(null, 3);
    expect((await getModelPrerequisites(7, c)).missingProfileFields).toHaveLength(3);
  });
});
