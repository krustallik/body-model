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
  reportData: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProfileBodyCompositionReference", () => {
  it("loads profile references and labels direct and derived values", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ measurements: [measurement] })));
    render(<ProfileBodyCompositionReference locale="uk" profile={null} />);

    expect(await screen.findByText("Збережені вимірювання")).toBeTruthy();
    expect(screen.getByText("Вага · зі звіту")).toBeTruthy();
    expect(screen.getByText("Відсоток жиру · зі звіту")).toBeTruthy();
    expect(screen.queryByText(/невизначеність кількісно не встановлена/)).toBeNull();
    expect(screen.getByText("17,13 kg")).toBeTruthy();
    expect(screen.getByText("63,27 kg")).toBeTruthy();
  });

  it("saves the report header and legacy core values with an empty report payload", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ measurement: { ...measurement, measuredOn: "2026-12-03", weightKg: 80, bodyFatPercent: 20 } }, { status: 201 });
      return Response.json({ measurements: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="en" profile={null} />);

    fireEvent.change(await screen.findByLabelText("Measurement date *"), { target: { value: "2026-12-03" } });
    await user.clear(screen.getByLabelText("Device model *"));
    await user.type(screen.getByLabelText("Device model *"), "InBody 580");
    await user.type(screen.getByLabelText(/Report weight/), "80");
    await user.type(screen.getByLabelText(/Report body-fat percentage/), "20");
    await user.click(screen.getByRole("button", { name: "Save InBody report" }));

    expect((await screen.findByRole("status")).textContent).toContain("InBody report saved.");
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
      reportData: null,
    });
    expect(screen.getByText("16 kg")).toBeTruthy();
    expect(screen.getByText("64 kg")).toBeTruthy();
  });

  it("submits grouped report fields while keeping derived water values out of the input payload", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ measurement: {
        ...measurement,
        measuredOn: "2026-12-03",
        weightKg: 80,
        bodyFatPercent: 20,
        reportData: {
          reportTime: "08:30",
          demographics: { heightCm: 180, ageYears: 36, sex: "male" },
          bodyComposition: { totalBodyWaterL: 40, fatMassKg: 16, fatFreeMassKg: 64, bodyCellMassKg: 39, bmi: 24.7, proteinKg: 14, mineralsKg: 10 },
          water: { intracellularWaterL: 25, extracellularWaterL: 15, ecwToTbw: 0.375, segmentalEcwToTbw: {} },
          metrics: { smiKgPerM2: 8.2 },
        },
        schemaVersion: 2,
      } }, { status: 201 });
      return Response.json({ measurements: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="en" profile={{
      heightCm: 180, sex: "male", dateOfBirth: "1990-01-01",
    }} />);

    fireEvent.change(await screen.findByLabelText("Measurement date *"), { target: { value: "2026-12-03" } });
    await user.type(screen.getByLabelText(/Report weight/), "80");
    await user.type(screen.getByLabelText(/Report body-fat percentage/), "20");
    await user.type(screen.getByLabelText(/Report height/), "180");
    await user.type(screen.getByLabelText(/Report age/), "36");
    await user.selectOptions(screen.getByLabelText(/Report sex/), "male");
    await user.type(screen.getByLabelText(/Total body water/), "40");
    await user.type(screen.getByLabelText(/Intracellular water/), "25");
    await user.type(screen.getByLabelText(/Extracellular water/), "15");
    await user.type(screen.getByLabelText(/^Protein/), "14");
    await user.type(screen.getByLabelText(/^Total minerals/), "10");
    await user.type(screen.getByLabelText(/^Fat mass/), "16");
    await user.type(screen.getByLabelText(/^Fat-free mass/), "64");
    await user.type(screen.getByLabelText(/^BMI/), "24.7");
    await user.type(screen.getByLabelText(/Body cell mass/), "39");
    await user.type(screen.getByLabelText(/Whole-body ECW\/TBW/), "0.375");
    await user.type(screen.getByLabelText(/^SMI/), "8.2");
    expect(screen.getByText("Report values and calculations")).toBeTruthy();
    expect(screen.getByText("BMI · InBody report")).toBeTruthy();
    expect(screen.getByText("Body cell mass · InBody report")).toBeTruthy();
    expect(screen.getByText("SMI · InBody report")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save InBody report" }));

    expect(await screen.findByText("InBody report saved.")).toBeTruthy();
    const request = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    const payload = JSON.parse(String(request?.[1]?.body));
    expect(payload.reportData).toEqual({
      demographics: { heightCm: 180, ageYears: 36, sex: "male" },
      bodyComposition: { totalBodyWaterL: 40, fatMassKg: 16, fatFreeMassKg: 64, bodyCellMassKg: 39, bmi: 24.7, proteinKg: 14, mineralsKg: 10 },
      water: { intracellularWaterL: 25, extracellularWaterL: 15, ecwToTbw: 0.375, segmentalEcwToTbw: {} },
      metrics: { smiKgPerM2: 8.2 },
    });
    expect(payload.reportData.water.totalBodyWaterPercent).toBeUndefined();
    expect(payload.reportData.water.ecwToTbw).toBe(0.375);
  });

  it("locks the form during initial load and save so a newer draft cannot be discarded", async () => {
    let resolveList!: (response: Response) => void;
    let resolveCreate!: (response: Response) => void;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? new Promise<Response>((resolve) => { resolveCreate = resolve; })
      : new Promise<Response>((resolve) => { resolveList = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="en" profile={null} />);

    const dateInput = await screen.findByLabelText("Measurement date *");
    const saveButton = screen.getByRole("button", { name: "Save InBody report" });
    expect((dateInput as HTMLInputElement).disabled).toBe(true);
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);

    resolveList(Response.json({ measurements: [] }));
    await waitFor(() => expect((dateInput as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(dateInput, { target: { value: "2026-12-03" } });
    await user.type(screen.getByLabelText(/Report weight/), "80");
    await user.type(screen.getByLabelText(/Report body-fat percentage/), "20");
    await user.click(saveButton);

    expect((dateInput as HTMLInputElement).disabled).toBe(true);
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);
    resolveCreate(Response.json({ measurement: { ...measurement, measuredOn: "2026-12-03", weightKg: 80, bodyFatPercent: 20 } }, { status: 201 }));
    expect(await screen.findByText("InBody report saved.")).toBeTruthy();
    expect((dateInput as HTMLInputElement).value).toBe("");
  });

  it("explains immutable same-date conflicts without clearing or retrying", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "POST"
      ? Response.json({ error: "reference_measurement_conflict" }, { status: 409 })
      : Response.json({ measurements: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ProfileBodyCompositionReference locale="uk" profile={null} />);

    fireEvent.change(await screen.findByLabelText("Дата вимірювання *"), { target: { value: "2026-12-03" } });
    await user.type(screen.getByLabelText(/Вага зі звіту/), "80");
    await user.type(screen.getByLabelText(/Відсоток жиру зі звіту/), "20");
    await user.click(screen.getByRole("button", { name: "Зберегти звіт InBody" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Для цієї дати й приладу вже є інший запис.");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
});
