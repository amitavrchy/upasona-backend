import { yearFrom } from './committees.service.js';
import { summarize, upasonaMonths } from './songothon.logic.js';

const row = (date: string, regionId: string | null, present: number, expected: number, guests = 0) => ({ date, regionId, regionName: null, present, expected, guests });

describe('attendance totals', () => {
  it('adds up by month and division, with the share of members who came', () => {
    const r = summarize([row('2026-12-04', 'a', 6, 10, 2), row('2026-12-11', 'a', 4, 10), row('2026-11-06', 'b', 5, 5)]);
    expect(r.totals).toEqual({ meetings: 3, present: 15, guests: 2, rate: 60 });
    expect(r.byMonth).toEqual([
      { month: '2026-11', meetings: 1, present: 5, guests: 0, rate: 100 },
      { month: '2026-12', meetings: 2, present: 10, guests: 2, rate: 50 },
    ]);
    expect(r.byDivision.map((d) => [d.regionId, d.rate])).toEqual([['b', 100], ['a', 50]]);
  });

  it('never divides by zero or passes 100%', () => {
    expect(summarize([]).totals.rate).toBe(0);
    expect(summarize([row('2026-12-04', null, 3, 0)]).totals.rate).toBe(0);
    expect(summarize([row('2026-12-04', null, 3, 2)]).totals.rate).toBe(100);
  });
});

describe('upasona by month', () => {
  it('counts sessions, minutes and distinct days', () => {
    const log = (date: string, status: 'completed' | 'skipped', late = false) => ({ date, status, late, durationSeconds: 900 });
    expect(upasonaMonths([log('2026-12-01', 'completed'), log('2026-12-01', 'completed', true), log('2026-12-02', 'skipped')], ['2026-11', '2026-12'])).toEqual([
      { month: '2026-11', completed: 0, skipped: 0, late: 0, minutes: 0, activeDays: 0 },
      { month: '2026-12', completed: 2, skipped: 1, late: 1, minutes: 30, activeDays: 1 },
    ]);
  });
});

describe('a one-year term', () => {
  it('ends the day before the anniversary', () => {
    expect(yearFrom('2027-01-01')).toBe('2027-12-31');
    expect(yearFrom('2026-07-15')).toBe('2027-07-14');
    expect(yearFrom('2028-02-29')).toBe('2029-02-28');
  });
});
