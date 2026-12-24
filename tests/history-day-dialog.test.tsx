/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/i18n/i18n-provider", () => ({ useI18n: () => ({ locale: "uk", intlLocale: "uk-UA" }) }));
vi.mock("@/components/dashboard/dashboard-date-picker", () => ({ DashboardDatePicker: () => null }));

import { HistoryDayDialog, type HistoryMetricFieldDef } from "@/app/history/history-day-dialog";

const fields: HistoryMetricFieldDef[] = (["weightKg", "caloriesKcal", "proteinG", "fatG", "carbsG"] as const).map((key) => ({ key, label: key, shortLabel: key }));
const empty = { weightKg: null, caloriesKcal: null, proteinG: null, fatG: null, carbsG: null };
let sent: Array<Record<string, unknown>>;

function open(day: Record<string, unknown> | null) {
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo, init?: RequestInit) => {
    if (init?.method) { sent.push(JSON.parse(String(init.body))); return Response.json({ day: { date: "2026-12-20" } }); }
    return Response.json({ days: day ? [{ date: "2026-12-20", ...empty, ...day }] : [] });
  }));
  render(<HistoryDayDialog initialDate="2026-12-20" fields={fields} allFields={fields} showTrainingEntry={false}
    localizedMetricLabel={(key) => key} readResponseError={async () => "помилка"} onClose={() => undefined} onSaved={() => undefined} />);
}

beforeEach(() => { HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; }; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("HistoryDayDialog food", () => {
  it("sends a person to the diary instead of taking food as phone data", async () => {
    const user = userEvent.setup();
    open({ weightKg: 80 });
    const link = await screen.findByRole("link", { name: "відкрити цей день" });
    expect(link.getAttribute("href")).toBe("/calorie-diary?date=2026-12-20");
    expect(screen.queryByLabelText("caloriesKcal")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Зберегти день" }));
    await waitFor(() => expect(sent).toEqual([{ weightKg: "80" }]));
  });

  it("still lets phone food be corrected", async () => {
    const user = userEvent.setup();
    open({ weightKg: 80, caloriesKcal: 2100, proteinG: 120, fatG: 70, carbsG: 240 });
    const calories = await screen.findByLabelText("caloriesKcal");
    expect(screen.queryByRole("link", { name: "відкрити цей день" })).toBeNull();
    await user.clear(calories);
    await user.type(calories, "2000");
    await user.click(screen.getByRole("button", { name: "Зберегти день" }));
    await waitFor(() => expect(sent[0]).toMatchObject({ caloriesKcal: "2000", proteinG: "120" }));
  });
});
