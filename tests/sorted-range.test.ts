import { describe, expect, it } from "vitest";
import { itemsBetween } from "@/lib/sorted-range";

describe("itemsBetween", () => {
  it("returns exactly what filtering the whole list returns", () => {
    const times = [1, 3, 3, 3, 5, 8, 8, 13].map((minute) => new Date(minute * 60_000));
    for (let from = 0; from <= 14; from += 1) {
      for (let to = from; to <= 14; to += 1) {
        const [start, end] = [new Date(from * 60_000), new Date(to * 60_000)];
        expect(itemsBetween(times, (time) => time, start, end)).toEqual(times.filter((time) => time >= start && time <= end));
      }
    }
    expect(itemsBetween([] as Date[], (time) => time, new Date(0), new Date(1))).toEqual([]);
  });
});
