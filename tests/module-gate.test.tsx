/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEALTH_SYNC_PREFERENCE_DEFAULTS, type HealthSyncPreferences } from "@/modules/profile/profile.preferences";

const state = vi.hoisted(() => ({ preferences: {} as object, loaded: true }));
vi.mock("@/components/use-health-sync-preferences", () => ({ useHealthSyncPreferences: () => state }));
vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "uk" }) }));
vi.mock("@/components/app-nav", () => ({ AppNav: () => <nav /> }));

import { ModuleGate } from "@/components/module-gate";

function show(tab: Parameters<typeof ModuleGate>[0]["tab"], switches: Partial<HealthSyncPreferences>, loaded = true) {
  Object.assign(state, { preferences: { ...HEALTH_SYNC_PREFERENCE_DEFAULTS, ...switches }, loaded });
  render(<ModuleGate tab={tab}><p>вміст</p></ModuleGate>);
}

afterEach(cleanup);

describe("ModuleGate", () => {
  it.each([
    ["calorieDiary", { nutritionTracking: false }, "Розділ «Харчування» вимкнено", "увімкніть «Харчування»"],
    ["training", { trainingTracking: false }, "Розділ «Тренування» вимкнено", "увімкніть «Тренування»"],
    ["bodyMap", { trainingTracking: false }, "Розділ «Карта тіла» вимкнено", "увімкніть «Тренування»"],
    ["goal", { weightTracking: false }, "Розділ «Ціль» вимкнено", "увімкніть «Вага»"],
  ] as const)("explains that %s is off and where to switch it on", (tab, switches, title, advice) => {
    show(tab, switches);
    expect(screen.getByRole("heading").textContent).toBe(title);
    expect(document.body.textContent).toContain(advice);
    expect(screen.queryByText("вміст")).toBeNull();
    expect(screen.getByRole("link").getAttribute("href")).toBe("/settings/profile");
  });

  it("shows the page when the module is on, and while the switches are still loading", () => {
    show("goal", {});
    expect(screen.getByText("вміст")).toBeTruthy();
    cleanup();
    show("goal", { weightTracking: false }, false);
    expect(screen.getByText("вміст")).toBeTruthy();
  });
});
