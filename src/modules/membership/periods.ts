import { z } from 'zod';
import { localDate } from '../../common/time/dates.js';

/** A dues month, 'YYYY-MM'. */
export const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

/** The month a moment falls in, in the organisation's time zone. */
export function periodOf(at: Date, timezone: string): string {
  return localDate(timezone, at).slice(0, 7);
}

export function addMonths(p: string, n: number): string {
  const [y, m] = p.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Months from a to b, inclusive (empty when b is before a). */
export function periodRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let p = from; p <= to && out.length < 1200; p = addMonths(p, 1)) out.push(p);
  return out;
}

export const laterPeriod = (a: string, b: string) => (a > b ? a : b);

/** Day of the month a moment falls on, in a time zone. */
export function dayOfMonth(at: Date, timezone: string): number {
  return Number(localDate(timezone, at).slice(8, 10));
}
