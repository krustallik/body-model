import { setImmediate as nextTurn } from "node:timers/promises";

const SLICE_MS = 12;

/**
 * Runs a long calculation in short slices, so the other requests of this process are answered in
 * between. Stops with the reason of the signal when the caller no longer needs the result.
 */
export async function runInSlices<T>(steps: Iterator<undefined, T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  let sliceEndsAt = performance.now() + SLICE_MS;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() < sliceEndsAt) continue;
    await nextTurn();
    signal?.throwIfAborted();
    sliceEndsAt = performance.now() + SLICE_MS;
  }
}
