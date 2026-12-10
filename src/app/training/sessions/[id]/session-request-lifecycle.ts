export const TRAINING_REQUEST_TIMEOUT_MS = 8_000;
export const SESSION_RECONCILIATION_TIMEOUT_MS = 2_000;
export const SET_CREATE_RESULT_RETRY_DELAYS_MS = [0, 100, 250] as const;

export function isLatestSessionRequest(requestId: number, latestRequestId: number): boolean {
  return requestId === latestRequestId;
}

export async function fetchWithTrainingTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs = TRAINING_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  let rejectDeadline!: (reason: Error) => void;
  const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
  const timeout = window.setTimeout(() => {
    controller.abort();
    rejectDeadline(new Error("Training request timed out"));
  }, timeoutMs);
  try {
    const response = await Promise.race([
      fetch(input, { ...init, signal: controller.signal }),
      deadline,
    ]);
    const readJson = response.json.bind(response);
    Object.defineProperty(response, "json", {
      configurable: true,
      value: () => Promise.race([readJson(), deadline]).finally(() => window.clearTimeout(timeout)),
    });
    return response;
  } catch (error) {
    window.clearTimeout(timeout);
    throw error;
  }
}
