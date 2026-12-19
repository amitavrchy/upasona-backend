import { addDays, daysBetween } from '../../common/time/dates.js';
import { addMonths, laterPeriod } from './periods.js';

/** The due date of a dues month ('YYYY-MM' + due day). */
export const dueDateOf = (period: string, dueDay: number) => `${period}-${String(dueDay).padStart(2, '0')}`;

/**
 * Whether today is a reminder day: `offset` days before a month's due day (0 = the due day).
 * Looks at this month's and next month's due dates, so a reminder before an early due day
 * can fall in the previous month.
 */
export function reminderDue(today: string, dueDay: number, offsets: number[]): { offset: number; period: string } | null {
  const thisMonth = today.slice(0, 7);
  for (const period of [thisMonth, addMonths(thisMonth, 1)]) {
    const offset = daysBetween(today, dueDateOf(period, dueDay));
    if (offset >= 0 && offsets.includes(offset)) return { offset, period };
  }
  return null;
}

export type PremiumReason = 'staff' | 'member' | 'free_membership' | 'not_member' | 'membership_inactive' | 'dues_overdue';

export interface PremiumInput {
  /** Membership status, or null when the person has none. */
  status: string | null;
  monthlyFee: number;
  /** Unpaid months, not counting ones a payment under review covers. */
  owedPeriods: string[];
  /** Latest paid month, if any. */
  paidThrough: string | null;
  /** The date the membership began (local), so a new member gets the grace period from joining. */
  joinedOn: string | null;
  currentPeriod: string;
  today: string;
  dueDay: number;
  graceDays: number;
}

export interface PremiumState {
  active: boolean;
  reason: PremiumReason;
  /** Last day premium stays on if nothing more is paid (null = no end). */
  until: string | null;
  /** Days left until `until` (0 on the last day), null when there's no end. */
  daysLeft: number | null;
}

/**
 * Premium follows the dues: an active member has premium while no unpaid month is past its
 * due day plus the grace days. A month's clock starts at its due day, or at joining if later.
 */
export function premiumState(i: PremiumInput): PremiumState {
  const off = (reason: PremiumReason): PremiumState => ({ active: false, reason, until: null, daysLeft: null });
  if (i.status === null) return off('not_member');
  if (i.status !== 'active') return off('membership_inactive');
  if (i.monthlyFee <= 0 && i.owedPeriods.length === 0) return { active: true, reason: 'free_membership', until: null, daysLeft: null };
  const deadline = (period: string) => {
    const due = dueDateOf(period, i.dueDay);
    const start = i.joinedOn && i.joinedOn > due ? i.joinedOn : due;
    return addDays(start, i.graceDays);
  };
  const until = i.owedPeriods.length
    ? [...i.owedPeriods].sort().map(deadline)[0]
    : deadline(addMonths(laterPeriod(i.paidThrough ?? i.currentPeriod, i.currentPeriod), 1));
  const daysLeft = daysBetween(i.today, until);
  if (daysLeft < 0) return { active: false, reason: 'dues_overdue', until, daysLeft: null };
  return { active: true, reason: 'member', until, daysLeft };
}
