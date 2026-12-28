import { localDate, zonedInstant } from '../../common/time/dates.js';
import type { EventKind, Recurrence } from './events.schema.js';

const WEEK = 7 * 86_400_000;
const HOUR = 3_600_000;

export interface Schedule {
  startsAt: Date;
  endsAt: Date;
  recurrence: Recurrence;
  recurrenceUntil: string | null;
  timezone: string;
}

/** The nth meeting of a repeating event (0 = the first); null when that month has no such day. */
function meeting(e: Schedule, n: number): { startsAt: Date; endsAt: Date } | null {
  const length = e.endsAt.getTime() - e.startsAt.getTime();
  if (n === 0) return { startsAt: e.startsAt, endsAt: e.endsAt };
  if (e.recurrence === 'weekly') {
    const t = e.startsAt.getTime() + n * WEEK;
    return { startsAt: new Date(t), endsAt: new Date(t + length) };
  }
  // Monthly keeps the local day and time, across daylight saving too.
  const [y, m, d] = localDate(e.timezone, e.startsAt).split('-').map(Number);
  const month = m - 1 + n;
  if (d > new Date(Date.UTC(y, month + 1, 0)).getUTCDate()) return null;
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: e.timezone }).format(e.startsAt);
  const startsAt = zonedInstant(new Date(Date.UTC(y, month, d)).toISOString().slice(0, 10), time, e.timezone);
  return { startsAt, endsAt: new Date(startsAt.getTime() + length) };
}

/** The first meeting number worth looking at for a moment (never past it). */
function firstMeeting(e: Schedule, at: Date): number {
  const ahead = at.getTime() - e.endsAt.getTime();
  if (ahead <= 0) return 0;
  return Math.max(0, e.recurrence === 'weekly' ? Math.floor(ahead / WEEK) : Math.floor(ahead / (31 * 86_400_000)) - 1);
}

/** The local dates an event meets on between two dates (inclusive). */
export function occurrenceDates(e: Schedule, from: string, to: string): string[] {
  if (e.recurrence === 'none') {
    const d = localDate(e.timezone, e.startsAt);
    return d >= from && d <= to ? [d] : [];
  }
  const last = e.recurrenceUntil && e.recurrenceUntil < to ? e.recurrenceUntil : to;
  const out: string[] = [];
  for (let n = firstMeeting(e, new Date(`${from}T00:00:00Z`)); out.length < 1000; n++) {
    const m = meeting(e, n);
    if (!m) continue;
    const d = localDate(e.timezone, m.startsAt);
    if (d > last) break;
    if (d >= from) out.push(d);
  }
  return out;
}

/**
 * The occurrence that is on now or comes next: the event itself, or for a repeating event the
 * first meeting whose end is still ahead. Null when the series is over.
 */
export function nextOccurrence(e: Schedule, now = new Date()): { startsAt: Date; endsAt: Date } | null {
  if (e.recurrence === 'none') return { startsAt: e.startsAt, endsAt: e.endsAt };
  for (let n = firstMeeting(e, now); ; n++) {
    const m = meeting(e, n);
    if (!m || m.endsAt < now) continue;
    return e.recurrenceUntil && localDate(e.timezone, m.startsAt) > e.recurrenceUntil ? null : m;
  }
}

export type BroadcastStage = 'three_days' | 'day_before' | 'hour_before' | 'day_of';

/**
 * When everyone concerned gets a push about an event:
 * - sadhay (the division's gathering): the day before (24 h ahead) and 1 hour before;
 * - onusthan: 3 days before, the day before, and on the day (08:00 local, or 2 hours before an earlier start).
 * Other kinds remind only the people who RSVPed (see the RSVP reminder).
 */
export function broadcastStages(kind: EventKind, startsAt: Date, timezone: string): { stage: BroadcastStage; at: Date }[] {
  const t = startsAt.getTime();
  if (kind === 'sadhay') {
    return [
      { stage: 'day_before', at: new Date(t - 24 * HOUR) },
      { stage: 'hour_before', at: new Date(t - HOUR) },
    ];
  }
  if (kind === 'onusthan') {
    const morning = zonedInstant(localDate(timezone, startsAt), '08:00', timezone);
    const dayOf = morning.getTime() <= t - HOUR ? morning : new Date(t - 2 * HOUR);
    return [
      { stage: 'three_days', at: new Date(t - 72 * HOUR) },
      { stage: 'day_before', at: new Date(t - 24 * HOUR) },
      { stage: 'day_of', at: dayOf },
    ];
  }
  return [];
}
