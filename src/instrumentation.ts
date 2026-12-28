import type { Instrumentation } from "next";

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ getEnv }, { logEvent }] = await Promise.all([
    import("@/lib/env"),
    import("@/lib/logger"),
  ]);
  const environment = getEnv();
  logEvent("info", "application_startup", { environment: environment.NODE_ENV });
  // Background workers (model refresh queue, daily scheduler) run in production
  // and in a local dev server that opts in with BODYCAST_BACKGROUND_WORKERS=1.
  const production = environment.NODE_ENV === "production";
  const workersAllowed = production || process.env.BODYCAST_BACKGROUND_WORKERS === "1";
  const runsWorkers = workersAllowed && process.env.BODYCAST_DISABLE_BACKGROUND_WORKERS !== "1";
  if (production) {
    const { recordErrorsForOwner, startOwnerLetters, startWorkerHeartbeat } = await import("@/modules/operations/owner-alert.service");
    recordErrorsForOwner();
    // The dedicated worker container ("0") has no way out to the internet, so the site container sends the letters.
    if (process.env.BODYCAST_DISABLE_BACKGROUND_WORKERS !== "0") {
      const { startExpiredSessionCleanup } = await import("@/modules/auth/session-cleanup");
      startOwnerLetters();
      startExpiredSessionCleanup();
    }
    if (runsWorkers) startWorkerHeartbeat();
  }
  if (runsWorkers) {
    const [
      { startHealthSyncRefreshWorker },
      { startTrainingRefreshWorker },
    ] = await Promise.all([
      import("@/modules/health/health-sync-refresh-worker"),
      import("@/modules/training/training-refresh-worker"),
    ]);
    startHealthSyncRefreshWorker();
    startTrainingRefreshWorker();
  }
}

/** Errors no route caught. The request path can hold a secret (/mcp/<key>), so only the route pattern is logged. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  const { errorDiagnosticFields, logEvent } = await import("@/lib/logger");
  logEvent("error", "request_failed", { route: context.routePath, ...errorDiagnosticFields(error) });
};
