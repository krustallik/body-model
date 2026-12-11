/**
 * Per-tab cache of the last calculated forecast/goal result, so leaving a page
 * and coming back shows the same numbers without recalculating. It is
 * sessionStorage on purpose: the data is health data and must not outlive the
 * tab on a shared browser. Failure-tolerant; call only from client effects.
 */
export const FORECAST_RESULT_CACHE_KEY = "bodycast.forecast.result.v1";
export const GOAL_RESULT_CACHE_KEY = "bodycast.goal.result.v1";
const CACHE_VERSION = 1;

export type CachedResult<T> = { value: T; savedAt: string };

export function readResultCache<T>(
  key: string,
  isValid: (value: unknown) => value is T,
  storage: Pick<Storage, "getItem"> | null = typeof window === "undefined" ? null : window.sessionStorage,
): CachedResult<T> | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const entry = parsed as { version?: unknown; savedAt?: unknown; value?: unknown };
    if (entry.version !== CACHE_VERSION || typeof entry.savedAt !== "string" || !isValid(entry.value)) return null;
    return { value: entry.value, savedAt: entry.savedAt };
  } catch {
    return null;
  }
}

export function writeResultCache<T>(
  key: string,
  value: T,
  now: Date = new Date(),
  storage: Pick<Storage, "setItem"> | null = typeof window === "undefined" ? null : window.sessionStorage,
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(key, JSON.stringify({ version: CACHE_VERSION, savedAt: now.toISOString(), value }));
    return true;
  } catch {
    return false;
  }
}

export function clearResultCache(
  key: string,
  storage: Pick<Storage, "removeItem"> | null = typeof window === "undefined" ? null : window.sessionStorage,
): void {
  try { storage?.removeItem(key); } catch { /* ignore */ }
}
