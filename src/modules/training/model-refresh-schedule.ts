import { localDateTimeToInstant, instantToLocalDateTime, isValidTimeZone } from "@/model/time-zone";
import { addCalendarDays, calendarDayIndex } from "@/modules/model-episodes/model-calendar";

/**
 * Every ordinary source write waits for the profile's model slot. The slot is
 * local midnight of the model timezone plus a deterministic stagger, so profiles
 * do not all replay at the same moment. A manual recalculation is the only path
 * that runs earlier.
 */
export const DAILY_MODEL_REFRESH_STAGGER_MINUTES = 180;

export function dailyModelRefreshOffsetMinutes(profileId: number): number {
  if (!Number.isInteger(profileId) || profileId < 0) throw new RangeError("profileId must be a non-negative integer");
  return profileId % DAILY_MODEL_REFRESH_STAGGER_MINUTES;
}

/** The model timezone, or UTC when none is stored or the stored value is not an IANA zone. */
export function modelRefreshTimeZone(timezone: string | null | undefined): string {
  return timezone && isValidTimeZone(timezone) ? timezone : "UTC";
}

function staggerTime(offsetMinutes: number): string {
  const hours = Math.floor(offsetMinutes / 60);
  const minutes = offsetMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/**
 * How often the full model is recalculated. Daily while phone sync feeds the
 * model. Weekly when sync is off: the inputs left are the manual weight, the
 * diary and manual training, which do not change fast enough to justify a daily
 * replay. Each profile keeps its own weekday, spread by profile id.
 */
export type ModelRefreshCadence = "daily" | "weekly";
export const WEEKLY_MODEL_REFRESH_DAYS = 7;

export function modelRefreshCadenceFor(healthSyncEnabled: boolean): ModelRefreshCadence {
  return healthSyncEnabled ? "daily" : "weekly";
}

/** True when the local date is this profile's refresh day under the cadence. */
export function isModelRefreshDay(input: { profileId: number; localDate: string; cadence: ModelRefreshCadence }): boolean {
  if (input.cadence === "daily") return true;
  const days = WEEKLY_MODEL_REFRESH_DAYS;
  const weekday = ((calendarDayIndex(input.localDate) % days) + days) % days;
  return weekday === input.profileId % days;
}

/** The slot instant for one local date of the profile. */
export function dailyModelRefreshSlotForLocalDate(input: {
  profileId: number;
  localDate: string;
  timezone: string | null | undefined;
}): Date {
  return localDateTimeToInstant(
    input.localDate,
    staggerTime(dailyModelRefreshOffsetMinutes(input.profileId)),
    modelRefreshTimeZone(input.timezone),
  );
}

/**
 * The next slot strictly after `now`: today's slot while it is still ahead,
 * otherwise the next refresh day's slot. A slot already passed for a missed day
 * is promoted by the scheduler, not by a write.
 */
export function nextModelRefreshSlot(input: {
  profileId: number;
  now: Date;
  timezone: string | null | undefined;
  cadence?: ModelRefreshCadence;
}): Date {
  const cadence = input.cadence ?? "daily";
  const timezone = modelRefreshTimeZone(input.timezone);
  const today = instantToLocalDateTime(input.now, timezone).date;
  for (let offset = 0; offset <= WEEKLY_MODEL_REFRESH_DAYS; offset += 1) {
    const localDate = addCalendarDays(today, offset);
    if (!isModelRefreshDay({ profileId: input.profileId, localDate, cadence })) continue;
    const slot = dailyModelRefreshSlotForLocalDate({ profileId: input.profileId, localDate, timezone });
    if (slot.getTime() > input.now.getTime()) return slot;
  }
  throw new Error("no model refresh slot within one refresh cycle");
}

/** Daily-cadence form, kept for callers that do not know about cadence. */
export function nextDailyModelRefreshSlot(input: { profileId: number; now: Date; timezone: string | null | undefined }): Date {
  return nextModelRefreshSlot({ ...input, cadence: "daily" });
}

/** The local date whose refresh slot has arrived and is due for a scheduled run, or null before the slot. */
export function dueModelRefreshLocalDate(input: {
  profileId: number;
  now: Date;
  timezone: string | null | undefined;
  cadence?: ModelRefreshCadence;
}): string | null {
  const cadence = input.cadence ?? "daily";
  const timezone = modelRefreshTimeZone(input.timezone);
  const today = instantToLocalDateTime(input.now, timezone).date;
  if (!isModelRefreshDay({ profileId: input.profileId, localDate: today, cadence })) return null;
  const todaySlot = dailyModelRefreshSlotForLocalDate({ profileId: input.profileId, localDate: today, timezone });
  return input.now.getTime() >= todaySlot.getTime() ? today : null;
}

/** Daily-cadence form, kept for callers that do not know about cadence. */
export function dueDailyModelRefreshLocalDate(input: { profileId: number; now: Date; timezone: string | null | undefined }): string | null {
  return dueModelRefreshLocalDate({ ...input, cadence: "daily" });
}
