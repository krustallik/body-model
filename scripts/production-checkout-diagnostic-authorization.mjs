export const M1_PRODUCTION_APP_LOG_READ_CONFIRMATION = "read-bounded-sanitized-m1-production-app-logs";

export function assertProductionCheckoutDiagnosticConfirmation({ diagnosticScope, m1AppLogReadConfirmation }) {
  if (diagnosticScope !== "checkout" && diagnosticScope !== "m1-active-energy") {
    throw new Error("Diagnostic scope is not an allowed choice.");
  }

  if (diagnosticScope === "m1-active-energy" && m1AppLogReadConfirmation !== M1_PRODUCTION_APP_LOG_READ_CONFIRMATION) {
    throw new Error("M1 scope requires explicit confirmation for the bounded, sanitized production app-log read.");
  }
}
