import { addCalendarDays, todayInCalendarTimeZone } from "@/modules/days/calendar-range";
import { DIARY_TIMEZONE } from "./calorie-diary.range";

/** Calendar labels for interpreting and reporting relative dates in the diary. */
export function agentCalendarContext(now = new Date()) {
  const today = todayInCalendarTimeZone(now, DIARY_TIMEZONE);
  return {
    today,
    timezone: DIARY_TIMEZONE,
    yesterday: addCalendarDays(today, -1),
    dayBeforeYesterday: addCalendarDays(today, -2),
    tomorrow: addCalendarDays(today, 1),
    dayAfterTomorrow: addCalendarDays(today, 2),
  };
}
