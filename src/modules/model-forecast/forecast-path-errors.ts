import { gutContentKg, type MorningWeightState } from "@/model/morning-weight/morning-weight-state-v1";
import { SeededRandom } from "@/modules/model-recovery/recovery-math";

/** Errors one simulated path carries: where it starts, how much the person burns, what the scale shows. */
export type ForecastPathErrors = {
  startWeightKg: number;
  burnErrorKcalPerDay: number;
  /** Call once per day in order: gut content, accumulated drift and reading noise on the next morning's scale. */
  nextDay: (caloriesKcal: number) => { bodyWeightKg: number; readingNoiseKg: number };
};

/** Keeps these draws apart from the behavior draws of the same request seed. */
const ERROR_SEED_MASK = 0x5bd1e995;

/**
 * Paths come in mirrored pairs: the second path of a pair uses the same draws with
 * the opposite sign. The errors then cancel, so they widen the interval without
 * moving its middle. The first path carries no error, and with an even path count
 * the second one neither, because the median of an even count is the lower of the
 * two middle values. The middle is then the same for any path count, which the goal
 * solver needs: it compares forecasts with different counts.
 */
export function createForecastPathErrors(
  state: MorningWeightState,
  seed: number,
  pathCount: number,
): (pathIndex: number) => ForecastPathErrors {
  const pairSeeds = new SeededRandom((seed ^ ERROR_SEED_MASK) >>> 0);
  const exactPathCount = pathCount % 2 === 0 ? 2 : 1;
  let pairSeed = 0;
  return (pathIndex) => {
    const firstOfPair = (pathIndex - exactPathCount) % 2 === 0;
    if (firstOfPair) pairSeed = Math.floor(pairSeeds.next() * 0xffff_ffff);
    const random = new SeededRandom(pairSeed);
    const sign = pathIndex < exactPathCount ? 0 : firstOfPair ? 1 : -1;
    const draw = (standardDeviation: number) => sign * standardDeviation * random.normal();
    const startWeightKg = state.levelKg + draw(Math.sqrt(state.levelVarianceKg2));
    const gutKgPer1000Kcal = state.gutKgPer1000Kcal + draw(Math.sqrt(state.gutVariance));
    const burnErrorKcalPerDay = draw(state.burnErrorSdKcalPerDay);
    const driftSd = Math.sqrt(state.filter.processNoiseVarianceKg2PerDay);
    const readingSd = Math.sqrt(state.filter.measurementNoiseVarianceKg2);
    let driftKg = 0;
    return {
      startWeightKg,
      burnErrorKcalPerDay,
      nextDay: (caloriesKcal) => {
        driftKg += draw(driftSd);
        return {
          bodyWeightKg: driftKg + gutContentKg({ ...state, gutKgPer1000Kcal }, caloriesKcal),
          readingNoiseKg: draw(readingSd),
        };
      },
    };
  };
}
