type ProfileResponse = { profile?: Record<string, unknown> | null };

const SHARED_FOR_MS = 1_000;
let latest: { startedAt: number; response: Promise<ProfileResponse | null> } | null = null;

/**
 * The signed-in person's profile, or null when it cannot be read. The parts of one page ask for it
 * at the same moment, so they share one request. A finished or an old request is never reused: the
 * next page asks again, and an answer that never comes cannot hold it back.
 */
export function requestProfile(): Promise<ProfileResponse | null> {
  const startedAt = performance.now();
  if (latest && startedAt - latest.startedAt < SHARED_FOR_MS) return latest.response;
  const request = {
    startedAt,
    response: fetch("/api/v1/profile", { cache: "no-store" })
      .then(async (response) => response.ok ? await response.json() as ProfileResponse : null)
      .finally(() => { if (latest === request) latest = null; }),
  };
  latest = request;
  return request.response;
}
