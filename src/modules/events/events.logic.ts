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

/**
 * The occurrence that is on now or comes next: the event itself, or for a weekly event the first
 * week whose end is still ahead. Null when a weekly series is over.
 */
export function nextOccurrence(e: Schedule, now = new Date()): { startsAt: Date; endsAt: Date } | null {
  if (e.recurrence !== 'weekly') return { startsAt: e.startsAt, endsAt: e.endsAt };
  const weeks = Math.max(0, Math.ceil((now.getTime() - e.endsAt.getTime()) / WEEK));
  const startsAt = new Date(e.startsAt.getTime() + weeks * WEEK);
  if (e.recurrenceUntil && localDate(e.timezone, startsAt) > e.recurrenceUntil) return null;
  return { startsAt, endsAt: new Date(e.endsAt.getTime() + weeks * WEEK) };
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
