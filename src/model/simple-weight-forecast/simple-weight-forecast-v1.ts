import { calculateRmr } from "../rmr";
import type { ModelSex } from "../constants";

/**
 * Simple weight forecast, version 1. Used only when phone sync is off: the
 * inputs are the manual weight, the diary calories and the profile. It applies
 * general formulas and nothing personal:
 * - resting energy: Mifflin–St Jeor (src/model/rmr.ts);
 * - total energy: resting energy times a general activity factor, because
 *   there is no activity data in this mode;
 * - weight change: energy balance at about 7700 kcal per kg of body weight.
 * Body composition, adaptive thermogenesis and personal calibration are not part
 * of this model and are not estimated. Frozen: a change is a new version.
 */
export const SIMPLE_WEIGHT_FORECAST_VERSION = "simple-weight-forecast-v1";
export const SIMPLE_ACTIVITY_FACTOR = 1.4;
export const KCAL_PER_KG_BODY_WEIGHT = 7700;
export const WEIGH_IN_WINDOW_DAYS = 14;
export const INTAKE_WINDOW_DAYS = 14;
export const INTAKE_MIN_LOGGED_DAYS = 7;
export const FORECAST_HORIZON_DAYS = 180;
const SAFE_MIN_WEIGHT_KG = 30;
const SAFE_MAX_WEIGHT_KG = 300;

export type SimpleForecastBlock = "profile_required" | "nutrition_off" | "weigh_in_required" | "intake_required";

export type SimpleForecastStatus =
  | { status: "ok" }
  | { status: "blocked"; reason: SimpleForecastBlock };

function dayNumber(date: string): number {
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) {
    throw new RangeError("date must be a real calendar date in YYYY-MM-DD format");
  }
  return parsed / 86_400_000;
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

/** Completed years at `asOfDate` for a date of birth, or null without a date of birth. */
export function completedAgeYears(dateOfBirth: string | null, asOfDate: string): number | null {
  if (!dateOfBirth) return null;
  const [birthYear, birthMonth, birthDay] = dateOfBirth.split("-").map(Number) as [number, number, number];
  const [year, month, day] = asOfDate.split("-").map(Number) as [number, number, number];
  let age = year - birthYear;
  if (month < birthMonth || (month === birthMonth && day < birthDay)) age -= 1;
  return age;
}

export function weighInIsCurrent(latestWeighInDate: string | null, asOfDate: string): boolean {
  if (!latestWeighInDate) return false;
  const gap = daysBetween(latestWeighInDate, asOfDate);
  return gap >= 0 && gap <= WEIGH_IN_WINDOW_DAYS;
}

/** Average of the logged days in the window, or null when fewer days than the minimum have entries. */
export function averageLoggedIntake(
  dailyTotals: ReadonlyArray<{ date: string; kcal: number | null }>,
  asOfDate: string,
): number | null {
  const inWindow = dailyTotals.filter((day) => {
    if (day.kcal === null || !Number.isFinite(day.kcal) || day.kcal <= 0) return false;
    const gap = daysBetween(day.date, asOfDate);
    return gap >= 0 && gap < INTAKE_WINDOW_DAYS;
  });
  if (inWindow.length < INTAKE_MIN_LOGGED_DAYS) return null;
  return inWindow.reduce((sum, day) => sum + (day.kcal ?? 0), 0) / inWindow.length;
}

/**
 * The first block that stops the simple forecast, in the order a person can
 * fix them. `ok` means every input is present and current.
 */
export function simpleWeightForecastStatus(input: {
  profileComplete: boolean;
  nutritionOn: boolean;
  latestWeighInDate: string | null;
  averageIntakeKcal: number | null;
  asOfDate: string;
}): SimpleForecastStatus {
  if (!input.profileComplete) return { status: "blocked", reason: "profile_required" };
  if (!input.nutritionOn) return { status: "blocked", reason: "nutrition_off" };
  if (!weighInIsCurrent(input.latestWeighInDate, input.asOfDate)) return { status: "blocked", reason: "weigh_in_required" };
  if (input.averageIntakeKcal === null) return { status: "blocked", reason: "intake_required" };
  return { status: "ok" };
}

/** Total daily energy at a body weight, under the general activity factor. */
export function simpleTotalDailyEnergyKcal(input: { sex: ModelSex; weightKg: number; heightCm: number; ageYears: number }): number {
  return calculateRmr(input) * SIMPLE_ACTIVITY_FACTOR;
}

export type SimpleProjectionPoint = { dayOffset: number; weightKg: number };

export type SimpleProjection = {
  version: typeof SIMPLE_WEIGHT_FORECAST_VERSION;
  startWeightKg: number;
  averageIntakeKcal: number;
  dailyEnergyKcalAtStart: number;
  /** Weekly points from day 0 to the horizon. */
  points: SimpleProjectionPoint[];
  /** Day offset where the target weight is first reached within the horizon, or null. */
  targetReachedOnDayOffset: number | null;
  /** True when the projection stopped early because the weight left the safe range. */
  stoppedOutOfRange: boolean;
};

/**
 * Projects weight day by day with the energy-balance rule. Returns the weekly
 * points and the day the target is first reached, if it is within the horizon.
 */
export function projectSimpleWeight(input: {
  sex: ModelSex;
  ageYears: number;
  heightCm: number;
  startWeightKg: number;
  averageIntakeKcal: number;
  targetWeightKg?: number | null;
  horizonDays?: number;
}): SimpleProjection {
  const horizon = input.horizonDays ?? FORECAST_HORIZON_DAYS;
  const dailyEnergyKcalAtStart = simpleTotalDailyEnergyKcal({
    sex: input.sex, weightKg: input.startWeightKg, heightCm: input.heightCm, ageYears: input.ageYears,
  });
  const direction = input.targetWeightKg === null || input.targetWeightKg === undefined
    ? 0
    : Math.sign(input.targetWeightKg - input.startWeightKg);
  const points: SimpleProjectionPoint[] = [{ dayOffset: 0, weightKg: round1(input.startWeightKg) }];
  let weight = input.startWeightKg;
  let targetReachedOnDayOffset: number | null = null;
  let stoppedOutOfRange = false;
  if (input.targetWeightKg !== null && input.targetWeightKg !== undefined && weight === input.targetWeightKg) {
    targetReachedOnDayOffset = 0;
  }
  for (let day = 1; day <= horizon; day += 1) {
    const energy = simpleTotalDailyEnergyKcal({ sex: input.sex, weightKg: weight, heightCm: input.heightCm, ageYears: input.ageYears });
    weight += (input.averageIntakeKcal - energy) / KCAL_PER_KG_BODY_WEIGHT;
    if (weight < SAFE_MIN_WEIGHT_KG || weight > SAFE_MAX_WEIGHT_KG) {
      stoppedOutOfRange = true;
      break;
    }
    if (targetReachedOnDayOffset === null && direction !== 0 && input.targetWeightKg !== null && input.targetWeightKg !== undefined) {
      const crossed = direction < 0 ? weight <= input.targetWeightKg : weight >= input.targetWeightKg;
      if (crossed) targetReachedOnDayOffset = day;
    }
    if (day % 7 === 0) points.push({ dayOffset: day, weightKg: round1(weight) });
  }
  return {
    version: SIMPLE_WEIGHT_FORECAST_VERSION,
    startWeightKg: round1(input.startWeightKg),
    averageIntakeKcal: Math.round(input.averageIntakeKcal),
    dailyEnergyKcalAtStart: Math.round(dailyEnergyKcalAtStart),
    points,
    targetReachedOnDayOffset,
    stoppedOutOfRange,
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
