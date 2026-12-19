// Iraq uses UTC+03:00 year-round. Calendar dates entered in the RIS are Baghdad dates.
export const BAGHDAD_OFFSET_MINUTES = -180; // Date.getTimezoneOffset() convention
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export function calendarDay(now: Date, tzOffset = BAGHDAD_OFFSET_MINUTES): string {
  return new Date(now.getTime() - tzOffset * MINUTE_MS).toISOString().slice(0, 10);
}

/** Half-open UTC bounds of a calendar day in the given offset. */
export function dayRange(day: string, tzOffset = BAGHDAD_OFFSET_MINUTES): { gte: Date; lt: Date } {
  const start = Date.parse(`${day}T00:00:00Z`) + tzOffset * MINUTE_MS;
  return { gte: new Date(start), lt: new Date(start + DAY_MS) };
}
