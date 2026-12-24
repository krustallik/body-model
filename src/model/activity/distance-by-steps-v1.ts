/**
 * A phone often reports the walking distance of a whole day as a few long samples. Spread evenly
 * over the hours, such a distance puts walking where there was none: a third of it into an
 * 8-hour shift, almost none into a short stepper workout. The same phone reports steps in
 * 15-minute samples, so the distance follows the steps instead. The total never changes.
 */
export const DISTANCE_BY_STEPS_V1 = "distance-by-steps-v1" as const;

/** Shorter distance samples already say when the walking happened. */
export const DISTANCE_BY_STEPS_MIN_SAMPLE_MINUTES = 60;
/**
 * Metres per step outside this range mean that the steps of the span are incomplete or come
 * from another source, so they cannot tell when the distance was walked.
 */
export const DISTANCE_BY_STEPS_PLAUSIBLE_STRIDE_M = { min: 0.3, max: 1.3 } as const;
/** Real walking never keeps one speed all day; equal speeds mean a total divided by time. */
export const DISTANCE_BY_STEPS_EVEN_RATE_TOLERANCE = 0.05;

export type TimedValueV1 = { startAt: Date; endAt: Date; value: number };

const durationMs = (sample: TimedValueV1) => sample.endAt.getTime() - sample.startAt.getTime();
const isLong = (sample: TimedValueV1) => (
  durationMs(sample) > DISTANCE_BY_STEPS_MIN_SAMPLE_MINUTES * 60_000 && sample.value > 0
);

/** Places the distance of all given spans together in proportion to the steps inside them. */
function placeBySteps(spans: readonly TimedValueV1[], steps: readonly TimedValueV1[]): TimedValueV1[] | null {
  const distanceKm = spans.reduce((sum, span) => sum + span.value, 0);
  // The parts tile every span, zero-step time included: time without steps is known to be
  // without walking, and must not look like missing data to the next reader.
  const parts = spans.flatMap((span) => {
    const start = span.startAt.getTime();
    const end = span.endAt.getTime();
    const inside = steps.flatMap((step) => {
      const from = Math.max(start, step.startAt.getTime());
      const to = Math.min(end, step.endAt.getTime());
      return to > from && step.value > 0 ? [{ from, to, perMs: step.value / durationMs(step) }] : [];
    });
    const edges = [...new Set([start, end, ...inside.flatMap((step) => [step.from, step.to])])].sort((a, b) => a - b);
    return edges.slice(1).map((to, index) => {
      const from = edges[index]!;
      return { from, to, steps: inside.reduce((sum, step) => (
        step.from <= from && step.to >= to ? sum + step.perMs * (to - from) : sum
      ), 0) };
    });
  });
  const totalSteps = parts.reduce((sum, part) => sum + part.steps, 0);
  const strideM = totalSteps > 0 ? distanceKm * 1_000 / totalSteps : Number.NaN;
  const plausible = strideM >= DISTANCE_BY_STEPS_PLAUSIBLE_STRIDE_M.min
    && strideM <= DISTANCE_BY_STEPS_PLAUSIBLE_STRIDE_M.max;
  return plausible
    ? parts.map((part) => ({
      startAt: new Date(part.from), endAt: new Date(part.to), value: distanceKm * part.steps / totalSteps,
    }))
    : null;
}

/**
 * True when the phone divided one day total evenly over the time outside workouts. Such a day
 * has 0 km during a workout and one and the same speed in every other sample, while the total
 * still contains the workout's steps. Its zero samples are therefore not measurements.
 */
function isEvenlySpreadTotal(sorted: readonly TimedValueV1[]): boolean {
  if (sorted.some((sample, index) => index > 0 && sample.startAt < sorted[index - 1]!.endAt)) return false;
  const rates = sorted.filter((sample) => sample.value > 0).map((sample) => sample.value / durationMs(sample));
  return Math.max(...rates) - Math.min(...rates) <= Math.max(...rates) * DISTANCE_BY_STEPS_EVEN_RATE_TOLERANCE;
}

/** Re-times the walking distance of one day by its timed steps. Steps of other days are ignored. */
export function splitLongDistanceByStepsV1(input: {
  distance: readonly TimedValueV1[];
  steps: readonly TimedValueV1[];
}): { samples: TimedValueV1[]; applied: boolean } {
  const day = input.distance.map(({ startAt, endAt, value }) => ({ startAt, endAt, value }));
  if (!day.some(isLong)) return { samples: day, applied: false };
  const sorted = [...day].filter((sample) => durationMs(sample) > 0)
    .sort((left, right) => left.startAt.getTime() - right.startAt.getTime());
  const whole = isEvenlySpreadTotal(sorted) ? placeBySteps(sorted, input.steps) : null;
  if (whole !== null) return { samples: whole, applied: true };
  let applied = false;
  const samples = day.flatMap((sample) => {
    const parts = isLong(sample) ? placeBySteps([sample], input.steps) : null;
    applied ||= parts !== null;
    return parts ?? [sample];
  });
  return { samples, applied };
}
