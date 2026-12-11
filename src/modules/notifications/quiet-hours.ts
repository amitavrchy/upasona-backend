/** Local "HH:MM" for a timezone at a given instant. */
export function localHm(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hour12: false }).format(at);
  }
}

/** Is hm inside [start, end)? Handles windows that cross midnight (22:00–05:00). */
export function inRange(hm: string, start: string, end: string): boolean {
  const s = start.slice(0, 5);
  const e = end.slice(0, 5);
  if (s === e) return false;
  return s < e ? hm >= s && hm < e : hm >= s || hm < e;
}
