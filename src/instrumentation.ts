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
  const workersAllowed = environment.NODE_ENV === "production" || process.env.BODYCAST_BACKGROUND_WORKERS === "1";
  if (workersAllowed && process.env.BODYCAST_DISABLE_BACKGROUND_WORKERS !== "1") {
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
