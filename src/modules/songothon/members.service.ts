import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { LocalizedText } from '../../common/localized.js';
import { addDays, localDate } from '../../common/time/dates.js';
import { computeStreaks } from '../../common/time/streaks.js';
import { regions, users } from '../../db/core.schema.js';
import type { Database } from '../../db/database.js';
import { isUniqueViolation } from '../../db/errors.js';
import { ref } from '../../db/ref.js';
import { conductStreaks, conductSummary } from '../conduct/conduct.logic.js';
import { conductItems, conductLogs } from '../conduct/conduct.schema.js';
import { donationCampaigns, donations } from '../donations/donations.schema.js';
import { communityEvents, eventAttendance, eventInvites, eventRsvps, eventSessions } from '../events/events.schema.js';
import { committeeMembers, committees, memberDues, memberTagLinks, memberTags, memberships } from '../membership/membership.schema.js';
import { addMonths, periodRange } from '../membership/periods.js';
import { panditBookings, pandits, type PanditService, type WeeklyHours } from '../pandits/pandits.schema.js';
import { SettingsService } from '../settings/settings.service.js';
import { upasonaLogs } from '../upasona/upasona.schema.js';
import { upasonaMonths } from './songothon.logic.js';

type Membership = typeof memberships.$inferSelect;
export interface PurohitInput {
  services: PanditService[];
  city?: string | null;
  serviceArea?: string | null;
  phone?: string | null;
  bio?: LocalizedText | null;
  weeklyHours: WeeklyHours[];
  acceptingBookings: boolean;
}

