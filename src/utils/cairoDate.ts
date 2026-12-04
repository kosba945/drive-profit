export const CAIRO_TIME_ZONE = 'Africa/Cairo';

export interface CairoDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
  weekday: number; // 0=Sun..6=Sat
}

const CAIRO_PARTS_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function toValidDate(date: Date | string): Date {
  const d = typeof date === 'string' ? new Date(date) : date;
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * Extracts calendar date and wall-clock time components in Africa/Cairo timezone.
 */
export function getCairoDateParts(date: Date | string = new Date()): CairoDateParts {
  const d = toValidDate(date);
  const formatted = CAIRO_PARTS_FORMATTER.formatToParts(d);
  const readPart = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(formatted.find((part) => part.type === type)?.value ?? 0);

  const year = readPart('year');
  const month = readPart('month');
  const day = readPart('day');
  const hour = readPart('hour') % 24;
  const minute = readPart('minute');
  const second = readPart('second');
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return { year, month, day, hour, minute, second, weekday };
}

function getCairoOffsetMs(date: Date): number {
  const parts = getCairoDateParts(date);
  const cairoAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    0
  );
  const wholeSecondsMs = Math.floor(date.getTime() / 1000) * 1000;
  return cairoAsUtc - wholeSecondsMs;
}

/**
 * Converts an Africa/Cairo wall-clock date/time (with Date.UTC overflow support)
 * into a UTC-backed Date instance representing that exact Cairo instant.
 */
export function cairoDateTimeToDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  ms = 0
): Date {
  const nominalUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const offset1 = getCairoOffsetMs(new Date(nominalUtc));
  const pass1 = new Date(nominalUtc - offset1);
  const offset2 = getCairoOffsetMs(pass1);
  if (offset2 !== offset1) {
    return new Date(nominalUtc - offset2);
  }
  return pass1;
}

/**
 * Formats a Date or ISO timestamp as YYYY-MM-DD in Africa/Cairo local calendar.
 */
export function formatCairoDateKey(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return '';
  const { year, month, day } = getCairoDateParts(d);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function startOfCairoDay(date: Date): Date {
  const { year, month, day } = getCairoDateParts(date);
  return cairoDateTimeToDate(year, month, day, 0, 0, 0, 0);
}

export function endOfCairoDay(date: Date): Date {
  const { year, month, day } = getCairoDateParts(date);
  return cairoDateTimeToDate(year, month, day, 23, 59, 59, 999);
}

/**
 * Returns a Date anchored at 12:00 Cairo time shifted by `deltaDays` calendar days.
 */
export function shiftCairoDays(date: Date, deltaDays: number): Date {
  const { year, month, day } = getCairoDateParts(date);
  return cairoDateTimeToDate(year, month, day + deltaDays, 12, 0, 0, 0);
}

/**
 * Returns the start of the Egyptian work week (Saturday 00:00:00.000 Africa/Cairo).
 */
export function startOfCairoWeek(date: Date): Date {
  const { year, month, day, weekday } = getCairoDateParts(date);
  const diff = (weekday + 1) % 7; // Sat->0, Sun->1, ..., Fri->6
  return cairoDateTimeToDate(year, month, day - diff, 0, 0, 0, 0);
}

/**
 * Returns the end of the Egyptian work week (Friday 23:59:59.999 Africa/Cairo).
 */
export function endOfCairoWeek(date: Date): Date {
  const weekStart = startOfCairoWeek(date);
  const { year, month, day } = getCairoDateParts(weekStart);
  return cairoDateTimeToDate(year, month, day + 6, 23, 59, 59, 999);
}

export function startOfCairoMonth(date: Date, monthOffset = 0): Date {
  const { year, month } = getCairoDateParts(date);
  return cairoDateTimeToDate(year, month + monthOffset, 1, 0, 0, 0, 0);
}

export function endOfCairoMonth(date: Date, monthOffset = 0): Date {
  const { year, month } = getCairoDateParts(date);
  return cairoDateTimeToDate(year, month + monthOffset + 1, 0, 23, 59, 59, 999);
}

/**
 * Computes milliseconds until the next Africa/Cairo midnight (+50ms safety buffer).
 */
export function getMsUntilNextCairoMidnight(from: Date = new Date()): number {
  const nextNoon = shiftCairoDays(from, 1);
  const nextMidnight = startOfCairoDay(nextNoon);
  return Math.max(50, nextMidnight.getTime() + 50 - from.getTime());
}

export function hasCairoDateChanged(prev: Date, next: Date): boolean {
  return formatCairoDateKey(prev) !== formatCairoDateKey(next);
}
