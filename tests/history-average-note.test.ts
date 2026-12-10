import { describe, expect, it } from "vitest";
import { meanOfPresent, todayAgainstAverageNote } from "@/app/history/history-charts";

describe("meanOfPresent", () => {
  it("averages only the present finite values", () => {
    expect(meanOfPresent([7, 8, null, undefined, 9, Number.NaN])).toBe(8);
  });

  it("returns null when the period has no values, so no average is invented", () => {
    expect(meanOfPresent([null, undefined])).toBeNull();
    expect(meanOfPresent([])).toBeNull();
  });
});

describe("todayAgainstAverageNote", () => {
  it("returns null without a period average", () => {
    expect(todayAgainstAverageNote({ todayValue: 8, average: null, unit: "год", uk: true })).toBeNull();
  });

  it("says there is no value yet when today is missing", () => {
    expect(todayAgainstAverageNote({ todayValue: null, average: 8, unit: "год", uk: true }))
      .toBe("Сьогодні даних ще немає · середнє за період 8 год");
  });

  it("reports sleep above the average in Ukrainian", () => {
    expect(todayAgainstAverageNote({ todayValue: 8.5, average: 8, unit: "год", uk: true }))
      .toBe("Сьогодні 8,5 год · на 0,5 год більше за середнє 8 год");
  });

  it("reports sleep below the average in English", () => {
    expect(todayAgainstAverageNote({ todayValue: 7, average: 8, unit: "h", uk: false }))
      .toBe("Today 7 h · 1 h below the period average of 8 h");
  });

  it("calls a value within rounding of the average typical", () => {
    expect(todayAgainstAverageNote({ todayValue: 8.02, average: 8, unit: "bpm", uk: true }))
      .toBe("Сьогодні 8 bpm · як зазвичай (середнє 8 bpm)");
  });
});
