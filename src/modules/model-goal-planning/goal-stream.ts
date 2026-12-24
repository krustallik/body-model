import type { GoalPlanningRequest } from "./goal-planning.schema";

/** One JSON object per line: any number of `{ progress }` lines, then one line with the outcome. */
export const GOAL_STREAM_TYPE = "application/x-ndjson";

export type GoalOutcome = { status: number; body: unknown };
export type GoalStreamLine = { progress: number } | GoalOutcome;

const BUSY_STATUS = 429;
const BUSY_RETRIES = 5;
const BUSY_RETRY_MS = 1_000;

async function readOutcome(response: Response, onProgress: (fraction: number) => void): Promise<GoalOutcome> {
  if (!response.body || !response.headers.get("content-type")?.includes(GOAL_STREAM_TYPE)) {
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error("goal stream ended without an outcome");
    buffered += value;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      const message = JSON.parse(line) as GoalStreamLine;
      if ("status" in message) return message;
      onProgress(message.progress);
    }
  }
}

/**
 * Asks for a plan and reports how far the search is. Aborting the signal closes the connection,
 * which stops the calculation on the server. A calculation the person has just left may need a
 * moment to stop, so a busy answer is asked again a few times.
 */
export async function requestGoalPlan(
  request: GoalPlanningRequest,
  { signal, onProgress }: { signal: AbortSignal; onProgress: (fraction: number) => void },
): Promise<GoalOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch("/api/goal", {
      method: "POST",
      headers: { "content-type": "application/json", accept: `${GOAL_STREAM_TYPE}, application/json` },
      body: JSON.stringify(request),
      signal,
    });
    const outcome = await readOutcome(response, onProgress);
    if (outcome.status !== BUSY_STATUS || attempt >= BUSY_RETRIES) return outcome;
    await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS));
    signal.throwIfAborted();
  }
}
