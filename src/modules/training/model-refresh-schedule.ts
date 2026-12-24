import { localDateTimeToInstant, instantToLocalDateTime, isValidTimeZone } from "@/model/time-zone";
import { addCalendarDays, calendarDayIndex } from "@/modules/model-episodes/model-calendar";

/**
 * Every ordinary source write waits for the profile's next model slot. The slots
 * are local midnight and local noon of the model timezone plus a deterministic
 * stagger, so profiles do not all replay at the same moment. Noon exists because
 * the phone finishes sending yesterday's data in the morning, after the midnight
 * run. A manual recalculation is the only path that runs earlier.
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

function staggerTime(slotHour: number, offsetMinutes: number): string {
  const hours = slotHour + Math.floor(offsetMinutes / 60);
  const minutes = offsetMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/**
 * How often the full model is recalculated. Twice a day, at midnight and noon,
 * while phone sync feeds the model. Weekly when sync is off: the inputs left are the manual weight, the
 * diary and manual training, which do not change fast enough to justify a daily
 * replay. Each profile keeps its own weekday, spread by profile id.
 */
export type ModelRefreshCadence = "daily" | "weekly";
export const WEEKLY_MODEL_REFRESH_DAYS = 7;
export type ModelRefreshSlotHour = 0 | 12;

/** Local slot hours of one refresh day, in order. A weekly profile keeps the midnight run only. */
export function modelRefreshSlotHours(cadence: ModelRefreshCadence): readonly ModelRefreshSlotHour[] {
  return cadence === "daily" ? [0, 12] : [0];
}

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

/** The slot instant for one local date of the profile: the midnight run unless the noon hour is given. */
export function dailyModelRefreshSlotForLocalDate(input: {
  profileId: number;
  localDate: string;
  timezone: string | null | undefined;
  slotHour?: ModelRefreshSlotHour;
}): Date {
  return localDateTimeToInstant(
    input.localDate,
    staggerTime(input.slotHour ?? 0, dailyModelRefreshOffsetMinutes(input.profileId)),
    modelRefreshTimeZone(input.timezone),
  );
}

/**
 * The next slot strictly after `now`: today's remaining slot when there is one,
 * otherwise the first slot of the next refresh day. A slot already passed for a
 * missed day is promoted by the scheduler, not by a write.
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
    for (const slotHour of modelRefreshSlotHours(cadence)) {
      const slot = dailyModelRefreshSlotForLocalDate({ profileId: input.profileId, localDate, timezone, slotHour });
      if (slot.getTime() > input.now.getTime()) return slot;
    }
  }
  throw new Error("no model refresh slot within one refresh cycle");
}

/**
 * Identity of the latest slot that has arrived today, or null before the first
 * one. It is stored in the queue row's 10-character `dailyRecalculationLocalDate`,
 * so the midnight slot keeps the plain `YYYY-MM-DD` and noon is `YYYYMMDD12`.
 * Only the latest slot is returned: a server that was down at midnight runs once.
 */
export function dueModelRefreshSlotKey(input: {
  profileId: number;
  now: Date;
  timezone: string | null | undefined;
  cadence?: ModelRefreshCadence;
}): string | null {
  const cadence = input.cadence ?? "daily";
  const timezone = modelRefreshTimeZone(input.timezone);
  const today = instantToLocalDateTime(input.now, timezone).date;
  if (!isModelRefreshDay({ profileId: input.profileId, localDate: today, cadence })) return null;
  const slotHour = modelRefreshSlotHours(cadence).findLast((hour) => (
    input.now.getTime() >= dailyModelRefreshSlotForLocalDate({
      profileId: input.profileId, localDate: today, timezone, slotHour: hour,
    }).getTime()
  ));
  if (slotHour === undefined) return null;
  return slotHour === 0 ? today : `${today.replaceAll("-", "")}${slotHour}`;
}
