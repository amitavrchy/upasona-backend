import { addDays, dateRange, daysBetween } from '../../common/time/dates.js';
import { computeStreaks } from '../../common/time/streaks.js';

export interface DayLog {
  date: string;
  done: string[];
}

/**
 * The tracker's outcome over a month (or the part of it up to today): how much was done, full
 * days (every item), active days (at least one) and streaks of active days.
 */
export function conductSummary(itemKeys: string[], logs: DayLog[], month: string, today: string) {
  const total = itemKeys.length;
  const keys = new Set(itemKeys);
  const first = `${month}-01`;
  const lastOfMonth = addDays(`${nextMonth(month)}-01`, -1);
  const last = today < lastOfMonth ? today : lastOfMonth;
  const days = first <= last ? dateRange(first, last) : [];
  const byDate = new Map(logs.map((l) => [l.date, l.done.filter((k) => keys.has(k))]));
  let doneCount = 0;
  let fullDays = 0;
  let activeDays = 0;
  const perItem: Record<string, number> = Object.fromEntries(itemKeys.map((k) => [k, 0]));
  for (const d of days) {
    const done = byDate.get(d) ?? [];
    doneCount += done.length;
    if (done.length) activeDays++;
    if (total && done.length >= total) fullDays++;
    for (const k of done) perItem[k]++;
  }
  const possible = total * days.length;
  const todayDone = byDate.get(today)?.length ?? 0;
  return {
    month,
    daysCounted: days.length,
    percent: possible ? Math.round((doneCount / possible) * 100) : 0,
    fullDays,
    activeDays,
    perItem,
    today: { done: todayDone, total, percent: total ? Math.round((todayDone / total) * 100) : 0 },
  };
}

export function nextMonth(month: string) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Streaks over days with at least one item done. */
export function conductStreaks(logs: DayLog[], today: string) {
  return computeStreaks(logs.filter((l) => l.done.length > 0).map((l) => l.date), today);
}

/** A day may be filled in from the start of last month up to today (not ahead). */
export function editableDate(date: string, today: string) {
  return date <= today && daysBetween(date, today) <= 62;
}
