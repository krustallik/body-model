/** Add UTC calendar days without applying a domain-specific date validation policy. */
export function shiftUtcCalendarDate(date: Date, days: number): Date {
  const shifted = new Date(date.getTime());
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted;
}
