import type { LocalizedText } from '../../common/localized.js';

export interface SessionRow {
  date: string;
  regionId: string | null;
  regionName: LocalizedText | null;
  present: number;
  guests: number;
  /** Active members the meeting was for. */
  expected: number;
}
export interface Totals {
  meetings: number;
  present: number;
  guests: number;
  /** Members present as a share of those expected, 0–100. */
  rate: number;
}

const percent = (present: number, expected: number) => (expected ? Math.min(100, Math.round((present / expected) * 100)) : 0);

function totals(rows: SessionRow[]): Totals {
  const present = rows.reduce((n, r) => n + r.present, 0);
  return { meetings: rows.length, present, guests: rows.reduce((n, r) => n + r.guests, 0), rate: percent(present, rows.reduce((n, r) => n + r.expected, 0)) };
}

function groupBy<K>(rows: SessionRow[], key: (r: SessionRow) => K): [K, SessionRow[]][] {
  const map = new Map<K, SessionRow[]>();
  for (const r of rows) map.set(key(r), [...(map.get(key(r)) ?? []), r]);
  return [...map];
}

/** Attendance totals over a period, by month (oldest first) and by division (busiest first). */
export function summarize(rows: SessionRow[]) {
  return {
    totals: totals(rows),
    byMonth: groupBy(rows, (r) => r.date.slice(0, 7))
      .map(([month, list]) => ({ month, ...totals(list) }))
      .sort((a, b) => a.month.localeCompare(b.month)),
    byDivision: groupBy(rows, (r) => r.regionId)
      .map(([regionId, list]) => ({ regionId, name: list[0].regionName, ...totals(list) }))
      .sort((a, b) => b.rate - a.rate),
  };
}

/** Per month, what a member did in upasona: sessions done and skipped, late ones, minutes and days. */
export function upasonaMonths(logs: { date: string; status: 'completed' | 'skipped'; late: boolean; durationSeconds: number }[], months: string[]) {
  return months.map((month) => {
    const list = logs.filter((l) => l.date.startsWith(month));
    const done = list.filter((l) => l.status === 'completed');
    return {
      month,
      completed: done.length,
      skipped: list.length - done.length,
      late: done.filter((l) => l.late).length,
      minutes: Math.round(done.reduce((n, l) => n + l.durationSeconds, 0) / 60),
      activeDays: new Set(done.map((l) => l.date)).size,
    };
  });
}
