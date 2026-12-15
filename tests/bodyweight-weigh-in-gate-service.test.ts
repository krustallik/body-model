import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  listWeighInDates: vi.fn(),
}));

vi.mock("@/modules/training/training.service", () => ({
  trainingService: { getSession: mocks.getSession },
}));
vi.mock("@/modules/training/bodyweight-weigh-in.repository", () => ({
  bodyweightWeighInRepository: { listWeighInDates: mocks.listWeighInDates },
}));

import { getBodyweightWeighInStatus } from "@/modules/training/bodyweight-weigh-in-gate.service";
import { RESISTANCE, SESSION_STATUS } from "@/modules/training/training.constants";

function session(overrides: Record<string, unknown> = {}) {
  return {
    status: SESSION_STATUS.COMPLETED,
    trainingLocalDate: "2026-12-15",
    accountingTimeZone: "Europe/Kyiv",
    webStartedAt: null,
    exercises: [{ resistanceType: RESISTANCE.BODYWEIGHT, sets: [{ id: 1 }] }],
    ...overrides,
  };
}

describe("getBodyweightWeighInStatus", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.listWeighInDates.mockReset();
    mocks.listWeighInDates.mockResolvedValue([]);
  });

  it("returns null when the session does not exist for this profile", async () => {
    mocks.getSession.mockResolvedValue(null);
    await expect(getBodyweightWeighInStatus(9, 42)).resolves.toBeNull();
    expect(mocks.getSession).toHaveBeenCalledWith(9, 42, { readOnly: true });
  });

  it("does not gate a session that is neither active nor completed", async () => {
    mocks.getSession.mockResolvedValue(session({ status: SESSION_STATUS.CANCELLED }));
    await expect(getBodyweightWeighInStatus(9, 42)).resolves.toEqual({ bodyweightWeighInCurrent: true });
    expect(mocks.listWeighInDates).not.toHaveBeenCalled();
  });

  it("is current when the session has no bodyweight sets", async () => {
    mocks.getSession.mockResolvedValue(session({
      exercises: [{ resistanceType: RESISTANCE.EXTERNAL_WEIGHT, sets: [{ id: 1 }] }],
    }));
    await expect(getBodyweightWeighInStatus(9, 42)).resolves.toEqual({ bodyweightWeighInCurrent: true });
    expect(mocks.listWeighInDates).not.toHaveBeenCalled();
  });

  it("is current when a weigh-in falls inside the 14-day window", async () => {
    mocks.getSession.mockResolvedValue(session());
    mocks.listWeighInDates.mockResolvedValue(["2026-12-10"]);
    await expect(getBodyweightWeighInStatus(9, 42)).resolves.toEqual({ bodyweightWeighInCurrent: true });
    expect(mocks.listWeighInDates).toHaveBeenCalledWith(42, "2026-12-01", "2026-12-29");
  });

  it("hides bodyweight figures when there is no weigh-in within the window", async () => {
    mocks.getSession.mockResolvedValue(session());
    mocks.listWeighInDates.mockResolvedValue([]);
    await expect(getBodyweightWeighInStatus(9, 42)).resolves.toEqual({ bodyweightWeighInCurrent: false });
  });

  it("falls back to the default time zone and the start instant when the local date is missing", async () => {
    mocks.getSession.mockResolvedValue(session({
      trainingLocalDate: null,
      accountingTimeZone: "Not/AZone",
      webStartedAt: new Date("2026-12-15T10:00:00Z"),
    }));
    mocks.listWeighInDates.mockResolvedValue(["2026-12-15"]);
    await expect(getBodyweightWeighInStatus(9, 42)).resolves.toEqual({ bodyweightWeighInCurrent: true });
    expect(mocks.listWeighInDates).toHaveBeenCalledWith(42, "2026-12-01", "2026-12-29");
  });

  it("uses the current time when neither a local date nor a start instant exists", async () => {
    mocks.getSession.mockResolvedValue(session({ trainingLocalDate: null, webStartedAt: null }));
    mocks.listWeighInDates.mockResolvedValue([]);
    const result = await getBodyweightWeighInStatus(9, 42);
    expect(result).toEqual({ bodyweightWeighInCurrent: false });
    expect(mocks.listWeighInDates).toHaveBeenCalledTimes(1);
  });
});
