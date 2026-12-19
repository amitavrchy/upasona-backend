import { conductStreaks, conductSummary, editableDate } from './conduct.logic.js';

describe('conduct tracker outcome', () => {
  const items = ['a', 'b', 'c', 'd'];

  it('counts the month up to today', () => {
    const logs = [
      { date: '2026-12-01', done: ['a', 'b', 'c', 'd'] },
      { date: '2026-12-02', done: ['a', 'b'] },
      { date: '2026-12-04', done: ['a', 'gone'] },
    ];
    const s = conductSummary(items, logs, '2026-12', '2026-12-04');
    expect(s).toMatchObject({ daysCounted: 4, fullDays: 1, activeDays: 3, percent: 44, today: { done: 1, total: 4, percent: 25 } });
    expect(s.perItem).toEqual({ a: 3, b: 2, c: 1, d: 1 });
  });

  it('counts a past month in full', () => {
    expect(conductSummary(items, [], '2026-11', '2026-12-04').daysCounted).toBe(30);
    expect(conductSummary(items, [], '2027-02', '2027-03-01').daysCounted).toBe(28);
  });

  it('counts streaks of days with any practice', () => {
    const logs = [
      { date: '2026-12-01', done: ['a'] },
      { date: '2026-12-02', done: ['a'] },
      { date: '2026-12-03', done: [] },
      { date: '2026-12-04', done: ['b'] },
    ];
    expect(conductStreaks(logs, '2026-12-05')).toEqual({ current: 1, longest: 2 });
  });

  it('lets today and the past two months be filled in', () => {
    expect(editableDate('2026-12-04', '2026-12-04')).toBe(true);
    expect(editableDate('2026-12-05', '2026-12-04')).toBe(false);
    expect(editableDate('2026-10-01', '2026-12-04')).toBe(false);
  });
});
