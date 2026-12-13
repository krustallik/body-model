/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  gramsFor,
  nutrientTextOf,
  placeCaretAtEnd,
  prefillFromLastEntry,
  sanitizeAmountText,
  scaleNutrients,
  unitBasis,
  type Editor,
  type Product,
} from "@/app/calorie-diary/diary-shared";

afterEach(() => cleanup());

const oats: Product = {
  id: "usda-sr-legacy:1", name: "Oats", brand: "Brand", barcode: null, unit: "g",
  caloriesKcal: 380, proteinG: 13, fatG: 7, carbsG: 68,
  portions: [{ sortOrder: 0, label: "1 cup", amount: 80 }],
};

describe("amount field caret", () => {
  it("moves the caret to the right end of the value when the field takes focus", async () => {
    render(<input aria-label="Amount" type="text" inputMode="decimal" defaultValue="100" onFocus={(event) => placeCaretAtEnd(event.currentTarget)} />);
    const input = screen.getByLabelText("Amount") as HTMLInputElement;
    input.setSelectionRange(0, 0);
    input.focus();
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);
    // The browser places its own caret after focus; the deferred placement must still leave it at the end.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(3);
    expect(input.inputMode).toBe("decimal");
  });

  it("does not throw for an empty field", () => {
    const input = document.createElement("input");
    input.type = "text";
    document.body.appendChild(input);
    input.focus();
    expect(() => placeCaretAtEnd(input)).not.toThrow();
    expect(input.selectionStart).toBe(0);
    input.remove();
  });
});

describe("amount text", () => {
  it("keeps digits and one decimal separator and drops everything else", () => {
    expect(sanitizeAmountText("12.5")).toBe("12.5");
    expect(sanitizeAmountText("12,5")).toBe("12,5");
    expect(sanitizeAmountText("1a2 b.c-3")).toBe("12.3");
    expect(sanitizeAmountText("")).toBe("");
  });

  it("lets a pasted value with spaces and units keep only the number", () => {
    expect(sanitizeAmountText(" 150 g ")).toBe("150");
  });
});

describe("prefill from the last entry", () => {
  it("returns null for a food without a previous entry, so the default applies", () => {
    expect(prefillFromLastEntry(oats)).toBeNull();
  });

  it("starts a grams food at the grams it was last logged with", () => {
    expect(prefillFromLastEntry({ ...oats, lastEntry: { amount: 45, unit: "g", portionLabel: null, portionCount: null } }))
      .toEqual({ portion: null, amount: "45" });
  });

  it("starts a portion food at the same portion and count", () => {
    expect(prefillFromLastEntry({ ...oats, lastEntry: { amount: 120, unit: "g", portionLabel: "1 cup", portionCount: 1.5 } }))
      .toEqual({ portion: 0, amount: "1.5" });
  });

  it("falls back to the logged grams when the portion no longer exists", () => {
    expect(prefillFromLastEntry({ ...oats, lastEntry: { amount: 120, unit: "g", portionLabel: "1 bowl", portionCount: 2 } }))
      .toEqual({ portion: null, amount: "120" });
  });

  it("does not prefill across units", () => {
    const milk: Product = { ...oats, name: "Milk", unit: "ml", lastEntry: { amount: 200, unit: "g", portionLabel: null, portionCount: null } };
    expect(prefillFromLastEntry(milk)).toBeNull();
  });
});

describe("macros from the prefilled amount", () => {
  const perUnit = { caloriesKcal: 380, proteinG: 13, fatG: 7, carbsG: 68 };

  function editorFor(product: Product, prefill: { portion: number | null; amount: string }): Editor {
    return { mode: "add", product, mealSlot: "snack", portion: prefill.portion, amount: prefill.amount, per100: nutrientTextOf(product) };
  }

  it("computes the totals from the prefilled grams", () => {
    const prefill = prefillFromLastEntry({ ...oats, lastEntry: { amount: 45, unit: "g", portionLabel: null, portionCount: null } });
    expect(prefill).not.toBeNull();
    const editor = editorFor({ ...oats, lastEntry: { amount: 45, unit: "g", portionLabel: null, portionCount: null } }, prefill!);
    const grams = gramsFor(editor);
    expect(grams).toBe(45);
    const totals = scaleNutrients(perUnit, grams, unitBasis(oats.unit));
    expect(totals.caloriesKcal).toBeCloseTo(171, 6);
    expect(totals.proteinG).toBeCloseTo(5.85, 6);
    expect(totals.fatG).toBeCloseTo(3.15, 6);
    expect(totals.carbsG).toBeCloseTo(30.6, 6);
  });

  it("computes the totals from the prefilled portion count times the portion weight", () => {
    const last = { amount: 120, unit: "g" as const, portionLabel: "1 cup", portionCount: 1.5 };
    const product = { ...oats, lastEntry: last };
    const editor = editorFor(product, prefillFromLastEntry(product)!);
    const grams = gramsFor(editor);
    expect(grams).toBe(120);
    const totals = scaleNutrients(perUnit, grams, unitBasis(oats.unit));
    expect(totals.caloriesKcal).toBeCloseTo(456, 6);
  });

  it("recomputes the totals when the prefilled amount is changed", () => {
    const product = { ...oats, lastEntry: { amount: 45, unit: "g" as const, portionLabel: null, portionCount: null } };
    const editor = { ...editorFor(product, prefillFromLastEntry(product)!), amount: "50" };
    expect(scaleNutrients(perUnit, gramsFor(editor), 100).caloriesKcal).toBeCloseTo(190, 6);
  });
});
