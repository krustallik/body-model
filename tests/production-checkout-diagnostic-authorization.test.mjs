import { describe, expect, it } from "vitest";
import {
  assertProductionCheckoutDiagnosticConfirmation,
  M1_PRODUCTION_APP_LOG_READ_CONFIRMATION,
} from "../scripts/production-checkout-diagnostic-authorization.mjs";

describe("production checkout diagnostic dispatch confirmation", () => {
  it("rejects M1 log reads without the exact M1-specific manual-dispatch confirmation", () => {
    expect(() => assertProductionCheckoutDiagnosticConfirmation({
      diagnosticScope: "m1-active-energy",
      m1AppLogReadConfirmation: "",
    })).toThrow(/bounded, sanitized production app-log read/);
    expect(() => assertProductionCheckoutDiagnosticConfirmation({
      diagnosticScope: "m1-active-energy",
      m1AppLogReadConfirmation: "diagnose-production-checkout-read-only",
    })).toThrow(/bounded, sanitized production app-log read/);
  });

  it("accepts M1 only with the exact confirmation naming the log read", () => {
    expect(() => assertProductionCheckoutDiagnosticConfirmation({
      diagnosticScope: "m1-active-energy",
      m1AppLogReadConfirmation: M1_PRODUCTION_APP_LOG_READ_CONFIRMATION,
    })).not.toThrow();
  });

  it("keeps checkout-only diagnostics independent of the M1 log-read confirmation", () => {
    expect(() => assertProductionCheckoutDiagnosticConfirmation({
      diagnosticScope: "checkout",
      m1AppLogReadConfirmation: "",
    })).not.toThrow();
  });

  it("rejects unknown diagnostic scopes", () => {
    expect(() => assertProductionCheckoutDiagnosticConfirmation({
      diagnosticScope: "all-production",
      m1AppLogReadConfirmation: M1_PRODUCTION_APP_LOG_READ_CONFIRMATION,
    })).toThrow(/not an allowed choice/);
  });
});
