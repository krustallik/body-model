import { describe, expect, it } from "vitest";
import { countWord, daysWord, exercisesWord, workoutsWord } from "@/i18n/count-word";
import { formatCalendarDay, formatMetric, formatWithUnit, unitFractionDigits, unitLabel } from "@/modules/days/metric-format";
import { workoutTypeLabel } from "@/modules/days/workout-type-label";
import { trainingErrorText } from "@/app/training/training-error-text";

const plain = (text: string) => text.replace(/\s/g, " ");

describe("numbers, units and dates on screen", () => {
  it("writes units in the language of the page and leaves an unknown unit alone", () => {
    expect(unitLabel("bpm", true)).toBe("уд/хв");
    expect(unitLabel("bpm", false)).toBe("bpm");
    expect(unitLabel("x", true)).toBe("x");
  });

  it("rounds each unit to what the person can use", () => {
    expect(unitFractionDigits("kcal")).toBe(0);
    expect(plain(formatWithUnit(2345.4, "kcal", "uk-UA", true))).toBe("2 345 ккал");
    expect(plain(formatWithUnit(70.254, "kg", "uk-UA", true))).toBe("70,25 кг");
    expect(plain(formatWithUnit(5.15, "km/h", "en-US", false))).toBe("5.2 km/h");
  });

  it("never shows a minus in front of a rounded zero", () => {
    expect(formatMetric(-0.001, "en-US", 1)).toBe("0");
  });

  it("writes a calendar day in words and keeps text that is not a date", () => {
    expect(plain(formatCalendarDay("2026-09-17", "uk-UA"))).toBe("17 вер. 2026 р.");
    expect(plain(formatCalendarDay("2026-09-17", "en-US", "short"))).toBe("Sep 17");
    expect(formatCalendarDay("no date", "uk-UA")).toBe("no date");
  });

  it("bends Ukrainian words after a number", () => {
    const words = ["тренування", "тренування", "тренувань"] as const;
    expect([1, 3, 5, 11, 21].map((count) => countWord(count, true, words, ["workout", "workouts"]))).toEqual(["тренування", "тренування", "тренувань", "тренувань", "тренування"]);
    expect(workoutsWord(1, false)).toBe("workout");
    expect(daysWord(22, true)).toBe("дні");
    expect(exercisesWord(12, true)).toBe("вправ");
  });

  it("names a workout from the phone in Ukrainian and keeps an unknown name", () => {
    expect(workoutTypeLabel("Traditional Strength Training", true)).toBe("Силове тренування");
    expect(workoutTypeLabel("Traditional Strength Training", false)).toBe("Traditional Strength Training");
    expect(workoutTypeLabel(" Curling ", true)).toBe("Curling");
  });

  it("explains a known training error in the language of the page", () => {
    expect(trainingErrorText("program_changed", true)).not.toBe(trainingErrorText("program_changed", false));
    expect(trainingErrorText("something_new", true)).toBeNull();
  });
});
