import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSignedInPage: vi.fn(),
}));

vi.mock("@/modules/auth/page-guard", () => ({ requireSignedInPage: mocks.requireSignedInPage }));

import BodyMapLayout from "@/app/body-map/layout";
import CalorieDiaryLayout from "@/app/calorie-diary/layout";
import DashboardLayout from "@/app/dashboard/layout";
import DevLayout from "@/app/dev/layout";
import DiagnosticsLayout from "@/app/diagnostics/layout";
import ForecastLayout from "@/app/forecast/layout";
import GoalLayout from "@/app/goal/layout";
import HistoryLayout from "@/app/history/layout";
import TrainerLayout from "@/app/trainer/layout";
import TrainingLayout from "@/app/training/layout";

const layouts = [
  ["body-map", BodyMapLayout],
  ["calorie-diary", CalorieDiaryLayout],
  ["dashboard", DashboardLayout],
  ["dev", DevLayout],
  ["diagnostics", DiagnosticsLayout],
  ["forecast", ForecastLayout],
  ["goal", GoalLayout],
  ["history", HistoryLayout],
  ["trainer", TrainerLayout],
  ["training", TrainingLayout],
] as const;

describe.each(layouts)("%s layout", (_name, Layout) => {
  beforeEach(() => {
    mocks.requireSignedInPage.mockReset();
    mocks.requireSignedInPage.mockResolvedValue(null);
  });

  it("validates the session before it renders the page", async () => {
    const children = "page content";
    const rendered = await Layout({ children });

    expect(mocks.requireSignedInPage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(rendered)).toContain(children);
  });

  it("renders nothing when the visitor is sent to /login", async () => {
    mocks.requireSignedInPage.mockRejectedValue(new Error("NEXT_REDIRECT:/login"));

    await expect(Layout({ children: "page content" })).rejects.toThrow("NEXT_REDIRECT:/login");
  });
});
