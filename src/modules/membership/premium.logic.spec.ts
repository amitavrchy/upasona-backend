import { premiumState, reminderDue, type PremiumInput } from './premium.logic.js';

describe('dues reminder days', () => {
  it('fires 5 and 2 days before the due day and on it', () => {
    const offsets = [5, 2, 0];
    expect(reminderDue('2026-12-05', 10, offsets)).toEqual({ offset: 5, period: '2026-12' });
    expect(reminderDue('2026-12-08', 10, offsets)).toEqual({ offset: 2, period: '2026-12' });
    expect(reminderDue('2026-12-10', 10, offsets)).toEqual({ offset: 0, period: '2026-12' });
    expect(reminderDue('2026-12-09', 10, offsets)).toBeNull();
    expect(reminderDue('2026-12-11', 10, offsets)).toBeNull();
  });

  it('reaches into last month for an early due day', () => {
    expect(reminderDue('2026-12-29', 3, [5])).toEqual({ offset: 5, period: '2027-01' });
    expect(reminderDue('2027-01-01', 3, [2])).toEqual({ offset: 2, period: '2027-01' });
  });
});

describe('premium from dues', () => {
  const base: PremiumInput = { status: 'active', monthlyFee: 10000, owedPeriods: [], paidThrough: '2026-12', joinedOn: '2026-01-01', currentPeriod: '2026-12', today: '2026-12-18', dueDay: 10, graceDays: 15 };

  it('is off without an active membership', () => {
    expect(premiumState({ ...base, status: null })).toMatchObject({ active: false, reason: 'not_member' });
    expect(premiumState({ ...base, status: 'suspended' })).toMatchObject({ active: false, reason: 'membership_inactive' });
  });

  it('is on when paid, until next month’s due day plus grace', () => {
    expect(premiumState(base)).toEqual({ active: true, reason: 'member', until: '2027-01-25', daysLeft: 38 });
  });

  it('stays on for the grace days after an unpaid due day, then goes', () => {
    const owing = { ...base, owedPeriods: ['2026-12'], paidThrough: '2026-11' };
    expect(premiumState({ ...owing, today: '2026-12-25' })).toMatchObject({ active: true, until: '2026-12-25', daysLeft: 0 });
    expect(premiumState({ ...owing, today: '2026-12-26' })).toMatchObject({ active: false, reason: 'dues_overdue', until: '2026-12-25' });
  });

  it('gives a new member the grace days from joining', () => {
    const joined = { ...base, owedPeriods: ['2026-12'], paidThrough: null, joinedOn: '2026-12-18' };
    expect(premiumState(joined)).toMatchObject({ active: true, until: '2027-01-02', daysLeft: 15 });
  });

  it('is free for a membership without dues', () => {
    expect(premiumState({ ...base, monthlyFee: 0, paidThrough: null })).toEqual({ active: true, reason: 'free_membership', until: null, daysLeft: null });
  });
});
