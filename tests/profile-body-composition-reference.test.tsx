/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfileBodyCompositionReference } from "@/app/settings/profile/profile-body-composition-reference";

const measurement = {
  id: 5,
  measuredOn: "2026-12-01",
  source: "INBODY" as const,
  deviceModel: "InBody 580",
  protocolNotes: null,
  weightKg: 80.4,
  bodyFatPercent: 21.3,
  weightUncertaintyKg: null,
  bodyFatUncertaintyPercentagePoints: null,
  uncertaintyBasis: "unquantified" as const,
  enteredAt: "2026-12-05T12:00:00.000Z",
  schemaVersion: 1 as const,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProfileBodyCompositionReference", () => {
  it("loads profile references and labels direct and derived values", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ measurements: [measurement] })));
    render(<ProfileBodyCompositionReference locale="uk" />);

    expect(await screen.findByText("Збережені вимірювання")).toBeTruthy();
    expect(screen.getByText("Вага · зі звіту")).toBeTruthy();
    expect(screen.getByText("Жир · зі звіту")).toBeTruthy();
    expect(screen.getByText("Маса жиру · похідна")).toBeTruthy();
    expect(screen.getByText("Безжирова маса · похідна")).toBeTruthy();
    expect(screen.getByText(/Похибка кількісно не встановлена/)).toBeTruthy();
    expect(screen.getByText("17,13 kg")).toBeTruthy();
    expect(screen.getByText("63,27 kg")).toBeTruthy();
  });

  it("sends only report weight and body fat, plus explicit unknown uncertainty", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ measurement: { ...measurement, measuredOn: "2026-12-03", weightKg: 80, bodyFatPercent: 20 } }, { status: 201 });
      return Response.json({ measurements: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="en" />);

    fireEvent.change(await screen.findByLabelText("Measurement date *"), { target: { value: "2026-12-03" } });
    await user.clear(screen.getByLabelText("Device model *"));
    await user.type(screen.getByLabelText("Device model *"), "InBody 580");
    await user.type(screen.getByLabelText("Report weight, kg *"), "80");
    await user.type(screen.getByLabelText("Report body-fat percentage, % *"), "20");
    await user.click(screen.getByRole("button", { name: "Save measurement" }));

    expect((await screen.findByRole("status")).textContent).toContain("Measurement saved.");
    const request = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(request).toBeTruthy();
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({
      measuredOn: "2026-12-03",
      source: "INBODY",
      deviceModel: "InBody 580",
      protocolNotes: null,
      weightKg: 80,
      bodyFatPercent: 20,
      weightUncertaintyKg: null,
      bodyFatUncertaintyPercentagePoints: null,
      uncertaintyBasis: "unquantified",
    });
    expect(screen.getByText("16 kg")).toBeTruthy();
    expect(screen.getByText("64 kg")).toBeTruthy();
  });

  it("locks the form during initial load and save so a newer draft cannot be discarded", async () => {
    let resolveList!: (response: Response) => void;
    let resolveCreate!: (response: Response) => void;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? new Promise<Response>((resolve) => { resolveCreate = resolve; })
      : new Promise<Response>((resolve) => { resolveList = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="en" />);

    const dateInput = await screen.findByLabelText("Measurement date *");
    const saveButton = screen.getByRole("button", { name: "Save measurement" });
    expect((dateInput as HTMLInputElement).disabled).toBe(true);
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);

    resolveList(Response.json({ measurements: [] }));
    await waitFor(() => expect((dateInput as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(dateInput, { target: { value: "2026-12-03" } });
    await user.type(screen.getByLabelText("Report weight, kg *"), "80");
    await user.type(screen.getByLabelText("Report body-fat percentage, % *"), "20");
    await user.click(saveButton);

    expect((dateInput as HTMLInputElement).disabled).toBe(true);
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);
    resolveCreate(Response.json({ measurement: { ...measurement, measuredOn: "2026-12-03", weightKg: 80, bodyFatPercent: 20 } }, { status: 201 }));
    expect(await screen.findByText("Measurement saved.")).toBeTruthy();
    expect((dateInput as HTMLInputElement).value).toBe("");
  });

  it("explains immutable same-date conflicts without clearing or retrying", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? Response.json({ error: "reference_measurement_conflict" }, { status: 409 })
      : Response.json({ measurements: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="uk" />);

    fireEvent.change(await screen.findByLabelText("Дата вимірювання *"), { target: { value: "2026-12-03" } });
    await user.type(screen.getByLabelText("Вага зі звіту, кг *"), "80");
    await user.type(screen.getByLabelText("Відсоток жиру зі звіту, % *"), "20");
    await user.click(screen.getByRole("button", { name: "Зберегти вимірювання" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Для цієї дати й приладу вже є інший запис.");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
});
