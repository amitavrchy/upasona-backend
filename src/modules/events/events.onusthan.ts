import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { isUniqueViolation } from '../../db/errors.js';
import { memberOf } from '../../common/scope/division.js';
import { MediaService } from '../media/media.service.js';
import { memberships } from '../membership/membership.schema.js';
import { moneyText } from '../membership/membership.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { communityEvents, eventInvites, eventRsvps, eventUpdates, type ContributionStatus, type InviteStatus } from './events.schema.js';
import { nextOccurrence } from './events.logic.js';
import type { EventsService } from './events.service.js';

type Event = typeof communityEvents.$inferSelect;
type Invite = typeof eventInvites.$inferSelect;

export interface InviteInput {
  /** People by id. */
  userIds?: string[];
  /** Everyone holding an active membership of these types. */
  tierIds?: string[];
  /** Everyone whose division is one of these. */
  regionIds?: string[];
  /** Every active member. */
  allMembers?: boolean;
  /** Only members of this division are invited, whatever the other choices say. */
  onlyRegionId?: string;
  /** Override the event's contribution for these invitees (minor units); null = none. */
  contributionAmount?: number | null;
}

export interface ContributionInput {
  amount: number;
  method: string;
  transactionId?: string;
  payerAccount?: string;
  paidOn: string;
}

/**
 * Onusthan (programme) tools: inviting people, collecting and confirming their contribution
 * (chada), and posting updates. Invitees see a countdown, or a "pay" button until paid, on their home screen.
 */
