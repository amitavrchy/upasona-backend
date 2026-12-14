import { pushBody } from '../donations/donations.appeals.js';
import { moneyText } from './membership.service.js';
import { addMonths, dayOfMonth, laterPeriod, period, periodOf, periodRange } from './periods.js';

describe('dues months', () => {
  it('moves across years both ways', () => {
    expect(addMonths('2026-11', 2)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-05', 0)).toBe('2026-05');
    expect(addMonths('2026-12', -24)).toBe('2024-12');
  });

  it('lists months inclusively and validates the format', () => {
    expect(periodRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(periodRange('2027-02', '2026-11')).toEqual([]);
    expect(laterPeriod('2026-09', '2026-10')).toBe('2026-10');
    expect(period.safeParse('2026-13').success).toBe(false);
    expect(period.safeParse('2026-1').success).toBe(false);
    expect(period.safeParse('2026-01').success).toBe(true);
  });

  it('counts the month and day in the organisation’s time zone', () => {
    // 20:00 UTC on 31 Dec is already 1 Jan in Dhaka.
    const at = new Date('2026-12-31T20:00:00Z');
    expect(periodOf(at, 'Asia/Dhaka')).toBe('2027-01');
    expect(periodOf(at, 'UTC')).toBe('2026-12');
    expect(dayOfMonth(at, 'Asia/Dhaka')).toBe(1);
  });

  it('formats amounts and shortens push text', () => {
    expect(moneyText(25000, 'BDT')).toBe('250 BDT');
    expect(moneyText(25050, 'BDT')).toBe('250.50 BDT');
    expect(pushBody('short   text\nhere')).toBe('short text here');
    const long = pushBody('a '.repeat(200));
    expect(long.length).toBeLessThanOrEqual(180);
    expect(long.endsWith('…')).toBe(true);
  });
});
