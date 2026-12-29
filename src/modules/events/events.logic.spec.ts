import { broadcastStages, nextOccurrence, occurrenceDates } from './events.logic.js';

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

describe('monthly events', () => {
  const monthly = { startsAt: at('2026-01-31T11:00:00Z'), endsAt: at('2026-01-31T12:30:00Z'), recurrence: 'monthly' as const, recurrenceUntil: null, timezone: 'Asia/Dhaka' };

  it('meets on the same day each month and skips months without it', () => {
    expect(occurrenceDates(monthly, '2026-01-01', '2026-08-31')).toEqual(['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31', '2026-08-31']);
    expect(nextOccurrence(monthly, at('2026-02-01T00:00:00Z'))?.startsAt).toEqual(at('2026-03-31T11:00:00Z'));
    expect(nextOccurrence(monthly, at('2026-03-31T12:00:00Z'))?.startsAt).toEqual(at('2026-03-31T11:00:00Z'));
    expect(nextOccurrence(monthly, at('2031-06-15T00:00:00Z'))?.startsAt).toEqual(at('2031-07-31T11:00:00Z'));
  });

  it('keeps the local time when the clocks change, and stops at the last date', () => {
    const london = { ...monthly, startsAt: at('2026-01-10T18:00:00Z'), endsAt: at('2026-01-10T19:00:00Z'), timezone: 'Europe/London', recurrenceUntil: '2026-07-10' };
    expect(nextOccurrence(london, at('2026-06-20T00:00:00Z'))?.startsAt).toEqual(at('2026-07-10T17:00:00Z'));
    expect(nextOccurrence(london, at('2026-07-11T00:00:00Z'))).toBeNull();
    expect(occurrenceDates(london, '2026-06-01', '2026-12-31')).toEqual(['2026-06-10', '2026-07-10']);
  });
});

describe('occurrence dates', () => {
  it('lists the local dates of a weekly event in a period', () => {
    // 20:00 UTC on Friday is Saturday in Dhaka.
    const weekly = { startsAt: at('2026-12-04T20:00:00Z'), endsAt: at('2026-12-04T21:00:00Z'), recurrence: 'weekly' as const, recurrenceUntil: null, timezone: 'Asia/Dhaka' };
    expect(occurrenceDates(weekly, '2026-12-05', '2026-12-25')).toEqual(['2026-12-05', '2026-12-12', '2026-12-19']);
    expect(occurrenceDates(weekly, '2026-11-01', '2026-12-04')).toEqual([]);
    expect(occurrenceDates({ ...weekly, recurrence: 'none' }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-05']);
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
