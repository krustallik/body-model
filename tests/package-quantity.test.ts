import { describe, expect, it } from "vitest";
import { metricPackageQuantity } from "@/app/calorie-diary/package-quantity";

describe("metricPackageQuantity", () => {
  it("converts pounds and ounces to grams", () => {
    expect(metricPackageQuantity("2 lbs", true)).toBe("907 г");
    expect(metricPackageQuantity("16 oz", true)).toBe("454 г");
    expect(metricPackageQuantity("8 oz", false)).toBe("227 g");
  });
  it("shows kilograms and litres from a thousand up", () => {
    expect(metricPackageQuantity("1 kg", true)).toBe("1 кг");
    expect(metricPackageQuantity("1 L", true)).toBe("1 л");
    expect(metricPackageQuantity("1kg", false)).toBe("1 kg");
  });
  it("keeps metric sizes and tidies the spacing", () => {
    expect(metricPackageQuantity("500g", true)).toBe("500 г");
    expect(metricPackageQuantity("250 ml", false)).toBe("250 ml");
  });
  it("shows an unrecognised size as it came", () => {
    expect(metricPackageQuantity("1pcs", true)).toBe("1pcs");
    expect(metricPackageQuantity("1 serving(s)", true)).toBe("1 serving(s)");
  });
});
