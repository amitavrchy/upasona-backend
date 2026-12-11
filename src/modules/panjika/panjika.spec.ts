import { dateRange } from '../../common/time/dates.js';
import { hashPin, verifyPin } from '../kids/kids.service.js';
import { normalizeLatin, rashiOfPada, suggestFromName } from '../names/names.logic.js';
import { computeDay, rahuKaal, specialDays } from './panjika.astro.js';
import { eventsFor } from './panjika.reminders.js';
import { presentDay } from './panjika.service.js';

const dhaka = { latitude: 23.8103, longitude: 90.4125, timezone: 'Asia/Dhaka' };

describe('panjika astronomy', () => {
  it('finds Purnima on the full-moon day (3 Mar 2026, lunar eclipse) with its end time', () => {
    const d = computeDay('2026-03-03', dhaka);
    expect(d.tithi).toBe(15);
    expect(d.paksha).toBe('shukla');
    expect(d.special).toEqual(['purnima']);
    // Full moon at 11:38 UTC.
    expect(Math.abs(Date.parse(d.tithiEndsAt!) - Date.parse('2026-03-03T11:38:00Z'))).toBeLessThan(5 * 60_000);
    expect(d.sunrise! < d.sunset!).toBe(true);
  });

  it('marks 24–26 Ekadashis, 12–13 Purnimas and Amavasyas in a year, never two days running', () => {
    const days = dateRange('2026-01-01', '2026-12-31').map((d) => computeDay(d, dhaka));
    const count = (k: string) => days.filter((d) => d.special.includes(k as never)).length;
    expect(count('ekadashi')).toBeGreaterThanOrEqual(24);
    expect(count('ekadashi')).toBeLessThanOrEqual(26);
    for (const k of ['purnima', 'amavasya']) {
      expect(count(k)).toBeGreaterThanOrEqual(12);
      expect(count(k)).toBeLessThanOrEqual(13);
    }
    days.slice(1).forEach((d, i) => {
      for (const k of d.special) expect(days[i].special).not.toContain(k);
    });
    expect(days.every((d) => d.nakshatra >= 1 && d.nakshatra <= 27 && d.tithis[0].number === d.tithi)).toBe(true);
  });

  it('places Rahu kaal in the weekday segment of daytime', () => {
    const rise = new Date('2026-03-03T00:00:00Z');
    const set = new Date('2026-03-03T12:00:00Z'); // 12 h day → 90-minute parts
    expect(rahuKaal(rise, set, 2).start.toISOString()).toBe('2026-03-03T09:00:00.000Z'); // Tuesday: 7th part
    expect(rahuKaal(rise, set, 1).start.toISOString()).toBe('2026-03-03T01:30:00.000Z'); // Monday: 2nd part
    expect(rahuKaal(rise, set, 0).end.toISOString()).toBe('2026-03-03T12:00:00.000Z'); // Sunday: last part
  });

  it('counts a vriddhi tithi once and includes a kshaya tithi', () => {
    const next = new Date('2026-01-02T00:00:00Z');
    expect(specialDays(11, 11, [{ number: 11, endsAt: null }], next)).toEqual([]);
    expect(specialDays(10, 9, [{ number: 10, endsAt: '2026-01-01T03:00:00Z' }, { number: 11, endsAt: '2026-01-01T22:00:00Z' }, { number: 12, endsAt: null }], next)).toEqual(['ekadashi']);
  });

  it('computes polar days without sunrise safely', () => {
    const d = computeDay('2026-12-21', { latitude: 78.2, longitude: 15.6, timezone: 'Arctic/Longyearbyen' });
    expect(d.sunrise).toBeNull();
    expect(d.rahuKaalStart).toBeNull();
    expect(d.tithi).toBeGreaterThanOrEqual(1);
  });

  it('selects reminder events from user settings', () => {
    const c = computeDay('2026-03-03', dhaka);
    const day = presentDay({ ...c, sunrise: null, sunset: null, moonrise: null, moonset: null, tithiEndsAt: null, nakshatraEndsAt: null, rahuKaalStart: null, rahuKaalEnd: null, source: 'computed', note: null }, [
      { id: 'f1', slug: 'holi', name: { bn: 'দোলযাত্রা' }, description: null, kind: 'festival', tradition: 'general', imageUrl: null, date: '2026-03-03', endDate: null, note: null, license: 'x', attribution: null },
    ]);
    const base = { festivals: 'none' as const, ekadashi: false, purnima: false, amavasya: false };
    expect(eventsFor(day, base, new Set())).toEqual([]);
    expect(eventsFor(day, { ...base, purnima: true }, new Set())).toHaveLength(1);
    expect(eventsFor(day, { ...base, festivals: 'subscribed' }, new Set())).toHaveLength(0);
    expect(eventsFor(day, { ...base, festivals: 'subscribed' }, new Set(['f1']))).toEqual([{ bn: 'দোলযাত্রা' }]);
    expect(eventsFor(day, { ...base, festivals: 'all', purnima: true }, new Set())).toHaveLength(2);
  });
});

describe('baby name syllables', () => {
  it('normalizes diacritics', () => {
    expect(normalizeLatin('Ānanda Śrī')).toBe('anandasri');
  });
  it('maps names to nakshatras and rashis by their first syllable', () => {
    expect(suggestFromName('Chhavi')).toEqual({ nakshatras: [6], rashis: [3] }); // Ardra, Mithuna
    expect(suggestFromName('Kavya')).toEqual({ nakshatras: [5], rashis: [3] }); // Mrigashira pada 3
    expect(suggestFromName('Aarav')).toEqual({ nakshatras: [3], rashis: [1] }); // Krittika pada 1 → Mesha
    expect(suggestFromName('Tanvi').nakshatras).toEqual([11, 15]); // "Ta" in both
    expect(suggestFromName('Xyz')).toEqual({ nakshatras: [], rashis: [] });
  });
  it('spreads 108 padas over 12 rashis', () => {
    expect(rashiOfPada(1, 1)).toBe(1);
    expect(rashiOfPada(3, 1)).toBe(1);
    expect(rashiOfPada(3, 2)).toBe(2);
    expect(rashiOfPada(27, 4)).toBe(12);
  });
});

describe('parental PIN', () => {
  it('hashes with a salt and verifies', async () => {
    const a = await hashPin('2468');
    expect(a).not.toBe(await hashPin('2468'));
    expect(await verifyPin('2468', a)).toBe(true);
    expect(await verifyPin('1357', a)).toBe(false);
    expect(await verifyPin('2468', 'garbage')).toBe(false);
  });
});
