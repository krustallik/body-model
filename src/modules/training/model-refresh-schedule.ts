import { localDateTimeToInstant, instantToLocalDateTime, isValidTimeZone } from "@/model/time-zone";
import { addCalendarDays } from "@/modules/model-episodes/model-calendar";

/**
 * Every ordinary source write waits for the profile's daily model slot. The
 * slot is local midnight of the model timezone plus a deterministic stagger, so
 * profiles do not all replay at the same moment. A manual recalculation is the
 * only path that runs earlier.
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

/** The daily slot instant for one local date of the profile. */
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
 * otherwise tomorrow's. A slot already passed for a missed day is promoted by
 * the scheduler, not by a write.
 */
export function nextDailyModelRefreshSlot(input: {
  profileId: number;
  now: Date;
  timezone: string | null | undefined;
}): Date {
  const timezone = modelRefreshTimeZone(input.timezone);
  const today = instantToLocalDateTime(input.now, timezone).date;
  const todaySlot = dailyModelRefreshSlotForLocalDate({ profileId: input.profileId, localDate: today, timezone });
  if (todaySlot.getTime() > input.now.getTime()) return todaySlot;
  return dailyModelRefreshSlotForLocalDate({
    profileId: input.profileId,
    localDate: addCalendarDays(today, 1),
    timezone,
  });
}

/** The local date whose daily slot has arrived and is due for a scheduled run, or null before the slot. */
export function dueDailyModelRefreshLocalDate(input: {
  profileId: number;
  now: Date;
  timezone: string | null | undefined;
}): string | null {
  const timezone = modelRefreshTimeZone(input.timezone);
  const today = instantToLocalDateTime(input.now, timezone).date;
  const todaySlot = dailyModelRefreshSlotForLocalDate({ profileId: input.profileId, localDate: today, timezone });
  return input.now.getTime() >= todaySlot.getTime() ? today : null;
}
