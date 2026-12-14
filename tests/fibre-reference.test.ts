import { describe, expect, it } from "vitest";
import { ageInYears, fibreReferenceV1, FIBRE_REFERENCE_VERSION } from "@/modules/calorie-diary/fibre-reference";

const TODAY = "2026-12-14";
const norm = (sex: "male" | "female" | null, dateOfBirth: string | null) => fibreReferenceV1({ sex, dateOfBirth, today: TODAY })?.grams ?? null;

describe("ageInYears", () => {
  it("counts completed years and moves up on the birthday", () => {
    expect(ageInYears("1990-12-14", TODAY)).toBe(36);
    expect(ageInYears("1990-12-15", TODAY)).toBe(35);
    expect(ageInYears("2026-12-14", TODAY)).toBe(0);
  });
  it("rejects an unreadable, future or implausible birth date", () => {
    expect(ageInYears("not-a-date", TODAY)).toBeNull();
    expect(ageInYears("2027-01-01", TODAY)).toBeNull();
    expect(ageInYears("1800-01-01", TODAY)).toBeNull();
  });
});

describe("fibre-intake-reference-v1 (IOM adequate intake)", () => {
  it("has no norm for an infant under one year, or without a birth date", () => {
    expect(norm("male", "2026-06-01")).toBeNull();
    expect(norm("female", "2025-12-15")).toBeNull();
    expect(norm("male", null)).toBeNull();
  });
  it("gives the same value to both sexes up to age eight", () => {
    expect(norm("male", "2025-12-14")).toBe(19);
    expect(norm("female", "2023-12-15")).toBe(19);
    expect(norm("male", "2022-12-14")).toBe(25);
    expect(norm("female", "2018-12-15")).toBe(25);
  });
  it("needs a sex from age nine and not before", () => {
    expect(norm(null, "2020-01-01")).toBe(25);
    expect(norm(null, "2017-12-14")).toBeNull();
    expect(norm(null, "1990-01-01")).toBeNull();
  });
  it("switches at every band boundary, per sex", () => {
    const born = (age: number) => `${2026 - age}-12-14`;
    const table: Array<[number, number, number]> = [
      [1, 19, 19], [3, 19, 19], [4, 25, 25], [8, 25, 25], [9, 31, 26], [13, 31, 26], [14, 38, 26], [18, 38, 26],
      [19, 38, 25], [50, 38, 25], [51, 30, 21], [90, 30, 21],
    ];
    for (const [age, male, female] of table) {
      expect(norm("male", born(age)), `male ${age}`).toBe(male);
      expect(norm("female", born(age)), `female ${age}`).toBe(female);
    }
  });
  it("changes band on the birthday, not before", () => {
    expect(norm("male", "2017-12-15")).toBe(25); // 8 until tomorrow
    expect(norm("male", "2017-12-14")).toBe(31); // turned 9 today
  });
  it("names its version and the age it used", () => {
    expect(fibreReferenceV1({ sex: "female", dateOfBirth: "1990-01-01", today: TODAY })).toEqual({
      version: FIBRE_REFERENCE_VERSION, grams: 25, ageYears: 36,
    });
  });
});