/** A member seen whole: practice, conduct, participation, giving, positions and purohit work. */
@Injectable()
export class SongothonMembersService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly settings: SettingsService,
  ) {}

  async activity(m: Membership) {
    const timezone = await this.settings.get('membership.timezone');
    const today = localDate(timezone);
    const month = today.slice(0, 7);
    const months = periodRange(addMonths(month, -11), month);
    const since = `${months[0]}-01`;
    const [upasona, lifestyle, participation, giving, positions, purohit, [account]] = await Promise.all([
      this.upasona(m.userId, since, months, today),
      this.lifestyle(m.userId, since, months, today),
      this.participation(m, since, today, timezone),
      this.giving(m.userId),
      this.positions(m.id),
      this.purohit(m.userId),
      this.db.select({ lastActiveAt: users.lastActiveAt, joinedAppAt: users.createdAt }).from(users).where(eq(users.id, m.userId)),
    ]);
    return { ...account, upasona, lifestyle, participation, ...giving, positions, purohit };
  }

  private async upasona(userId: string, since: string, months: string[], today: string) {
    const logs = await this.db
      .select({ date: upasonaLogs.date, slot: upasonaLogs.slot, status: upasonaLogs.status, late: upasonaLogs.late, durationSeconds: upasonaLogs.durationSeconds })
      .from(upasonaLogs)
      .where(and(eq(upasonaLogs.userId, userId), gte(upasonaLogs.date, since), lte(upasonaLogs.date, addDays(today, 1))))
      .orderBy(desc(upasonaLogs.date), asc(upasonaLogs.slot));
    const days = logs.filter((l) => l.status === 'completed').map((l) => l.date);
    return { months: upasonaMonths(logs, months), streak: computeStreaks(days, today), lastOn: days[0] ?? null, recent: logs.slice(0, 60) };
  }

  private async lifestyle(userId: string, since: string, months: string[], today: string) {
    const [items, logs] = await Promise.all([
      this.db.select({ key: conductItems.key, name: conductItems.name }).from(conductItems).where(eq(conductItems.active, true)).orderBy(asc(conductItems.sortOrder), asc(conductItems.createdAt)),
      this.db.select({ date: conductLogs.date, done: conductLogs.done }).from(conductLogs).where(and(eq(conductLogs.userId, userId), gte(conductLogs.date, since), lte(conductLogs.date, today))).orderBy(desc(conductLogs.date)),
    ]);
    const keys = items.map((i) => i.key);
    const outcome = months.map((m) => conductSummary(keys, logs.filter((l) => l.date.startsWith(m)), m, today));
    return {
      items,
      months: outcome.map((o) => ({ month: o.month, percent: o.percent, activeDays: o.activeDays, fullDays: o.fullDays, days: o.daysCounted })),
      thisMonth: outcome[outcome.length - 1].perItem,
      streak: conductStreaks(logs, today),
      recent: logs.slice(0, 31).map((l) => ({ date: l.date, done: l.done.filter((k) => keys.includes(k)) })),
    };
  }

  private async participation(m: Membership, since: string, today: string, timezone: string) {
    // Meetings held for this member since they joined: their division's and the central ones.
    const joined = m.approvedAt ? localDate(timezone, m.approvedAt) : since;
    const [attended, [held], rsvps] = await Promise.all([
      this.db
        .select({ eventId: communityEvents.id, title: communityEvents.title, kind: communityEvents.kind, date: eventAttendance.date })
        .from(eventAttendance)
        .innerJoin(communityEvents, eq(communityEvents.id, eventAttendance.eventId))
        .where(and(eq(eventAttendance.userId, m.userId), gte(eventAttendance.date, since)))
        .orderBy(desc(eventAttendance.date))
        .limit(400),
      this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(eventSessions)
        .innerJoin(communityEvents, eq(communityEvents.id, eventSessions.eventId))
        .where(
          and(
            gte(eventSessions.date, joined > since ? joined : since),
            lte(eventSessions.date, today),
            or(
              m.regionId ? eq(communityEvents.regionId, m.regionId) : undefined,
              sql`${communityEvents.regionId} is null`,
              sql`exists (select 1 from ${eventAttendance} a where a.event_id = ${ref(eventSessions.eventId)} and a.date = ${ref(eventSessions.date)} and a.user_id = ${m.userId})`,
            ),
          ),
        ),
      this.db
        .select({ eventId: communityEvents.id, title: communityEvents.title, startsAt: communityEvents.startsAt, status: eventRsvps.status })
        .from(eventRsvps)
        .innerJoin(communityEvents, eq(communityEvents.id, eventRsvps.eventId))
        .where(eq(eventRsvps.userId, m.userId))
        .orderBy(desc(communityEvents.startsAt))
        .limit(20),
    ]);
    return { attended: attended.length, held: held.n, rate: held.n ? Math.min(100, Math.round((attended.length / held.n) * 100)) : null, recent: attended.slice(0, 50), rsvps };
  }

  private async giving(userId: string) {
    const [given, contributions] = await Promise.all([
      this.db
        .select({ id: donations.id, campaignTitle: donationCampaigns.title, amount: donations.amount, currency: donations.currency, method: donations.method, status: donations.status, receiptNo: donations.receiptNo, paidOn: donations.paidOn, createdAt: donations.createdAt })
        .from(donations)
        .innerJoin(donationCampaigns, eq(donationCampaigns.id, donations.campaignId))
        .where(eq(donations.userId, userId))
        .orderBy(desc(donations.createdAt))
        .limit(100),
      this.db
        .select({ eventId: communityEvents.id, title: communityEvents.title, currency: communityEvents.currency, asked: eventInvites.contributionAmount, paid: eventInvites.paidAmount, status: eventInvites.contributionStatus, paidOn: eventInvites.paidOn })
        .from(eventInvites)
        .innerJoin(communityEvents, eq(communityEvents.id, eventInvites.eventId))
        .where(eq(eventInvites.userId, userId))
        .orderBy(desc(communityEvents.startsAt))
        .limit(100),
    ]);
    return { donations: given, contributions };
  }

  private positions(membershipId: string) {
    return this.db
      .select({ committeeId: committees.id, committee: committees.name, regionName: regions.name, role: committeeMembers.roleName, startsOn: committees.startsOn, endsOn: committees.endsOn, status: committees.status })
      .from(committeeMembers)
      .innerJoin(committees, eq(committees.id, committeeMembers.committeeId))
      .leftJoin(regions, eq(regions.id, committees.regionId))
      .where(and(eq(committeeMembers.membershipId, membershipId), inArray(committees.status, ['active', 'ended'])))
      .orderBy(desc(committees.startsOn));
  }

  // ---------- purohit ----------

  /** The member's purohit profile; bookings are counted only, because they hold other people's details. */
  async purohit(userId: string) {
    const [p] = await this.db.select().from(pandits).where(eq(pandits.userId, userId));
    if (!p) return null;
    const bookings = await this.db.select({ status: panditBookings.status, n: sql<number>`count(*)::int` }).from(panditBookings).where(eq(panditBookings.panditId, p.id)).groupBy(panditBookings.status);
    return {
      id: p.id,
      slug: p.slug,
      services: p.services,
      city: p.city,
      serviceArea: p.serviceArea,
      phone: p.phone,
      bio: p.bio,
      weeklyHours: p.weeklyHours,
      acceptingBookings: p.acceptingBookings,
      /** Listed in the app and open to booking requests. */
      active: p.status === 'published',
      ratingAvg: p.ratingAvg,
      ratingCount: p.ratingCount,
      bookings: Object.fromEntries(bookings.map((b) => [b.status, b.n])) as Record<string, number>,
    };
  }

  /** Make a member a purohit people can book in the app, or change their profile. */
  async assignPurohit(m: Membership, staffId: string, input: PurohitInput) {
    if (m.status !== 'active') throw new ConflictException('Only an active member can be a purohit');
    const [region] = m.regionId ? await this.db.select({ country: regions.country, timezone: regions.timezone }).from(regions).where(eq(regions.id, m.regionId)) : [];
    const profile = { ...input, regionId: m.regionId, status: 'published' as const, updatedBy: staffId };
    const [linked] = await this.db.update(pandits).set({ ...profile, publishedAt: sql`coalesce(${pandits.publishedAt}, now())` }).where(eq(pandits.userId, m.userId)).returning({ id: pandits.id });
    if (!linked) {
      try {
        await this.db.insert(pandits).values({
          ...profile,
          slug: `purohit-${(m.memberNo ?? m.id.slice(0, 8)).toLowerCase()}`,
          name: { bn: m.fullName } as LocalizedText,
          userId: m.userId,
          country: region?.country ?? 'BD',
          timezone: region?.timezone ?? 'Asia/Dhaka',
          languages: ['bn'],
          verified: true,
          license: 'Organisation profile',
          publishedAt: new Date(),
          createdBy: staffId,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException('This member’s purohit profile changed meanwhile; please reload');
        throw error;
      }
    }
    return this.purohit(m.userId);
  }

  /** Take the member off the bookable list. Their profile, reviews and accepted bookings stay. */
  async removePurohit(m: Membership) {
    const [row] = await this.db.update(pandits).set({ status: 'archived', acceptingBookings: false }).where(and(eq(pandits.userId, m.userId), eq(pandits.status, 'published'))).returning({ id: pandits.id });
    if (!row) throw new NotFoundException('This member is not a purohit');
  }

  purohits(regionId?: string) {
    return this.db
      .select({
        membershipId: memberships.id,
        fullName: memberships.fullName,
        memberNo: memberships.memberNo,
        phone: pandits.phone,
        regionName: regions.name,
        city: pandits.city,
        services: pandits.services,
        acceptingBookings: pandits.acceptingBookings,
        ratingAvg: pandits.ratingAvg,
        ratingCount: pandits.ratingCount,
        upcoming: sql<number>`(select count(*)::int from ${panditBookings} b where b.pandit_id = ${ref(pandits.id)} and b.status = 'accepted' and b.starts_at > now())`,
        waiting: sql<number>`(select count(*)::int from ${panditBookings} b where b.pandit_id = ${ref(pandits.id)} and b.status = 'requested' and b.starts_at > now())`,
        completed: sql<number>`(select count(*)::int from ${panditBookings} b where b.pandit_id = ${ref(pandits.id)} and b.status = 'completed')`,
      })
      .from(pandits)
      .innerJoin(memberships, eq(memberships.userId, pandits.userId))
      .leftJoin(regions, eq(regions.id, memberships.regionId))
      .where(and(eq(pandits.status, 'published'), regionId ? eq(memberships.regionId, regionId) : undefined))
      .orderBy(asc(memberships.fullName))
      .limit(500);
  }

  // ---------- dashboard ----------

  /** How active the members are: who joins, who opens the app, who practises, who comes, who has gone quiet. */
  async dashboard(regionId?: string) {
    const timezone = await this.settings.get('membership.timezone');
    const today = localDate(timezone);
    const month = today.slice(0, 7);
    const own = regionId ? eq(memberships.regionId, regionId) : undefined;
    const active = and(eq(memberships.status, 'active'), own);
    const count = sql<number>`count(*)::int`;
    const from30 = addDays(today, -29);
    const seen = (days: number) => sql<number>`count(*) filter (where ${users.lastActiveAt} > now() - make_interval(days => ${days}::int))::int`;
    const joined = sql<string>`to_char(${memberships.approvedAt} at time zone ${timezone}, 'YYYY-MM')`;
    // Quiet: nothing in the app for 30 days and at no meeting for 90.
    const quiet = and(
      active,
      or(sql`${users.lastActiveAt} is null`, sql`${users.lastActiveAt} < now() - interval '30 days'`),
      sql`not exists (select 1 from ${eventAttendance} a where a.user_id = ${ref(memberships.userId)} and a.date >= ${addDays(today, -90)})`,
      sql`${memberships.approvedAt} < now() - interval '30 days'`,
    );
    const [byStatus, [app], joins, byDivision, byTag, practice, conduct, [quietCount], quietList] = await Promise.all([
      this.db.select({ status: memberships.status, n: count }).from(memberships).where(own).groupBy(memberships.status),
      this.db.select({ total: count, last7: seen(7), last30: seen(30) }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(active),
      this.db.select({ month: joined, n: count }).from(memberships).where(and(own, sql`${memberships.approvedAt} is not null`, gte(memberships.approvedAt, new Date(`${addMonths(month, -12)}-01T00:00:00Z`)))).groupBy(sql`1`),
      this.db
        .select({
          regionId: memberships.regionId,
          name: regions.name,
          active: count,
          last30: seen(30),
          owing: sql<number>`count(*) filter (where exists (select 1 from ${memberDues} d where d.membership_id = ${ref(memberships.id)} and d.status = 'due' and d.period <= ${month}))::int`,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .leftJoin(regions, eq(regions.id, memberships.regionId))
        .where(active)
        .groupBy(memberships.regionId, regions.name)
        .orderBy(desc(count)),
      this.db.select({ id: memberTags.id, name: memberTags.name, color: memberTags.color, n: count }).from(memberTagLinks).innerJoin(memberTags, eq(memberTags.id, memberTagLinks.tagId)).innerJoin(memberships, eq(memberships.id, memberTagLinks.membershipId)).where(active).groupBy(memberTags.id).orderBy(desc(count)),
      this.db.select({ date: upasonaLogs.date, members: sql<number>`count(distinct ${upasonaLogs.userId})::int` }).from(upasonaLogs).innerJoin(memberships, eq(memberships.userId, upasonaLogs.userId)).where(and(active, eq(upasonaLogs.status, 'completed'), gte(upasonaLogs.date, from30), lte(upasonaLogs.date, today))).groupBy(upasonaLogs.date),
      this.db.select({ date: conductLogs.date, members: sql<number>`count(distinct ${conductLogs.userId})::int` }).from(conductLogs).innerJoin(memberships, eq(memberships.userId, conductLogs.userId)).where(and(active, sql`cardinality(${conductLogs.done}) > 0`, gte(conductLogs.date, from30), lte(conductLogs.date, today))).groupBy(conductLogs.date),
      this.db.select({ n: count }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(quiet),
      this.db
        .select({ membershipId: memberships.id, fullName: memberships.fullName, memberNo: memberships.memberNo, phone: memberships.phone, regionName: regions.name, lastActiveAt: users.lastActiveAt })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .leftJoin(regions, eq(regions.id, memberships.regionId))
        .where(quiet)
        .orderBy(sql`${users.lastActiveAt} asc nulls first`)
        .limit(20),
    ]);
    const joinsBy = new Map(joins.map((j) => [j.month, j.n]));
    const [up, con] = [new Map(practice.map((p) => [p.date, p.members])), new Map(conduct.map((c) => [c.date, c.members]))];
    return {
      today,
      members: Object.fromEntries(byStatus.map((s) => [s.status, s.n])) as Record<string, number>,
      app,
      joins: periodRange(addMonths(month, -11), month).map((m) => ({ month: m, joined: joinsBy.get(m) ?? 0 })),
      byDivision,
      byTag,
      practice: Array.from({ length: 30 }, (_, i) => addDays(from30, i)).map((date) => ({ date, upasona: up.get(date) ?? 0, lifestyle: con.get(date) ?? 0 })),
      quiet: { count: quietCount.n, members: quietList },
    };
  }

  divisions(regionId?: string) {
    return this.db.select({ id: regions.id, code: regions.code, name: regions.name }).from(regions).where(and(eq(regions.active, true), regionId ? eq(regions.id, regionId) : undefined)).orderBy(desc(regions.isDefault), asc(regions.code));
  }

  assertPeriod(from: string, to: string) {
    if (to < from) throw new BadRequestException('The end date is before the start date');
  }
}
