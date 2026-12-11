import { addDays } from './dates.js';

export interface Streaks {
  current: number;
  longest: number;
}

/**
 * Current and longest run of consecutive practice days. Today not done yet doesn't break
 * the current streak: it still counts back from yesterday until the day ends.
 */
export function computeStreaks(days: Iterable<string>, today: string): Streaks {
  const set = new Set(days);
  let current = 0;
  let cursor = set.has(today) ? today : addDays(today, -1);
  while (set.has(cursor)) {
    current++;
    cursor = addDays(cursor, -1);
  }

  let longest = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of [...set].sort()) {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = d;
  }
  return { current, longest: Math.max(longest, current) };
}
