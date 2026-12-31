import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ principal: vi.fn(), set: vi.fn(), list: vi.fn() }));
vi.mock("@/modules/auth/access", () => ({
  getSessionPrincipal: mocks.principal,
  isTrustedOrigin: () => true,
  originRejected: () => Response.json({ error: "origin_not_allowed" }, { status: 403 }),
}));
vi.mock("@/modules/calorie-diary/intake-mark.repository", () => ({ intakeMarkRepository: {} }));
vi.mock("@/modules/calorie-diary/intake-mark.service", async (original) => ({
  ...await original<typeof import("@/modules/calorie-diary/intake-mark.service")>(),
  intakeMarkService: { set: mocks.set, daysWithoutFood: mocks.list },
}));

import { GET, PUT } from "@/app/api/v1/calorie-diary/intake-mark/route";
import { IntakeMarkDateError, IntakeMarkService } from "@/modules/calorie-diary/intake-mark.service";
import { buildSimulationDays } from "@/modules/model-episodes/simulation-input-builder";
import { readIntakeMarksV1 } from "@/modules/nutrition-source/intake-mark-reader-v1";
import type { IntakeMarkLevel } from "@/modules/nutrition-source/intake-mark";

const TODAY = "2041-03-10";

function service(input: { first?: string | null; food?: string[]; level?: IntakeMarkLevel | null } = {}) {
  const repository = {
    level: vi.fn().mockResolvedValue(input.level ?? null),
    marks: vi.fn().mockResolvedValue([{ date: "2041-03-08", level: "more" }]),
    foodDates: vi.fn().mockResolvedValue(new Set(input.food ?? [])),
    firstFoodDate: vi.fn().mockResolvedValue(input.first === undefined ? "2041-03-05" : input.first),
    save: vi.fn().mockResolvedValue(undefined),
  };
  return { repository, service: new IntakeMarkService(repository, () => TODAY) };
}

describe("intake note of a day without food", () => {
  it("lists finished days without food since the first recorded one, newest first", async () => {
    const fixture = service({ food: ["2041-03-07"] });
    expect(await fixture.service.daysWithoutFood(7)).toEqual([
      { date: "2041-03-09", level: null }, { date: "2041-03-08", level: "more" }, { date: "2041-03-06", level: null },
    ]);
    expect(fixture.repository.foodDates).toHaveBeenCalledWith(7, "2041-02-10", "2041-03-09");
    expect(await service({ first: null }).service.daysWithoutFood(7)).toEqual([]);
    expect(await service({ first: "2040-01-01" }).service.daysWithoutFood(7)).toHaveLength(28);
  });

  it("writes only a note that changes something", async () => {
    for (const [current, next, writes] of [
      [null, "usual", 0], [null, "more", 1], ["more", "more", 0], ["more", "usual", 1],
    ] as const) {
      const fixture = service({ level: current });
      await fixture.service.set(7, { date: TODAY, level: next });
      expect(fixture.repository.save).toHaveBeenCalledTimes(writes);
      if (writes) expect(fixture.repository.save).toHaveBeenCalledWith(7, TODAY, next);
    }
  });

  it("refuses a note for a day that has not come yet", async () => {
    const fixture = service();
    await expect(fixture.service.set(7, { date: "2041-03-11", level: "less" })).rejects.toBeInstanceOf(IntakeMarkDateError);
    expect(fixture.repository.save).not.toHaveBeenCalled();
  });

  it("reads the notes of one profile and period and skips unknown levels", async () => {
    const findMany = vi.fn().mockResolvedValue([{ date: "2041-03-02", level: "less" }, { date: "2041-03-03", level: "huge" }]);
    expect(await readIntakeMarksV1({ intakeMark: { findMany } }, 7, "2041-03-01", TODAY)).toEqual([{ date: "2041-03-02", level: "less" }]);
    expect(findMany.mock.calls[0]![0]).toMatchObject({ where: { profileId: 7, date: { gte: "2041-03-01", lte: TODAY } } });
    expect(await readIntakeMarksV1({}, 7, "2041-03-01", TODAY)).toEqual([]);
  });

  it("puts the note on its model day", () => {
    const days = buildSimulationDays({
      from: "2041-03-01",
      to: "2041-03-02",
      timeZone: "Europe/Bratislava",
      sources: { days: [], snapshots: [], workIntervals: [], intakeMarks: [{ date: "2041-03-02", level: "much-more" }] },
      baselineNutritionFallback: { caloriesKcal: 2_000, proteinG: 100, fatG: 70, carbsG: 230 },
    });
    expect(days.map((day) => day.sourceQuality.intakeMark)).toEqual([undefined, "much-more"]);
  });
});

describe("PUT intake note", () => {
  const request = (body: unknown) => new Request("https://bodycast.test/api/v1/calorie-diary/intake-mark", {
    method: "PUT", headers: { origin: "https://bodycast.test", "content-type": "application/json" }, body: JSON.stringify(body),
  });

  beforeEach(() => {
    mocks.principal.mockReset().mockResolvedValue({ profileId: 31, userId: "u31", method: "session" });
    mocks.set.mockReset().mockResolvedValue({ level: "more" });
  });

  it("authenticates first and writes only the signed-in profile", async () => {
    mocks.principal.mockResolvedValueOnce(null);
    expect((await PUT(request({}))).status).toBe(401);
    expect((await PUT(request({ date: "2041-03-02", level: "more", profileId: 1 }))).status).toBe(400);
    expect(mocks.set).not.toHaveBeenCalled();
    expect((await PUT(request({ date: "2041-03-02", level: "more" }))).status).toBe(200);
    expect(mocks.set).toHaveBeenCalledWith(31, { date: "2041-03-02", level: "more" });
  });

  it("lists only the signed-in profile's days", async () => {
    mocks.list.mockResolvedValue([{ date: "2041-03-02", level: null }]);
    mocks.principal.mockResolvedValueOnce(null);
    const read = () => GET(new Request("https://bodycast.test/api/v1/calorie-diary/intake-mark?profileId=1"));
    expect((await read()).status).toBe(401);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(await (await read()).json()).toEqual({ days: [{ date: "2041-03-02", level: null }] });
    expect(mocks.list).toHaveBeenCalledWith(31);
  });

  it("rejects an unknown level and a future day", async () => {
    expect((await PUT(request({ date: "2041-03-02", level: "huge" }))).status).toBe(400);
    mocks.set.mockRejectedValueOnce(new IntakeMarkDateError("future"));
    expect((await PUT(request({ date: "2041-03-02", level: "less" }))).status).toBe(422);
  });
});
