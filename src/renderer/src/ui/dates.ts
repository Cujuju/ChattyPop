// Local-time labels, DOM-free (tests import them); ui/format.ts re-exports them.
import { timeFormat } from '@shared/hourCycle';
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MIN } from '@shared/units';

// The owner's locale and clock (12- or 24-hour).
const CLOCK = timeFormat({ hour: '2-digit', minute: '2-digit' });
const SHORT_DATE = timeFormat({ day: 'numeric', month: 'short' });
const YEAR_DATE = timeFormat({ day: 'numeric', month: 'short', year: 'numeric' });
const SHORT_DATE_TIME = timeFormat({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const WEEKDAY_DATE_TIME = timeFormat({ weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const WEEKDAY_DATE = timeFormat({ weekday: 'short', day: 'numeric', month: 'short' });
/** Bit-packed local-calendar day shifts: day in 1..31 (< 32), month in 0..11 (< 16). */
const DAY_KEY_MONTH_SHIFT = 32;
const DAY_KEY_YEAR_SHIFT = 512;
let cachedDayTz = '';
let cachedDayFormat: Intl.DateTimeFormat | undefined;

/** Rebuilds the cached formatter if the OS time zone changed while the app ran, keeping labels aligned with localDayKey. */
function dayDividerFormat(): Intl.DateTimeFormat {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!cachedDayFormat || tz !== cachedDayTz) {
    cachedDayTz = tz;
    cachedDayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }
  return cachedDayFormat;
}

/** "14:05". */
export const clockTime = (ms: number): string => CLOCK.format(ms);
/** "3 Mar". */
export const shortDate = (ms: number): string => SHORT_DATE.format(ms);
/** With the year: for spans that can cross years. */
export const yearDate = (ms: number): string => YEAR_DATE.format(ms);
/** "3 Mar, 14:05". */
export const shortDateTime = (ms: number): string => SHORT_DATE_TIME.format(ms);
/** "Tue 3 Mar, 14:05". */
export const weekdayDateTime = (ms: number): string => WEEKDAY_DATE_TIME.format(ms);
/** "Tue 3 Mar". */
export const weekdayDate = (ms: number): string => WEEKDAY_DATE.format(ms);
/** Day heading between rows of a chronological list: rows show only the time, as the Archive does. */
export const dayLabel = (ms: number): string => dayDividerFormat().format(ms);
/** Integer local-calendar day key for fast day-boundary comparisons without locale formatting. */
export function localDayKey(ms: number): number {
  const d = new Date(ms);
  return d.getFullYear() * DAY_KEY_YEAR_SHIFT + d.getMonth() * DAY_KEY_MONTH_SHIFT + d.getDate();
}

const MESSAGE_DATE_TIME = timeFormat({ day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** A message's time as Discord's header shows it: "14:05" today, "Yesterday at 14:05", else "26/09/2026, 14:05". `today`: local midnight. */
export function messageTime(ms: number, today: number): string {
  if (ms >= today) return clockTime(ms);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  return ms >= yesterday.getTime() ? `Yesterday at ${clockTime(ms)}` : MESSAGE_DATE_TIME.format(ms);
}

const WEEKDAY = timeFormat({ weekday: 'short' });
/** Weekday-age window excludes repeated current weekdays. */
const WEEKDAY_SPAN_DAYS = 6;

/** Formats DM-style ages: now, minutes, hours, weekday, day/month and differing years. today is local midnight. */
export function listAge(ms: number, now: number, today: number): string {
  const age = Math.max(0, now - ms);
  if (age < MS_PER_MIN) return 'now';
  if (age < MS_PER_HOUR) return `${Math.floor(age / MS_PER_MIN)}m`;
  if (age < MS_PER_DAY) return `${Math.floor(age / MS_PER_HOUR)}h`;
  const weekStart = new Date(today);
  weekStart.setDate(weekStart.getDate() - WEEKDAY_SPAN_DAYS);
  if (ms >= weekStart.getTime()) return WEEKDAY.format(ms);
  return new Date(ms).getFullYear() === new Date(now).getFullYear() ? shortDate(ms) : yearDate(ms);
}
