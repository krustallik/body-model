import { describe, expect, it } from "vitest";
import { randomAnswerOrder } from "@/modules/work-intervals/answer-order";

const monotone = (order: number[]) =>
  order.every((v, i) => i === 0 || v > order[i - 1]!) || order.every((v, i) => i === 0 || v < order[i - 1]!);

describe("random answer order", () => {
  it("keeps every option, leaves 'not sure' last and is never light-to-heavy or heavy-to-light", () => {
    for (let run = 0; run < 500; run += 1) {
      const order = randomAnswerOrder(4);
      expect([...order].sort()).toEqual([0, 1, 2, 3]);
      expect(order[3]).toBe(3);
      expect(monotone(order.slice(0, 3))).toBe(false);
    }
  });

  it("actually varies the order between openings", () => {
    const seen = new Set(Array.from({ length: 200 }, () => randomAnswerOrder(4).join(",")));
    expect(seen.size).toBeGreaterThan(2);
  });

  it("stays non-monotone even with a degenerate random source", () => {
    for (const value of [0, 0.9999999]) {
      const order = randomAnswerOrder(4, () => value);
      expect(monotone(order.slice(0, 3))).toBe(false);
      expect(order[3]).toBe(3);
    }
  });

  it("handles tiny option counts", () => {
    expect(randomAnswerOrder(0)).toEqual([]);
    expect(randomAnswerOrder(1)).toEqual([0]);
    expect(randomAnswerOrder(2)).toEqual([0, 1]);
  });
});
