import { broadcastStages, nextOccurrence } from './events.logic.js';

const at = (iso: string) => new Date(iso);

describe('weekly events', () => {
  const sadhay = { startsAt: at('2026-12-04T11:00:00Z'), endsAt: at('2026-12-04T12:30:00Z'), recurrence: 'weekly' as const, recurrenceUntil: null, timezone: 'Asia/Dhaka' };

  it('shows the meeting that is on or next', () => {
    expect(nextOccurrence(sadhay, at('2026-12-01T00:00:00Z'))?.startsAt).toEqual(at('2026-12-04T11:00:00Z'));
    expect(nextOccurrence(sadhay, at('2026-12-04T12:00:00Z'))?.startsAt).toEqual(at('2026-12-04T11:00:00Z'));
    expect(nextOccurrence(sadhay, at('2026-12-18T13:00:00Z'))?.startsAt).toEqual(at('2026-12-25T11:00:00Z'));
  });

  it('ends after the last date', () => {
    expect(nextOccurrence({ ...sadhay, recurrenceUntil: '2026-12-11' }, at('2026-12-12T00:00:00Z'))).toBeNull();
    expect(nextOccurrence({ ...sadhay, recurrenceUntil: '2026-12-11' }, at('2026-12-10T00:00:00Z'))?.startsAt).toEqual(at('2026-12-11T11:00:00Z'));
  });

  it('leaves one-off events as they are', () => {
    const once = { ...sadhay, recurrence: 'none' as const };
    expect(nextOccurrence(once, at('2027-01-01T00:00:00Z'))).toEqual({ startsAt: once.startsAt, endsAt: once.endsAt });
  });
});

describe('event pushes', () => {
  it('reminds a division the day before and an hour before a sadhay', () => {
    expect(broadcastStages('sadhay', at('2026-12-25T11:00:00Z'), 'Asia/Dhaka')).toEqual([
      { stage: 'day_before', at: at('2026-12-24T11:00:00Z') },
      { stage: 'hour_before', at: at('2026-12-25T10:00:00Z') },
    ]);
  });

  it('reminds invitees 3 days before, the day before and that morning', () => {
    expect(broadcastStages('onusthan', at('2026-12-25T09:00:00Z'), 'Asia/Dhaka')).toEqual([
      { stage: 'three_days', at: at('2026-12-22T09:00:00Z') },
      { stage: 'day_before', at: at('2026-12-24T09:00:00Z') },
      { stage: 'day_of', at: at('2026-12-25T02:00:00Z') }, // 08:00 Dhaka
    ]);
    // Starting at 07:00 Dhaka: the day-of push goes 2 hours before.
    expect(broadcastStages('onusthan', at('2026-12-25T01:00:00Z'), 'Asia/Dhaka')[2]).toEqual({ stage: 'day_of', at: at('2026-12-24T23:00:00Z') });
  });

  it('leaves other kinds to RSVP reminders', () => {
    expect(broadcastStages('satsang', at('2026-12-25T09:00:00Z'), 'Asia/Dhaka')).toEqual([]);
  });
});
