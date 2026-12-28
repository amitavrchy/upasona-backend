import { computeStreaks } from '../../common/time/streaks.js';
import { addDays, dateRange, localDate } from '../../common/time/dates.js';
import { withoutDefaults } from '../../common/content/admin-crud.factory.js';
import { z } from 'zod';
import { validateRows } from './upasona.admin.service.js';
import { planReminders } from './upasona.reminders.js';
import { DEFAULT_SLOT_PREFS, weekdayOf } from './upasona.schema.js';
import { sunTimes } from '../panjika/panjika.astro.js';
import { alarmAt, dayStatus, sunSlot } from './upasona.service.js';

describe('upasona logic', () => {
  const entry = { time: '05:30', startsAt: '2026-12-10T23:30:00.000Z' }; // 05:30 Asia/Dhaka

  it('applies the offset and clamps into the window', () => {
    expect(alarmAt(entry, { offsetMinutes: 0, window: null }).toISOString()).toBe('2026-12-10T23:30:00.000Z');
    expect(alarmAt(entry, { offsetMinutes: -15, window: null }).toISOString()).toBe('2026-12-10T23:15:00.000Z');
    expect(alarmAt(entry, { offsetMinutes: -60, window: { start: '05:00', end: '07:00' } }).toISOString()).toBe('2026-12-10T23:00:00.000Z');
    expect(alarmAt(entry, { offsetMinutes: 0, window: { start: '06:00', end: '07:00' } }).toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it('colours days green, yellow, red, skipped and pending', () => {
    expect(dayStatus(2, 0, 2, false)).toBe('green');
    expect(dayStatus(1, 0, 2, false)).toBe('yellow');
    expect(dayStatus(0, 0, 2, false)).toBe('red');
    expect(dayStatus(0, 0, 2, true)).toBe('pending');
    expect(dayStatus(1, 1, 2, false)).toBe('green');
    expect(dayStatus(0, 2, 2, false)).toBe('skipped');
  });

  it('computes current and longest streaks', () => {
    const today = '2026-12-11';
    expect(computeStreaks(['2026-12-09', '2026-12-10', '2026-12-11'], today)).toEqual({ current: 3, longest: 3 });
    // Today not done yet keeps yesterday's streak alive.
    expect(computeStreaks(['2026-12-09', '2026-12-10'], today).current).toBe(2);
    expect(computeStreaks(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-08'], today)).toEqual({ current: 0, longest: 4 });
  });

  it('handles dates in time zones', () => {
    expect(localDate('Asia/Dhaka', new Date('2026-12-10T19:00:00Z'))).toBe('2026-12-11');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(dateRange('2026-02-27', '2026-03-01')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
  });

  it('plans pre-reminder, backup alarm and missed nudge, skipping done sessions', () => {
    const now = Date.parse('2026-12-10T20:00:00Z');
    const schedule = [
      { date: '2026-12-11', slot: 'morning' as const, time: '05:30', windowMinutes: 60, startsAtEpoch: Date.parse('2026-12-10T23:30:00Z') / 1000 },
      { date: '2026-12-11', slot: 'evening' as const, time: '17:30', windowMinutes: 60, startsAtEpoch: Date.parse('2026-12-11T11:30:00Z') / 1000 },
    ];
    const settings = { morning: DEFAULT_SLOT_PREFS, evening: DEFAULT_SLOT_PREFS, missedNudge: true };
    const plan = planReminders({ userId: 'u', settings, schedule, done: new Set(['2026-12-11|evening']), preMinutes: 10, nudgeDelayMinutes: 90 }, now);
    expect(plan.map((p) => `${p.kind}@${p.fireAt.toISOString()}`).sort()).toEqual([
      'alarm@2026-12-10T23:30:00.000Z',
      'missed@2026-12-11T02:00:00.000Z',
      'pre@2026-12-10T23:20:00.000Z',
    ]);
  });

  it('rings only on the chosen weekdays', () => {
    const now = Date.parse('2026-12-10T20:00:00Z');
    // 2026-12-11 is a Friday (5).
    expect(weekdayOf('2026-12-11')).toBe(5);
    const schedule = [{ date: '2026-12-11', slot: 'morning' as const, time: '05:30', windowMinutes: 60, startsAtEpoch: Date.parse('2026-12-10T23:30:00Z') / 1000 }];
    const plan = (days: number[]) =>
      planReminders({ userId: 'u', settings: { morning: { ...DEFAULT_SLOT_PREFS, days }, evening: DEFAULT_SLOT_PREFS, missedNudge: true }, schedule, done: new Set(), preMinutes: 10, nudgeDelayMinutes: 90 }, now);
    expect(plan([5])).toHaveLength(3);
    expect(plan([0, 6])).toEqual([]);
    expect(plan([])).toEqual([]);
  });

  it('rings the pre-reminder as early as the person chose', () => {
    const now = Date.parse('2026-12-10T20:00:00Z');
    const schedule = [{ date: '2026-12-11', slot: 'morning' as const, time: '05:30', windowMinutes: 60, startsAtEpoch: Date.parse('2026-12-10T23:30:00Z') / 1000 }];
    const morning = { ...DEFAULT_SLOT_PREFS, offsetMinutes: -60, preReminderMinutes: 45 };
    const plan = planReminders({ userId: 'u', settings: { morning, evening: DEFAULT_SLOT_PREFS, missedNudge: false }, schedule, done: new Set(), preMinutes: 10, nudgeDelayMinutes: 90 }, now);
    expect(plan.map((p) => `${p.kind}@${p.fireAt.toISOString()}`).sort()).toEqual(['alarm@2026-12-10T22:30:00.000Z', 'pre@2026-12-10T21:45:00.000Z']);
  });

  it('validates a timetable', () => {
    const issues = validateRows(
      [
        { date: '2026-12-11', slot: 'morning', time: '18:00', windowMinutes: 60, sessionId: null },
        { date: '2026-12-11', slot: 'evening', time: '17:30', windowMinutes: 60, sessionId: 's1' },
      ],
      ['2026-12-11', '2026-12-12'],
      new Map([['s1', 'draft']]),
      { morning: true, evening: true },
    );
    expect(issues.map((i) => i.code).sort()).toEqual(['missing_slot', 'missing_slot', 'order', 'session_unpublished']);
  });

  it('builds PATCH schemas without defaults', () => {
    const s = withoutDefaults(z.object({ a: z.string(), t: z.enum(['x', 'y']).default('x') }));
    expect(s.parse({})).toEqual({});
    expect(s.parse({ t: 'y' })).toEqual({ t: 'y' });
  });
});

describe('upasona times by the sun', () => {
  const dhaka = { latitude: 23.8103, longitude: 90.4125, timezone: 'Asia/Dhaka' };
  const hm = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit' }).format(d);
  const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));

  it('agrees with the published sunrise and sunset of Dhaka in winter and summer', () => {
    for (const [date, rise, set] of [
      ['2026-01-01', '06:41', '17:24'],
      ['2026-06-21', '05:11', '18:49'],
    ]) {
      const s = sunTimes(date, dhaka);
      expect(Math.abs(minutes(hm(s.sunrise!)) - minutes(rise))).toBeLessThanOrEqual(2);
      expect(Math.abs(minutes(hm(s.sunset!)) - minutes(set))).toBeLessThanOrEqual(2);
    }
  });

  it('is earlier in the east: Sylhet before Rajshahi', () => {
    const sylhet = sunTimes('2026-12-28', { ...dhaka, latitude: 24.8949, longitude: 91.8687 }).sunrise!;
    const rajshahi = sunTimes('2026-12-28', { ...dhaka, latitude: 24.3745, longitude: 88.6042 }).sunrise!;
    expect(rajshahi.getTime() - sylhet.getTime()).toBeGreaterThan(8 * 60_000);
  });

  it('moves by the offset and drops the seconds', () => {
    const s = sunSlot('sunrise', new Date('2026-12-28T00:38:41Z'), -30, 'Asia/Dhaka');
    expect(s).toEqual({ time: '06:08', startsAtEpoch: Date.parse('2026-12-28T00:08:00Z') / 1000, sun: { event: 'sunrise', at: '2026-12-28T00:38:00.000Z', offsetMinutes: -30 } });
  });

  it('has none in the polar night', () => {
    expect(sunTimes('2026-12-21', { latitude: 78.2, longitude: 15.6, timezone: 'Arctic/Longyearbyen' })).toEqual({ sunrise: null, sunset: null });
  });
});

describe('PATCH schema refinements', () => {
  it('keeps object-level checks', async () => {
    const { rejectOutOfScope } = await import('../../common/scope/out-of-scope.js');
    const s = withoutDefaults(z.object({ title: z.string(), n: z.number().default(1) }).partial().superRefine(rejectOutOfScope(['title'])));
    expect(s.safeParse({ title: 'Vishnu Purana' }).success).toBe(false);
    expect(s.safeParse({ title: 'Bhagavad Gita' }).data).toEqual({ title: 'Bhagavad Gita' });
  });
});
