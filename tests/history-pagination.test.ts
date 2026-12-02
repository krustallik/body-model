import { describe, expect, it } from "vitest";
import { historyDateKeyPage } from "@/modules/days/history-pagination";
import { HistoryPageQuerySchema } from "@/modules/days/history-page.schema";

describe("history date-key paging", () => {
  it("pages the unique union of health and training-only dates newest first", () => {
    expect(historyDateKeyPage({
      healthDateKeys: ["2026-05-01", "2026-04-29", "2026-04-28"],
      trainingDateKeys: ["2026-05-01", "2026-04-30", "2026-04-28"],
      requestedPage: 1,
      pageSize: 2,
    })).toEqual({
      dateKeys: ["2026-05-01", "2026-04-30"],
      page: 1,
      pageCount: 2,
      totalDateKeys: 4,
      hasPrevious: false,
      hasNext: true,
    });
    expect(historyDateKeyPage({
      healthDateKeys: ["2026-05-01", "2026-04-29", "2026-04-28"],
      trainingDateKeys: ["2026-05-01", "2026-04-30", "2026-04-28"],
      requestedPage: 2,
      pageSize: 2,
    }).dateKeys).toEqual(["2026-04-29", "2026-04-28"]);
  });

  it("normalizes out-of-range and empty pages", () => {
    expect(historyDateKeyPage({ healthDateKeys: ["2026-01-01"], trainingDateKeys: [], requestedPage: 100 }).page).toBe(1);
    expect(historyDateKeyPage({ healthDateKeys: [], trainingDateKeys: [], requestedPage: 100 })).toMatchObject({
      dateKeys: [], page: 1, pageCount: 0, totalDateKeys: 0, hasPrevious: false, hasNext: false,
    });
  });

  it("validates range and page query values", () => {
    expect(HistoryPageQuerySchema.safeParse({ to: "2026-04-30", page: "2" }).success).toBe(true);
    expect(HistoryPageQuerySchema.safeParse({ from: "2026-05-01", to: "2026-04-30", page: "2" }).success).toBe(false);
    expect(HistoryPageQuerySchema.safeParse({ to: "2026-04-30", page: "0" }).success).toBe(false);
    expect(HistoryPageQuerySchema.safeParse({ to: "2026-04-30", page: "1000001" }).success).toBe(false);
    expect(HistoryPageQuerySchema.safeParse({ to: "2026-04-30", profileId: "2" }).success).toBe(false);
  });
});