@Injectable()
export class OnusthanService {
  private readonly logger = new Logger(OnusthanService.name);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
  ) {}

  private async event(id: string) {
    const [e] = await this.db.select().from(communityEvents).where(eq(communityEvents.id, id));
    if (!e) throw new NotFoundException('Event not found');
    return e;
  }

  private async notify(userIds: string[], key: string, e: Event, args: Record<string, string | number> = {}) {
    for (const userId of userIds) {
      await this.notifications
        .notifyUser(userId, {
          category: 'onusthan',
          titleKey: `events.${key}_title`,
          bodyKey: `events.${key}_body`,
          args: { event: e.title, ...args },
          data: { type: 'event', eventId: e.id, deepLink: `/events/${e.id}` },
        })
        .catch((error: Error) => this.logger.warn(`Onusthan notice ${key} for ${userId}: ${error.message}`));
    }
  }

  // ---------- invitations ----------

  /** Invite people (by id, membership type, division or all members). Already-invited people are left as they are. */
  async invite(adminId: string, eventId: string, input: InviteInput) {
    const e = await this.event(eventId);
    if (e.cancelledAt) throw new ConflictException('This event was cancelled');
    const ids = new Set(input.userIds ?? []);
    if (input.tierIds?.length || input.allMembers) {
      const rows = await this.db
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(and(eq(memberships.status, 'active'), input.allMembers ? undefined : inArray(memberships.tierId, input.tierIds!)));
      rows.forEach((r) => ids.add(r.userId));
    }
    if (input.regionIds?.length) {
      const rows = await this.db.select({ id: users.id }).from(users).where(and(inArray(users.regionId, input.regionIds), eq(users.disabled, false), eq(users.platformStaff, false)));
      rows.forEach((r) => ids.add(r.id));
    }
    if (input.onlyRegionId && ids.size) {
      const own = await this.db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.regionId, input.onlyRegionId), inArray(memberships.userId, [...ids])));
      ids.clear();
      own.forEach((r) => ids.add(r.userId));
    }
    if (!ids.size) throw new BadRequestException('Nobody matched: choose people, membership types or divisions');
    if (ids.size > 20_000) throw new BadRequestException('Too many people at once');
    const amount = input.contributionAmount === undefined ? e.contributionAmount : input.contributionAmount;
    const added = await this.db
      .insert(eventInvites)
      .values([...ids].map((userId) => ({ eventId, userId, invitedBy: adminId, contributionAmount: amount })))
      .onConflictDoNothing()
      .returning({ userId: eventInvites.userId });
    await this.notify(
      added.map((a) => a.userId),
      amount ? 'invited_contribution' : 'invited',
      e,
      amount ? { amount: moneyText(amount, e.currency) } : {},
    );
    return { invited: added.length, alreadyInvited: ids.size - added.length };
  }

  async uninvite(eventId: string, userId: string) {
    const [row] = await this.db.delete(eventInvites).where(and(eq(eventInvites.eventId, eventId), eq(eventInvites.userId, userId), ne(eventInvites.contributionStatus, 'confirmed'))).returning();
    if (!row) throw new ConflictException('Not invited, or their contribution is already confirmed');
    return { removed: true };
  }

  /** Whether a member belongs to the division a staff member is limited to. */
  async assertMemberOf(userId: string, regionId?: string) {
    if (!regionId) return;
    const [m] = await this.db.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.regionId, regionId)));
    if (!m) throw new NotFoundException('Member not found');
  }

  /** Everyone invited (of one division, if given), with their answer and contribution; the totals on top. */
  async invites(eventId: string, q: { contribution?: ContributionStatus; status?: InviteStatus; regionId?: string } = {}) {
    const e = await this.event(eventId);
    const rows = await this.db
      .select({
        userId: eventInvites.userId,
        name: sql<string | null>`coalesce(${memberships.fullName}, ${users.name})`,
        memberNo: memberships.memberNo,
        phone: users.phone,
        email: users.email,
        status: eventInvites.status,
        contributionAmount: eventInvites.contributionAmount,
        contributionStatus: eventInvites.contributionStatus,
        paidAmount: eventInvites.paidAmount,
        method: eventInvites.method,
        transactionId: eventInvites.transactionId,
        payerAccount: eventInvites.payerAccount,
        paidOn: eventInvites.paidOn,
        submittedAt: eventInvites.submittedAt,
        reviewedAt: eventInvites.reviewedAt,
        reviewNote: eventInvites.reviewNote,
        createdAt: eventInvites.createdAt,
      })
      .from(eventInvites)
      .innerJoin(users, eq(users.id, eventInvites.userId))
      .leftJoin(memberships, eq(memberships.userId, eventInvites.userId))
      .where(and(eq(eventInvites.eventId, eventId), q.contribution ? eq(eventInvites.contributionStatus, q.contribution) : undefined, q.status ? eq(eventInvites.status, q.status) : undefined, q.regionId ? eq(memberships.regionId, q.regionId) : undefined))
      .orderBy(sql`case ${eventInvites.contributionStatus} when 'submitted' then 0 else 1 end`, asc(eventInvites.createdAt));
    const [totals] = await this.db
      .select({
        invited: sql<number>`count(*)::int`,
        accepted: sql<number>`count(*) filter (where ${eventInvites.status} = 'accepted')::int`,
        declined: sql<number>`count(*) filter (where ${eventInvites.status} = 'declined')::int`,
        expected: sql<number>`coalesce(sum(${eventInvites.contributionAmount}) filter (where ${eventInvites.contributionStatus} <> 'waived'), 0)`.mapWith(Number),
        confirmed: sql<number>`coalesce(sum(${eventInvites.paidAmount}) filter (where ${eventInvites.contributionStatus} = 'confirmed'), 0)`.mapWith(Number),
        awaitingReview: sql<number>`count(*) filter (where ${eventInvites.contributionStatus} = 'submitted')::int`,
        unpaid: sql<number>`count(*) filter (where ${eventInvites.contributionAmount} > 0 and ${eventInvites.contributionStatus} in ('none', 'rejected'))::int`,
      })
      .from(eventInvites)
      .where(and(eq(eventInvites.eventId, eventId), memberOf(eventInvites.userId, q.regionId)));
    return { currency: e.currency, totals, invites: rows };
  }

  private async review(adminId: string, eventId: string, userId: string, from: ContributionStatus[], set: Partial<Invite>) {
    const [row] = await this.db
      .update(eventInvites)
      .set({ ...set, reviewedBy: adminId, reviewedAt: new Date() })
      .where(and(eq(eventInvites.eventId, eventId), eq(eventInvites.userId, userId), inArray(eventInvites.contributionStatus, from)))
      .returning();
    if (!row) throw new ConflictException(`Only a contribution that is ${from.join(' or ')} can be changed this way`);
    return row;
  }

  async confirm(adminId: string, eventId: string, userId: string, note?: string) {
    const e = await this.event(eventId);
    const row = await this.review(adminId, eventId, userId, ['submitted'], { contributionStatus: 'confirmed', reviewNote: note ?? null });
    await this.notify([userId], 'contribution_confirmed', e, { amount: moneyText(row.paidAmount ?? 0, e.currency) });
    return row;
  }

  async reject(adminId: string, eventId: string, userId: string, reason: string) {
    const e = await this.event(eventId);
    const row = await this.review(adminId, eventId, userId, ['submitted'], { contributionStatus: 'rejected', reviewNote: reason });
    await this.notify([userId], 'contribution_rejected', e, { reason, trx: row.transactionId ?? '—' });
    return row;
  }

  /** Money received by hand (cash) or found on a statement: confirmed at once. */
  async record(adminId: string, eventId: string, userId: string, input: ContributionInput) {
    const e = await this.event(eventId);
    const row = await this.review(adminId, eventId, userId, ['none', 'rejected', 'submitted'], {
      contributionStatus: 'confirmed',
      paidAmount: input.amount,
      method: input.method,
      transactionId: input.transactionId ?? null,
      payerAccount: input.payerAccount ?? null,
      paidOn: input.paidOn,
      submittedAt: new Date(),
      reviewNote: null,
    });
    await this.notify([userId], 'contribution_confirmed', e, { amount: moneyText(input.amount, e.currency) });
    return row;
  }

  async waive(adminId: string, eventId: string, userId: string, reason: string) {
    return this.review(adminId, eventId, userId, ['none', 'rejected'], { contributionStatus: 'waived', reviewNote: reason });
  }

  // ---------- updates ----------

  async postUpdate(adminId: string, eventId: string, b: { body: Record<string, string>; imageKey?: string | null; notify?: boolean }) {
    const e = await this.event(eventId);
    const [row] = await this.db.insert(eventUpdates).values({ eventId, body: b.body as never, imageKey: b.imageKey ?? null, createdBy: adminId }).returning();
    if (b.notify !== false) {
      const people = await this.db
        .select({ userId: eventInvites.userId })
        .from(eventInvites)
        .where(and(eq(eventInvites.eventId, eventId), ne(eventInvites.status, 'declined')))
        .union(this.db.select({ userId: eventRsvps.userId }).from(eventRsvps).where(and(eq(eventRsvps.eventId, eventId), inArray(eventRsvps.status, ['going', 'interested', 'waitlist']))));
      await this.notify(
        people.map((p) => p.userId),
        'update',
        e,
        { text: Object.values(b.body)[0]?.slice(0, 160) ?? '' },
      );
    }
    return row;
  }

  async deleteUpdate(eventId: string, updateId: string) {
    const [row] = await this.db.delete(eventUpdates).where(and(eq(eventUpdates.id, updateId), eq(eventUpdates.eventId, eventId))).returning();
    if (!row) throw new NotFoundException('Update not found');
  }

  // ---------- the invitee ----------

  private async myInvite(userId: string, eventId: string) {
    const [row] = await this.db
      .select({ i: eventInvites, e: communityEvents })
      .from(eventInvites)
      .innerJoin(communityEvents, eq(communityEvents.id, eventInvites.eventId))
      .where(and(eq(eventInvites.eventId, eventId), eq(eventInvites.userId, userId)));
    if (!row) throw new NotFoundException('You are not invited to this event');
    return row;
  }

  /** Accept or decline. */
  async respond(userId: string, eventId: string, status: 'accepted' | 'declined') {
    const { e } = await this.myInvite(userId, eventId);
    if (e.cancelledAt) throw new ConflictException('This event was cancelled');
    const [row] = await this.db
      .update(eventInvites)
      .set({ status, respondedAt: new Date() })
      .where(and(eq(eventInvites.eventId, eventId), eq(eventInvites.userId, userId)))
      .returning();
    return row;
  }

  /** Report a contribution sent by bKash/Nagad/Rocket/bank (transaction ID); an admin confirms it. */
  async contribute(userId: string, eventId: string, input: ContributionInput) {
    const { i, e } = await this.myInvite(userId, eventId);
    if (e.cancelledAt) throw new ConflictException('This event was cancelled');
    if (!i.contributionAmount) throw new ConflictException('No contribution is asked for this event');
    if (!['none', 'rejected'].includes(i.contributionStatus)) throw new ConflictException(i.contributionStatus === 'submitted' ? 'Your contribution is being checked' : `Your contribution is already ${i.contributionStatus}`);
    if (input.transactionId) {
      const [dup] = await this.db
        .select({ userId: eventInvites.userId })
        .from(eventInvites)
        .where(and(eq(eventInvites.eventId, eventId), sql`lower(${eventInvites.transactionId}) = lower(${input.transactionId})`, inArray(eventInvites.contributionStatus, ['submitted', 'confirmed'])));
      if (dup) throw new ConflictException('This transaction ID has already been submitted');
    }
    try {
      const [row] = await this.db
        .update(eventInvites)
        .set({
          contributionStatus: 'submitted',
          paidAmount: input.amount,
          method: input.method,
          transactionId: input.transactionId?.trim() || null,
          payerAccount: input.payerAccount?.trim() || null,
          paidOn: input.paidOn,
          submittedAt: new Date(),
          reviewNote: null,
          // Paying is a yes.
          status: i.status === 'invited' ? 'accepted' : i.status,
          respondedAt: i.respondedAt ?? new Date(),
        })
        .where(and(eq(eventInvites.eventId, eventId), eq(eventInvites.userId, userId), inArray(eventInvites.contributionStatus, ['none', 'rejected'])))
        .returning();
      if (!row) throw new ConflictException('Your contribution changed meanwhile; please reload');
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('This transaction ID has already been submitted');
      throw error;
    }
  }

  /**
   * The caller's upcoming invitations, soonest first, for the home screen: each with a countdown
   * target (`startsAt`) and whether a contribution is still to pay.
   */
  async mine(userId: string, events: EventsService) {
    const rows = await this.db
      .select({ i: eventInvites, e: communityEvents })
      .from(eventInvites)
      .innerJoin(communityEvents, eq(communityEvents.id, eventInvites.eventId))
      .where(
        and(
          eq(eventInvites.userId, userId),
          ne(eventInvites.status, 'declined'),
          eq(communityEvents.status, 'published'),
          isNull(communityEvents.cancelledAt),
          or(gte(communityEvents.endsAt, sql`now()`), ne(communityEvents.recurrence, 'none')),
        ),
      )
      .orderBy(asc(communityEvents.startsAt))
      .limit(20);
    const out = [];
    for (const { i, e } of rows) {
      const next = nextOccurrence(e);
      if (!next) continue;
      const owes = !!i.contributionAmount && ['none', 'rejected'].includes(i.contributionStatus);
      out.push({
        event: { id: e.id, slug: e.slug, title: e.title, kind: e.kind, startsAt: next.startsAt, endsAt: next.endsAt, venue: e.venue, address: e.address, coverUrl: await this.media.url(e.coverKey), currency: e.currency },
        invite: events.inviteView(i),
        needsContribution: owes,
      });
    }
    return out.sort((a, b) => a.event.startsAt.getTime() - b.event.startsAt.getTime());
  }

  async exportData(userId: string) {
    return { invites: await this.db.select().from(eventInvites).where(eq(eventInvites.userId, userId)).orderBy(desc(eventInvites.createdAt)) };
  }
}
