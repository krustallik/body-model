/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ForecastResult } from "@/modules/model-forecast/forecast.types";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ComposedChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Line: (props: Record<string, unknown>) => <div data-line={String(props.dataKey)} data-connect-nulls={String(props.connectNulls ?? false)} />,
  Area: () => null,
  CartesianGrid: () => null,
  XAxis: () => null,
  YAxis: () => null,
  Tooltip: () => null,
  ReferenceLine: () => null,
  ReferenceDot: () => null,
}));

import { ForecastChart } from "@/app/forecast/forecast-chart";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function box(value: number) {
  return { mean: value, p05: value - 2, p25: value - 1, median: value, p75: value + 1, p95: value + 2 };
}

function day(date: string, weight: number, fat: number) {
  return {
    date, physiologicalBodyWeightKg: box(weight), fatMassKg: box(fat), leanTissueKg: box(45), glycogenKg: box(0.5), glycogenWaterKg: box(1.5),
    glycogenAssociatedMassKg: box(2), extracellularFluidDeviationLiters: box(0), adaptiveThermogenesisKcalPerDay: box(-30),
    dynamicRmrKcalPerDay: box(1750), tdeeKcalPerDay: box(2450), energyIntakeKcal: box(2050), netActivityKcalPerDay: box(700),
  };
}

const result = {
  status: "ok", forecastVersion: "bodycast-forecast-v1", horizonDays: 2,
  dates: [day("2026-12-12", 80, 16), day("2026-12-13", 79.9, 15.9)],
} as unknown as ForecastResult;

describe("forecast chart gaps", () => {
  it.each(["physiologicalBodyWeightKg", "fatMassKg"] as const)("connects measured points across missing days for %s", (metric) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    const { container } = render(<ForecastChart result={result} metric={metric} history={[]} observedWeights={[
      { date: "2026-11-29", weightKg: 80, bodyFatPercent: 20 }, { date: "2026-12-02", weightKg: 79.8, bodyFatPercent: 20 },
    ]} locale="uk" />);
    const key = metric === "fatMassKg" ? "measuredFatMassKg" : "measuredWeightKg";
    expect(container.querySelector(`[data-line="${key}"]`)?.getAttribute("data-connect-nulls")).toBe("true");
    expect(container.querySelector(`[data-line="futureMedianKg"]`)?.getAttribute("data-connect-nulls")).toBe("false");
  });
});
