import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, exists, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { LocalizedText } from '../../common/localized.js';
import { divisionOf, memberOf } from '../../common/scope/division.js';
import { addDays, localDate } from '../../common/time/dates.js';
import { regions } from '../../db/core.schema.js';
import type { Database } from '../../db/database.js';
import { ref } from '../../db/ref.js';
import { occurrenceDates } from '../events/events.logic.js';
import { communityEvents, eventAttendance, eventRsvps, eventSessions, type EventKind } from '../events/events.schema.js';
import { EventsService } from '../events/events.service.js';
import { memberships } from '../membership/membership.schema.js';
import type { AuthUser } from '../users/user.types.js';
import { summarize, type SessionRow } from './songothon.logic.js';

type Staff = Pick<AuthUser, 'id' | 'scopeRegionId'>;

/** Who came to each sadhay or programme, meeting by meeting. */
@Injectable()
export class AttendanceService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly events: EventsService,
  ) {}

  /** Members expected at an event: its division's, or everyone for a central one; a division's staff see their own. */
  private expected(eventRegionId: string | null, scope?: string): SQL | undefined {
    return and(eq(memberships.status, 'active'), eventRegionId ? eq(memberships.regionId, eventRegionId) : undefined, scope ? eq(memberships.regionId, scope) : undefined);
  }

  /** The dates an event met on (up to today), newest first, with how many came where it was taken. */
  async sessions(user: Staff, eventId: string, q: { from?: string; to?: string }) {
    const e = await this.events.assertDivision(user, eventId, true);
    const today = localDate(e.timezone);
    const to = q.to && q.to < today ? q.to : today;
    const from = q.from ?? addDays(to, -180);
    const scope = divisionOf(user);
    const [taken, [{ expected }]] = await Promise.all([
      this.db
        .select({
          date: eventSessions.date,
          guests: eventSessions.guests,
          note: eventSessions.note,
          present: sql<number>`(select count(*)::int from ${eventAttendance} a where a.event_id = ${ref(eventSessions.eventId)} and a.date = ${ref(eventSessions.date)} ${scope ? sql`and exists (select 1 from ${memberships} m where m.user_id = a.user_id and m.region_id = ${scope})` : sql``})`,
        })
        .from(eventSessions)
        .where(and(eq(eventSessions.eventId, eventId), gte(eventSessions.date, from), lte(eventSessions.date, to))),
      this.db.select({ expected: sql<number>`count(*)::int` }).from(memberships).where(this.expected(e.regionId, scope)),
    ]);
    const byDate = new Map(taken.map((t) => [t.date, t]));
    // A date whose schedule changed later stays listed: attendance was taken on it.
    const dates = [...new Set([...occurrenceDates(e, from, to), ...byDate.keys()])].sort().reverse();
    return {
      event: { id: e.id, title: e.title, kind: e.kind, regionId: e.regionId, recurrence: e.recurrence, timezone: e.timezone, venue: e.venue },
      expected,
      sessions: dates.map((date) => ({ date, taken: byDate.has(date), present: byDate.get(date)?.present ?? 0, guests: byDate.get(date)?.guests ?? 0, note: byDate.get(date)?.note ?? null })),
    };
  }

  /** The roll for one meeting: every expected member, plus anyone else already marked present. */
  async roll(user: Staff, eventId: string, date: string) {
    const e = await this.events.assertDivision(user, eventId, true);
    const scope = divisionOf(user);
    const present = exists(
      this.db
        .select({ one: sql`1` })
        .from(eventAttendance)
        .where(and(eq(eventAttendance.eventId, eventId), eq(eventAttendance.date, date), eq(eventAttendance.userId, memberships.userId))),
    );
    const [[session], members] = await Promise.all([
      this.db.select().from(eventSessions).where(and(eq(eventSessions.eventId, eventId), eq(eventSessions.date, date))),
      this.db
        .select({
          userId: memberships.userId,
          membershipId: memberships.id,
          fullName: memberships.fullName,
          memberNo: memberships.memberNo,
          phone: memberships.phone,
          regionName: regions.name,
          rsvp: eventRsvps.status,
          present: sql<boolean>`${present}`,
        })
        .from(memberships)
        .leftJoin(regions, eq(regions.id, memberships.regionId))
        .leftJoin(eventRsvps, and(eq(eventRsvps.userId, memberships.userId), eq(eventRsvps.eventId, eventId)))
        .where(and(scope ? eq(memberships.regionId, scope) : undefined, or(this.expected(e.regionId, scope), present)))
        .orderBy(asc(memberships.fullName), asc(memberships.id))
        .limit(5000),
    ]);
    return { event: { id: e.id, title: e.title, regionId: e.regionId }, date, taken: !!session, guests: session?.guests ?? 0, note: session?.note ?? null, members };
  }

  /**
   * Save the roll: exactly these people came. A division's staff at a central programme replace
   * only their own members' marks; guests and the note stay with central staff there.
   */
  async take(user: Staff, eventId: string, date: string, input: { present: string[]; guests: number; note?: string | null }) {
    const e = await this.events.assertDivision(user, eventId, true);
    const today = localDate(e.timezone);
    if (date > today) throw new BadRequestException('Attendance can be taken once the day has come');
    if (!occurrenceDates(e, date, date).length) {
      const [old] = await this.db.select({ date: eventSessions.date }).from(eventSessions).where(and(eq(eventSessions.eventId, eventId), eq(eventSessions.date, date)));
      if (!old) throw new BadRequestException('This event does not meet on that date');
    }
    const scope = divisionOf(user);
    const present = [...new Set(input.present)];
    if (present.length) {
      const known = await this.db.select({ userId: memberships.userId }).from(memberships).where(and(inArray(memberships.userId, present), scope ? eq(memberships.regionId, scope) : undefined));
      if (known.length !== present.length) throw new NotFoundException('Member not found');
    }
    const visiting = !!scope && e.regionId === null;
    await this.db.transaction(async (tx) => {
      const set = visiting ? { updatedAt: new Date() } : { guests: input.guests, note: input.note ?? null, takenBy: user.id, updatedAt: new Date() };
      await tx
        .insert(eventSessions)
        .values({ eventId, date, takenBy: user.id, ...(visiting ? {} : { guests: input.guests, note: input.note ?? null }) })
        .onConflictDoUpdate({ target: [eventSessions.eventId, eventSessions.date], set });
      await tx.delete(eventAttendance).where(and(eq(eventAttendance.eventId, eventId), eq(eventAttendance.date, date), memberOf(eventAttendance.userId, scope)));
      if (present.length) await tx.insert(eventAttendance).values(present.map((userId) => ({ eventId, date, userId, markedBy: user.id }))).onConflictDoNothing();
    });
    return this.roll(user, eventId, date);
  }

  /** Attendance taken on the wrong day is removed whole. */
  async remove(user: Staff, eventId: string, date: string) {
    await this.events.assertDivision(user, eventId);
    const rows = await this.db.delete(eventSessions).where(and(eq(eventSessions.eventId, eventId), eq(eventSessions.date, date))).returning({ date: eventSessions.date });
    if (!rows.length) throw new NotFoundException('No attendance was taken on that date');
  }

  /** Every meeting with attendance in a period, the totals by month and division, and who came most. */
  async report(q: { from: string; to: string; kind?: EventKind; regionId?: string }) {
    // For one division: its own meetings, and its members at central ones.
    const where = and(gte(eventSessions.date, q.from), lte(eventSessions.date, q.to), q.kind ? eq(communityEvents.kind, q.kind) : undefined, q.regionId ? or(eq(communityEvents.regionId, q.regionId), isNull(communityEvents.regionId)) : undefined);
    const mine = q.regionId ? sql`and exists (select 1 from ${memberships} m where m.user_id = a.user_id and m.region_id = ${q.regionId})` : sql``;
    const [rows, sizes, top] = await Promise.all([
      this.db
        .select({
          eventId: communityEvents.id,
          title: communityEvents.title,
          kind: communityEvents.kind,
          regionId: communityEvents.regionId,
          regionName: regions.name,
          date: eventSessions.date,
          guests: eventSessions.guests,
          present: sql<number>`(select count(*)::int from ${eventAttendance} a where a.event_id = ${ref(eventSessions.eventId)} and a.date = ${ref(eventSessions.date)} ${mine})`,
        })
        .from(eventSessions)
        .innerJoin(communityEvents, eq(communityEvents.id, eventSessions.eventId))
        .leftJoin(regions, eq(regions.id, communityEvents.regionId))
        .where(where)
        .orderBy(desc(eventSessions.date), asc(communityEvents.id))
        .limit(2000),
      this.db.select({ regionId: memberships.regionId, n: sql<number>`count(*)::int` }).from(memberships).where(eq(memberships.status, 'active')).groupBy(memberships.regionId),
      this.db
        .select({ membershipId: memberships.id, fullName: memberships.fullName, memberNo: memberships.memberNo, regionName: regions.name, attended: sql<number>`count(*)::int` })
        .from(eventAttendance)
        .innerJoin(communityEvents, eq(communityEvents.id, eventAttendance.eventId))
        .innerJoin(memberships, eq(memberships.userId, eventAttendance.userId))
        .leftJoin(regions, eq(regions.id, memberships.regionId))
        .where(and(gte(eventAttendance.date, q.from), lte(eventAttendance.date, q.to), q.kind ? eq(communityEvents.kind, q.kind) : undefined, q.regionId ? eq(memberships.regionId, q.regionId) : undefined))
        .groupBy(memberships.id, regions.name)
        .orderBy(desc(sql`count(*)`), asc(memberships.fullName))
        .limit(20),
    ]);
    const size = new Map(sizes.map((s) => [s.regionId, s.n]));
    const all = sizes.reduce((n, s) => n + s.n, 0);
    const sessions: (SessionRow & { eventId: string; title: LocalizedText; kind: string })[] = rows.map((r) => {
      // Guests at a central programme are not this division's to count.
      const expected = q.regionId ? (size.get(q.regionId) ?? 0) : r.regionId ? (size.get(r.regionId) ?? 0) : all;
      return { ...r, guests: q.regionId && !r.regionId ? 0 : r.guests, expected };
    });
    return { from: q.from, to: q.to, sessions, ...summarize(sessions), top };
  }
}
