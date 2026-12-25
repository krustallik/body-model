import { describe, expect, it } from "vitest";
import { summarizeModelStatus } from "@/app/diagnostics/model-status";
import type { DiagnosticsDto } from "@/modules/model-diagnostics/model-diagnostics.types";

function dto(overrides: {
  allowed?: boolean;
  reasons?: string[];
  accepted?: boolean;
  modeledDayCount?: number;
  gaps?: DiagnosticsDto["recovery"]["gaps"];
} = {}): DiagnosticsDto {
  return {
    dataContinuity: { modeledDayCount: overrides.modeledDayCount ?? 40 },
    personalization: { accepted: overrides.accepted ?? true },
    recovery: { gaps: overrides.gaps ?? [] },
    forecastReadiness: {
      level: overrides.allowed === false ? "blocked" : "good",
      allowed: overrides.allowed ?? true,
      initialStateSource: "deterministic",
      reasons: overrides.reasons ?? [],
    },
  } as unknown as DiagnosticsDto;
}

const run = (data: DiagnosticsDto, needsRecalculation = false, uk = true) => summarizeModelStatus({
  data, needsRecalculation, uk, formatDate: (value) => value,
});

describe("model readiness summary", () => {
  it("says the model is ready when nothing is wrong", () => {
    const status = run(dto());
    expect(status).toMatchObject({ level: "ready", title: "Модель готова", forecast: "Прогноз доступний", problems: [], fixes: [], note: null });
  });

  it("keeps the forecast available but explains typical values when tuning is not accepted", () => {
    const status = run(dto({ accepted: false }));
    expect(status.level).toBe("ready");
    expect(status.problems).toEqual([]);
    expect(status.note).toContain("типовими значеннями");
  });

  it("marks a rough recovery as ready with limits and lists the gap", () => {
    const status = run(dto({
      reasons: ["degraded-recovery"],
      gaps: [{ startDate: "2026-11-17", endDate: "2026-11-19", durationDays: 3, missingFields: ["caloriesKcal", "proteinG"], open: true }],
    }));
    expect(status.level).toBe("limited");
    expect(status.forecast).toBe("Прогноз доступний");
    expect(status.problems).toContain("Пропуск 2026-11-17 — 2026-11-19 (3 дн.): бракує калорій, білків.");
  });

  it("asks for a refresh when entries are newer than the last calculation", () => {
    const status = run(dto(), true);
    expect(status.level).toBe("limited");
    expect(status.fixes[0]).toContain("Оновити пораховану історію");
  });

  it("blocks the forecast with the missing fields and a fix when recovery waits for observations", () => {
    const status = run(dto({
      allowed: false,
      reasons: ["recovery-awaiting-observations"],
      gaps: [{ startDate: "2026-11-17", endDate: "2026-11-17", durationDays: 1, missingFields: ["carbsG"], open: true }],
    }));
    expect(status).toMatchObject({ level: "blocked", title: "Модель не готова", forecast: "Прогноз недоступний" });
    expect(status.problems[0]).toContain("замало нових зважувань");
    expect(status.problems[1]).toBe("Пропуск 2026-11-17 (1 дн.): бракує вуглеводів.");
    expect(status.fixes[0]).toContain("Історії");
  });

  it("does not list a gap that a later InBody report has closed", () => {
    const status = run(dto({
      allowed: false,
      reasons: ["recovery-degenerate"],
      gaps: [
        { startDate: "2026-11-01", endDate: "2026-11-09", durationDays: 9, missingFields: ["caloriesKcal"], open: false },
        { startDate: "2026-11-17", endDate: "2026-11-25", durationDays: 9, missingFields: ["caloriesKcal"], open: true },
      ],
    }));
    expect(status.problems).toEqual([
      "Стан після пропуску не вдалося відновити надійно.",
      "Пропуск 2026-11-17 — 2026-11-25 (9 дн.): бракує калорій.",
    ]);
  });

  it("does not promise a forecast while the profile still waits for the new model version", () => {
    const status = run(dto({ allowed: false, reasons: ["forecast-version-pending"] }));
    expect(status).toMatchObject({ level: "limited", forecast: "Прогноз недоступний" });
    expect(status.problems[0]).toContain("після наступного перерахунку");
    expect(status.fixes[0]).toContain("Оновити пораховану історію");
  });

  it("distinguishes no modeled days from an outdated estimate", () => {
    expect(run(dto({ allowed: false, reasons: ["current-state-unavailable"], modeledDayCount: 0 })).problems[0])
      .toBe("Модель ще не порахувала жодного дня.");
    expect(run(dto({ allowed: false, reasons: ["current-state-unavailable"] }), true).problems[0])
      .toBe("Поточну оцінку не оновлено після останніх записів.");
  });

  it("says exactly what a first model still needs when there is no model", () => {
    const missing = summarizeModelStatus({
      data: dto({ allowed: false, reasons: ["current-state-unavailable"], modeledDayCount: 0 }),
      needsRecalculation: false, uk: true, formatDate: (value) => value,
      noModel: { missingProfileFields: ["sex", "heightCm"], weighInCount: 0 },
    });
    expect(missing).toMatchObject({ level: "blocked", title: "Модель ще не створена", forecast: "Прогноз недоступний" });
    expect(missing.problems).toEqual(["У профілі бракує: стать, зріст.", "Немає жодного зважування."]);
    expect(missing.fixes[0]).toContain("Запустити модель");
    expect(missing.note).toContain("загальними формулами");

    const ready = summarizeModelStatus({
      data: dto({ allowed: false, reasons: ["current-state-unavailable"], modeledDayCount: 0 }),
      needsRecalculation: false, uk: true, formatDate: (value) => value,
      noModel: { missingProfileFields: [], weighInCount: 1 },
    });
    expect(ready.problems).toEqual(["Модель ще не створена."]);
    expect(ready.fixes).toEqual(["Натисніть «Запустити модель»."]);
  });

  it("keeps English copy", () => {
    expect(run(dto({ allowed: false, reasons: ["recovery-degenerate"] }), false, false))
      .toMatchObject({ title: "The model is not ready", forecast: "Forecast unavailable" });
  });
});
