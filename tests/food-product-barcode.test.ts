import { describe, expect, it } from "vitest";
import { expandUpcE, productBarcodeFromQr } from "@/modules/food-catalog/product-barcode";

describe("expandUpcE", () => {
  it("expands a valid UPC-E to its equivalent UPC-A GTIN", () => {
    expect(expandUpcE("04252614")).toBe("042100005264");
  });

  it("rejects malformed or checksum-invalid UPC-E values", () => {
    expect(expandUpcE("04252615")).toBeNull();
    expect(expandUpcE("24252614")).toBeNull();
  });
});

describe("productBarcodeFromQr", () => {
  it("accepts a GTIN encoded directly in a QR code", () => {
    expect(productBarcodeFromQr("4006381333931")).toBe("4006381333931");
    expect(productBarcodeFromQr("04252614")).toBe("042100005264");
  });

  it("extracts the GTIN from a GS1 Digital Link", () => {
    expect(productBarcodeFromQr("https://id.gs1.org/01/09506000134352/10/LOT123"))
      .toBe("09506000134352");
  });

  it("extracts product IDs from GS1 element strings and product URLs", () => {
    expect(productBarcodeFromQr("]Q30109506000134352")).toBe("09506000134352");
    expect(productBarcodeFromQr("(01)09506000134352(10)LOT123")).toBe("09506000134352");
    expect(productBarcodeFromQr("https://world.openfoodfacts.org/product/4006381333931/example"))
      .toBe("4006381333931");
  });

  it("does not return unrelated links or invalid GTINs", () => {
    expect(productBarcodeFromQr("https://example.test/this-is-not-a-product-code")).toBeNull();
    expect(productBarcodeFromQr("https://id.gs1.org/01/09506000134359")).toBeNull();
  });
});
