import { afterEach, describe, expect, it, vi } from "vitest";
import { isTemplateActivity, loadHabitActivity, sameActivity } from "@/modules/model-goal-planning/goal-habits";
import { DEFAULT_PLAN } from "@/modules/planning-scenario/planning-scenario";

const plan = { ...DEFAULT_PLAN, averageStepsPerDay: 6_900, strengthTrainingMinutes: 87, plannedWork: true };
const respond = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));

afterEach(() => vi.unstubAllGlobals());

describe("goal habits", () => {
  it("takes the movement, training and work of the recent weeks, without the food", async () => {
    respond({ status: "ok", plan, eligibleDays: 14, windowDays: 15 });
    const activity = await loadHabitActivity(new AbortController().signal);
    expect(activity).toMatchObject({ averageStepsPerDay: 6_900, strengthTrainingMinutes: 87, plannedWork: true });
    expect(activity).not.toHaveProperty("caloriesKcal");
    expect(sameActivity(activity!, plan)).toBe(true);
  });

  it("gives nothing when there are too few days or the request fails", async () => {
    respond({ status: "insufficient", eligibleDays: 3, windowDays: 60 });
    expect(await loadHabitActivity(new AbortController().signal)).toBeNull();
    respond({ error: "no_active_episode" }, 404);
    expect(await loadHabitActivity(new AbortController().signal)).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await loadHabitActivity(new AbortController().signal)).toBeNull();
  });

  it("knows the general template from a plan somebody chose", () => {
    expect(isTemplateActivity(DEFAULT_PLAN)).toBe(true);
    expect(isTemplateActivity(plan)).toBe(false);
  });
});
