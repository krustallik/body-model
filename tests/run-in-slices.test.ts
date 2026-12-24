import { describe, expect, it, vi } from "vitest";
import { runInSlices } from "@/lib/run-in-slices";

function* busySteps(count: number, onStep?: (step: number) => void): Generator<undefined, string> {
  for (let step = 0; step < count; step += 1) {
    const until = performance.now() + 5;
    while (performance.now() < until) { /* stands for real work */ }
    onStep?.(step);
    yield;
  }
  return "done";
}

describe("runInSlices", () => {
  it("lets other work of the process run before the calculation ends", async () => {
    const order: string[] = [];
    setImmediate(() => order.push("other request"));
    await runInSlices(busySteps(20)).then((value) => order.push(value));
    expect(order).toEqual(["other request", "done"]);
  });

  it("stops soon after the caller leaves", async () => {
    const controller = new AbortController();
    const onStep = vi.fn((step: number) => { if (step === 3) controller.abort(new Error("left")); });
    await expect(runInSlices(busySteps(200, onStep), controller.signal)).rejects.toThrow("left");
    expect(onStep.mock.calls.length).toBeLessThan(20);
  });

  it("does not start for a caller that already left", async () => {
    const onStep = vi.fn();
    await expect(runInSlices(busySteps(1, onStep), AbortSignal.abort(new Error("left")))).rejects.toThrow("left");
    expect(onStep).not.toHaveBeenCalled();
  });
});
