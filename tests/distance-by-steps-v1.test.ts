import { describe, expect, it } from "vitest";
import { splitLongDistanceByStepsV1 } from "@/model/activity/distance-by-steps-v1";

const at = (time: string) => new Date(`2026-11-29T${time}:00.000Z`);
const span = (from: string, to: string, value: number) => ({ startAt: at(from), endAt: at(to), value });
const total = (samples: readonly { value: number }[]) => samples.reduce((sum, sample) => sum + sample.value, 0);
const within = (samples: readonly { startAt: Date; endAt: Date; value: number }[], from: string, to: string) => total(
  samples.filter((sample) => sample.startAt >= at(from) && sample.endAt <= at(to)),
);

describe("distance-by-steps-v1", () => {
  it("puts a whole-day distance where the steps were and keeps the total", () => {
    const { samples, applied } = splitLongDistanceByStepsV1({
      distance: [span("00:00", "23:59", 8)],
      steps: [span("08:00", "08:15", 1_000), span("12:00", "12:15", 7_000), span("20:00", "20:15", 2_000)],
    });
    expect(applied).toBe(true);
    expect(total(samples)).toBeCloseTo(8, 9);
    expect(within(samples, "09:00", "17:00")).toBeCloseTo(5.6, 9);
    expect(samples[0]?.startAt).toEqual(at("00:00"));
    expect(samples.at(-1)?.endAt).toEqual(at("23:59"));
    for (let index = 1; index < samples.length; index += 1) {
      expect(samples[index]!.startAt).toEqual(samples[index - 1]!.endAt);
    }
  });

  it("gives a workout its share when the phone spread the day total evenly around it", () => {
    // The total is all 10,000 steps times 0.75 m, yet the workout's own sample says 0 km.
    const { samples, applied } = splitLongDistanceByStepsV1({
      distance: [
        span("20:00", "23:00", 1), span("00:00", "12:00", 4), span("12:00", "12:30", 0),
        span("12:30", "18:30", 2), span("18:30", "20:00", 0.5),
      ],
      steps: [span("08:00", "08:15", 5_000), span("12:00", "12:30", 2_500), span("20:00", "20:15", 2_500)],
    });
    expect(applied).toBe(true);
    expect(total(samples)).toBeCloseTo(7.5, 9);
    expect(within(samples, "12:00", "12:30")).toBeCloseTo(7.5 / 4, 9);
  });

  it("keeps a measured zero when the speeds of the day differ", () => {
    const { samples } = splitLongDistanceByStepsV1({
      distance: [span("06:00", "12:00", 4), span("12:00", "12:30", 0), span("12:30", "18:30", 1)],
      steps: [span("08:00", "08:15", 5_000), span("12:00", "12:30", 2_500), span("16:00", "16:15", 1_300)],
    });
    expect(within(samples, "12:00", "12:30")).toBe(0);
    expect(within(samples, "12:30", "18:30")).toBeCloseTo(1, 9);
  });

  it("splits overlapping samples one by one", () => {
    const { samples } = splitLongDistanceByStepsV1({
      distance: [span("06:00", "12:00", 3), span("11:00", "17:00", 3)],
      steps: [span("08:00", "08:15", 4_000), span("16:00", "16:15", 4_000)],
    });
    expect(within(samples, "08:00", "08:15")).toBeCloseTo(3, 9);
    expect(total(samples)).toBeCloseTo(6, 9);
  });

  it("uses only the part of a step sample that lies inside the distance sample", () => {
    const { samples } = splitLongDistanceByStepsV1({
      distance: [span("08:00", "10:00", 1)],
      steps: [span("07:45", "08:15", 1_000), span("09:00", "09:15", 1_000)],
    });
    expect(within(samples, "08:00", "08:15")).toBeCloseTo(1 / 3, 9);
    expect(total(samples)).toBeCloseTo(1, 9);
  });

  it("adds up overlapping step samples", () => {
    const { samples } = splitLongDistanceByStepsV1({
      distance: [span("08:00", "10:00", 1.5)],
      steps: [span("08:00", "09:00", 1_000), span("08:30", "09:30", 1_000)],
    });
    expect(within(samples, "08:30", "09:00")).toBeCloseTo(0.75, 9);
  });

  it.each([
    ["a short sample", span("08:00", "09:00", 1), [span("08:00", "08:15", 1_200)]],
    ["no steps in the span", span("08:00", "20:00", 1), [span("21:00", "21:15", 1_200)]],
    ["steps that cover only a part of the day", span("00:00", "23:59", 8), [span("08:00", "08:15", 900)]],
    ["a zero distance", span("08:00", "20:00", 0), [span("08:00", "08:15", 1_200)]],
  ])("leaves %s as it was", (_name, distance, steps) => {
    expect(splitLongDistanceByStepsV1({ distance: [distance], steps })).toEqual({ samples: [distance], applied: false });
  });
});
