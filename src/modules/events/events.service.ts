import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { pickText, type Locale } from '../../common/localized.js';
import { RemindersService } from '../../common/queue/reminders.service.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { centralOnly, memberOf } from '../../common/scope/division.js';
import { MediaService } from '../media/media.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { AuthUser } from '../users/user.types.js';
import { communityEvents, eventInvites, eventRsvps, eventUpdates, type RsvpStatus } from './events.schema.js';
import { broadcastStages, nextOccurrence, type BroadcastStage } from './events.logic.js';
import { localDate, zonedInstant } from '../../common/time/dates.js';

type Event = typeof communityEvents.$inferSelect;
const visible = eq(communityEvents.status, 'published');

/** Escape text for an iCalendar property value (RFC 5545 §3.3.11). */
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Fold lines longer than 75 octets (RFC 5545 §3.1). */
function fold(line: string) {
  const out: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75;
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = ` ${rest.slice(cut)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}

export function eventIcs(e: Pick<Event, 'id' | 'title' | 'description' | 'startsAt' | 'endsAt' | 'venue' | 'address' | 'onlineUrl' | 'cancelledAt' | 'updatedAt' | 'recurrence' | 'recurrenceUntil' | 'timezone'>, locale: Locale, url: string, app: string) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${icsText(app)}//Events//EN`,
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    // Never change the UID: calendars match an already added event by it.
    `UID:${e.id}@upasona.app`,
    `DTSTAMP:${icsDate(e.updatedAt)}`,
    `DTSTART:${icsDate(e.startsAt)}`,
    `DTEND:${icsDate(e.endsAt)}`,
    e.recurrence === 'none' ? '' : `RRULE:FREQ=${e.recurrence.toUpperCase()}${e.recurrenceUntil ? `;UNTIL=${icsDate(zonedInstant(e.recurrenceUntil, '23:59', e.timezone))}` : ''}`,
    `SUMMARY:${icsText(pickText(e.title, locale))}`,
    e.description ? `DESCRIPTION:${icsText(pickText(e.description, locale))}` : '',
    e.venue || e.address ? `LOCATION:${icsText([e.venue, e.address].filter(Boolean).join(', '))}` : '',
    `URL:${e.onlineUrl ?? url}`,
    e.cancelledAt ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

@Injectable()
export class EventsService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly reminders: RemindersService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit() {
    this.reminders.register<{ eventId: string; userId: string }>('events.reminder', (d) => this.remind(d.eventId, d.userId, new Date(d.fireAt)));
    this.scheduler.register({ name: 'events.plan-reminders', pattern: '23 * * * *', handler: () => this.planReminders() });
    this.reminders.register<{ eventId: string; stage: BroadcastStage; startsAt: string }>('events.broadcast', (d) => this.broadcast(d.eventId, d.stage, new Date(d.startsAt)));
    this.scheduler.register({ name: 'events.plan-broadcasts', pattern: '7,37 * * * *', handler: () => this.planBroadcasts() });
  }

  /** Who may see an event: everyone, unless it is invite-only (invitees) or a division's sadhay (that division). */
  private audienceWhere(viewer?: { id: string; regionId: string | null } | null) {
    const invited = viewer ? sql`exists (select 1 from ${eventInvites} i where i.event_id = ${communityEvents.id} and i.user_id = ${viewer.id})` : sql`false`;
    return and(
      or(eq(communityEvents.inviteOnly, false), invited),
      or(ne(communityEvents.kind, 'sadhay'), isNull(communityEvents.regionId), viewer?.regionId ? eq(communityEvents.regionId, viewer.regionId) : sql`false`, invited),
    );
  }

  private async counts(ids: string[]) {
    if (!ids.length) return new Map<string, { going: number; interested: number; waitlist: number }>();
    const rows = await this.db
      .select({
        eventId: eventRsvps.eventId,
        going: sql<number>`coalesce(sum(1 + ${eventRsvps.guests}) filter (where ${eventRsvps.status} = 'going'), 0)`.mapWith(Number),
        interested: sql<number>`count(*) filter (where ${eventRsvps.status} = 'interested')`.mapWith(Number),
        waitlist: sql<number>`count(*) filter (where ${eventRsvps.status} = 'waitlist')`.mapWith(Number),
      })
      .from(eventRsvps)
      .where(inArray(eventRsvps.eventId, ids))
      .groupBy(eventRsvps.eventId);
    return new Map(rows.map((r) => [r.eventId, r]));
  }

  private async present(e: Event, c?: { going: number; interested: number; waitlist: number }) {
    const going = c?.going ?? 0;
    const next = nextOccurrence(e) ?? { startsAt: e.startsAt, endsAt: e.endsAt };
    return {
      ...e,
      // A repeating event shows its next meeting; seriesStartsAt is the first one.
      seriesStartsAt: e.startsAt,
      startsAt: next.startsAt,
      endsAt: next.endsAt,
      coverUrl: await this.media.url(e.coverKey),
      going,
      interested: c?.interested ?? 0,
      waitlist: c?.waitlist ?? 0,
      seatsLeft: e.capacity === null ? null : Math.max(0, e.capacity - going),
    };
  }

  async list(
    q: { from?: Date; to?: Date; templeId?: string; regionId?: string; kind?: string; lat?: number; lng?: number; radiusKm: number; limit: number; offset: number },
    viewer?: { id: string; regionId: string | null } | null,
  ) {
    const near = q.lat !== undefined && q.lng !== undefined;
    const from = q.from ?? new Date();
    const repeating = and(ne(communityEvents.recurrence, 'none'), or(isNull(communityEvents.recurrenceUntil), gte(communityEvents.recurrenceUntil, localDate('UTC', from))));
    const rows = await this.db
      .select()
      .from(communityEvents)
      .where(
        and(
          visible,
          isNull(communityEvents.cancelledAt),
          this.audienceWhere(viewer),
          or(gte(communityEvents.endsAt, from), repeating),
          q.to ? or(lt(communityEvents.startsAt, q.to), ne(communityEvents.recurrence, 'none')) : undefined,
          q.templeId ? eq(communityEvents.templeId, q.templeId) : undefined,
          q.regionId ? eq(communityEvents.regionId, q.regionId) : undefined,
          q.kind ? eq(communityEvents.kind, q.kind as never) : undefined,
          near
            ? sql`${communityEvents.latitude} is not null and earth_distance(ll_to_earth(${q.lat}::float8, ${q.lng}::float8), ll_to_earth(${communityEvents.latitude}, ${communityEvents.longitude})) <= ${q.radiusKm * 1000}::float8`
            : undefined,
        ),
      )
      .orderBy(asc(communityEvents.startsAt))
      .limit(q.limit)
      .offset(q.offset);
    const counts = await this.counts(rows.map((r) => r.id));
    const shown = await Promise.all(rows.filter((r) => nextOccurrence(r, from)).map((r) => this.present(r, counts.get(r.id))));
    return shown.filter((e) => !q.to || e.startsAt < q.to).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }

  private async row(idOrSlug: string) {
    const [e] = await this.db.select().from(communityEvents).where(and(visible, or(sql`${communityEvents.id}::text = ${idOrSlug}`, eq(communityEvents.slug, idOrSlug))));
    if (!e) throw new NotFoundException('Event not found');
    return e;
  }

  async get(idOrSlug: string, viewer?: { id: string; regionId: string | null; role?: string } | null) {
    const e = await this.row(idOrSlug);
    const userId = viewer?.id;
    const [mine, invite, updates] = await Promise.all([
      userId ? this.db.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.userId, userId))).then((r) => r[0]) : undefined,
      userId ? this.db.select().from(eventInvites).where(and(eq(eventInvites.eventId, e.id), eq(eventInvites.userId, userId))).then((r) => r[0]) : undefined,
      this.updates(e.id),
    ]);
    const staff = viewer?.role !== undefined && viewer.role !== 'user';
    if (e.inviteOnly && !invite && !staff) throw new NotFoundException('Event not found');
    return { ...(await this.present(e, (await this.counts([e.id])).get(e.id))), myRsvp: mine ?? null, myInvite: invite ? this.inviteView(invite) : null, updates };
  }

  /** News posted on the event, newest first. */
  async updates(eventId: string) {
    const rows = await this.db
      .select({ id: eventUpdates.id, body: eventUpdates.body, imageKey: eventUpdates.imageKey, createdAt: eventUpdates.createdAt })
      .from(eventUpdates)
      .where(eq(eventUpdates.eventId, eventId))
      .orderBy(desc(eventUpdates.createdAt))
      .limit(100);
    return this.media.withUrls(rows);
  }

  /** An invite as its holder sees it (no reviewer ids). */
  inviteView(i: typeof eventInvites.$inferSelect) {
    const { reviewedBy: _r, invitedBy: _i, ...rest } = i;
    return rest;
  }

  async ics(idOrSlug: string, locale: Locale, webUrl: string, app: string) {
    const e = await this.row(idOrSlug);
    return { ics: eventIcs(e, locale, `${webUrl.replace(/\/$/, '')}/events/${e.slug}`, app), slug: e.slug };
  }

  /**
   * RSVP. "Going" takes seats (1 + guests); when the event is full the RSVP goes on the
   * waitlist, and a seat freed later promotes the earliest waitlisted RSVP that fits.
   */
  async rsvp(userId: string, idOrSlug: string, b: { status: Exclude<RsvpStatus, 'waitlist'>; guests: number; reminderMinutes: number | null }) {
    const e = await this.row(idOrSlug);
    if (e.cancelledAt) throw new ConflictException('This event was cancelled');
    if (!nextOccurrence(e)) throw new ConflictException('This event has ended');
    const guests = b.status === 'going' ? b.guests : 0;
    const result = await this.db.transaction(async (tx) => {
      // Serialise RSVPs per event so two people can't take the last seat.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`event:${e.id}`}))`);
      const [prev] = await tx.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.userId, userId)));
      let status: RsvpStatus = b.status;
      if (b.status === 'going' && e.capacity !== null) {
        const [{ taken }] = await tx
          .select({ taken: sql<number>`coalesce(sum(1 + ${eventRsvps.guests}), 0)`.mapWith(Number) })
          .from(eventRsvps)
          .where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.status, 'going'), sql`${eventRsvps.userId} <> ${userId}`));
        if (taken + 1 + guests > e.capacity) status = 'waitlist';
      }
      const [row] = await tx
        .insert(eventRsvps)
        .values({ eventId: e.id, userId, status, guests, reminderMinutes: b.reminderMinutes })
        .onConflictDoUpdate({ target: [eventRsvps.eventId, eventRsvps.userId], set: { status, guests, reminderMinutes: b.reminderMinutes, updatedAt: new Date() } })
        .returning();
      const promoted = prev?.status === 'going' ? await this.promote(tx, e) : [];
      return { row, promoted };
    });
    await this.schedule(e, result.row);
    for (const p of result.promoted) {
      await this.notifications.notifyUser(p, { category: 'community', titleKey: 'community.event_promoted_title', bodyKey: 'community.event_promoted_body', args: { event: e.title }, data: { type: 'event', eventId: e.id } });
      const [r] = await this.db.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.userId, p)));
      if (r) await this.schedule(e, r);
    }
    return result.row;
  }

  /** Move waitlisted RSVPs (oldest first) into free seats. Returns promoted user ids. */
  private async promote(tx: Parameters<Parameters<Database['transaction']>[0]>[0], e: Event): Promise<string[]> {
    if (e.capacity === null) return [];
    const [{ taken }] = await tx
      .select({ taken: sql<number>`coalesce(sum(1 + ${eventRsvps.guests}), 0)`.mapWith(Number) })
      .from(eventRsvps)
      .where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.status, 'going')));
    let free = e.capacity - taken;
    const waiting = await tx.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.status, 'waitlist'))).orderBy(asc(eventRsvps.updatedAt));
    const promoted: string[] = [];
    for (const w of waiting) {
      if (1 + w.guests > free) continue;
      await tx.update(eventRsvps).set({ status: 'going' }).where(and(eq(eventRsvps.eventId, e.id), eq(eventRsvps.userId, w.userId)));
      free -= 1 + w.guests;
      promoted.push(w.userId);
    }
    return promoted;
  }

  async leave(userId: string, idOrSlug: string) {
    return this.rsvp(userId, idOrSlug, { status: 'not_going', guests: 0, reminderMinutes: null });
  }

  myEvents(userId: string) {
    return this.db
      .select({ rsvp: eventRsvps, event: communityEvents })
      .from(eventRsvps)
      .innerJoin(communityEvents, eq(communityEvents.id, eventRsvps.eventId))
      .where(and(eq(eventRsvps.userId, userId), inArray(eventRsvps.status, ['going', 'interested', 'waitlist']), gte(communityEvents.endsAt, sql`now() - interval '30 days'`)))
      .orderBy(asc(communityEvents.startsAt));
  }

  // ---------- reminders ----------

  private async schedule(e: Event, r: typeof eventRsvps.$inferSelect) {
    if (r.reminderMinutes === null || !['going', 'interested'].includes(r.status) || e.cancelledAt) return false;
    const next = nextOccurrence(e);
    if (!next) return false;
    const fireAt = new Date(next.startsAt.getTime() - r.reminderMinutes * 60_000);
    if (fireAt.getTime() - Date.now() > 26 * 3600_000) return false; // the hourly planner queues it later
    return this.reminders.schedule('events.reminder', `${e.id}-${r.userId}`, fireAt, { eventId: e.id, userId: r.userId });
  }

  /** Queue reminders for events starting within the next day (event time edits are picked up here). */
  async planReminders() {
    const soon = await this.db
      .select({ e: communityEvents, r: eventRsvps })
      .from(eventRsvps)
      .innerJoin(communityEvents, eq(communityEvents.id, eventRsvps.eventId))
      .where(
        and(
          visible,
          isNull(communityEvents.cancelledAt),
          or(and(gt(communityEvents.startsAt, sql`now()`), lt(communityEvents.startsAt, sql`now() + interval '27 hours'`)), ne(communityEvents.recurrence, 'none')),
          inArray(eventRsvps.status, ['going', 'interested']),
        ),
      );
    let queued = 0;
    for (const { e, r } of soon) if (await this.schedule(e, r)) queued++;
    return queued;
  }

  /** Fires only if the RSVP, the event and its time still match what was planned. */
  private async remind(eventId: string, userId: string, fireAt: Date) {
    const [row] = await this.db
      .select({ e: communityEvents, r: eventRsvps })
      .from(eventRsvps)
      .innerJoin(communityEvents, eq(communityEvents.id, eventRsvps.eventId))
      .where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.userId, userId)));
    if (!row || row.e.cancelledAt || row.e.status !== 'published' || !['going', 'interested'].includes(row.r.status) || row.r.reminderMinutes === null) return;
    const next = nextOccurrence(row.e, fireAt);
    if (!next || Math.abs(next.startsAt.getTime() - row.r.reminderMinutes * 60_000 - fireAt.getTime()) > 60_000) return; // time changed: another job is planned
    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: u?.timezone ?? row.e.timezone }).format(next.startsAt);
    await this.notifications.notifyUser(userId, { category: 'community', titleKey: 'community.event_reminder_title', bodyKey: 'community.event_reminder_body', args: { event: row.e.title, time }, data: { type: 'event', eventId } });
  }

  // ---------- broadcasts (sadhay to the division, onusthan to invitees) ----------

  /** Queue the next hour's sadhay and onusthan pushes (job ids carry the time, so re-planning is harmless). */
  async planBroadcasts(now = new Date()) {
    const rows = await this.db
      .select()
      .from(communityEvents)
      .where(
        and(
          visible,
          isNull(communityEvents.cancelledAt),
          inArray(communityEvents.kind, ['sadhay', 'onusthan']),
          or(and(gt(communityEvents.startsAt, now), lt(communityEvents.startsAt, new Date(now.getTime() + 74 * 3_600_000))), ne(communityEvents.recurrence, 'none')),
        ),
      );
    let queued = 0;
    for (const e of rows) {
      const next = nextOccurrence(e, now);
      if (!next) continue;
      for (const { stage, at } of broadcastStages(e.kind, next.startsAt, e.timezone)) {
        const ahead = at.getTime() - now.getTime();
        if (ahead < -5 * 60_000 || ahead > 75 * 60_000) continue;
        if (await this.reminders.schedule('events.broadcast', `${e.id}-${stage}`, at, { eventId: e.id, stage, startsAt: next.startsAt.toISOString() })) queued++;
      }
    }
    return queued;
  }

  /** Who a broadcast goes to: a sadhay's division (everyone, if none is set); an onusthan's invitees who haven't declined. */
  private async audience(e: Event): Promise<string[]> {
    if (e.kind === 'onusthan') {
      const rows = await this.db
        .select({ userId: eventInvites.userId })
        .from(eventInvites)
        .where(and(eq(eventInvites.eventId, e.id), ne(eventInvites.status, 'declined')));
      return rows.map((r) => r.userId);
    }
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.disabled, false), eq(users.platformStaff, false), e.regionId ? eq(users.regionId, e.regionId) : undefined));
    return rows.map((r) => r.id);
  }

  /** Send one stage's push, only if the event is still on at that time. */
  async broadcast(eventId: string, stage: BroadcastStage, startsAt: Date) {
    const [e] = await this.db.select().from(communityEvents).where(eq(communityEvents.id, eventId));
    if (!e || e.cancelledAt || e.status !== 'published') return 'off';
    const next = nextOccurrence(e, new Date(startsAt.getTime() - 60_000));
    if (!next || Math.abs(next.startsAt.getTime() - startsAt.getTime()) > 60_000) return 'stale';
    const category = e.kind === 'onusthan' ? 'onusthan' : 'sadhay';
    let sent = 0;
    for (const userId of await this.audience(e)) {
      const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
      const tz = u?.timezone ?? e.timezone;
      const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(next.startsAt);
      const date = localDate(tz, next.startsAt);
      const status = await this.notifications
        .notifyUser(userId, {
          category,
          titleKey: `events.${category}_${stage}_title`,
          bodyKey: `events.${category}_${stage}_body`,
          args: { event: e.title, time, date, venue: e.venue ?? e.address ?? '' },
          data: { type: 'event', eventId: e.id, deepLink: `/events/${e.id}` },
        })
        .catch(() => 'failed');
      if (status === 'sent' || status === 'logged') sent++;
    }
    return sent;
  }

  // ---------- admin ----------

  /** Stops staff limited to a division from working on another division's event, or a central one unless `central` is allowed. */
  async assertDivision(user: Pick<AuthUser, 'scopeRegionId'>, id: string, central = false) {
    const [e] = await this.db.select().from(communityEvents).where(eq(communityEvents.id, id));
    if (!e || (user.scopeRegionId && e.regionId !== null && e.regionId !== user.scopeRegionId)) throw new NotFoundException('Event not found');
    if (!central && e.regionId === null) centralOnly(user);
    return e;
  }

  async cancel(id: string, reason: string) {
    const [e] = await this.db.update(communityEvents).set({ cancelledAt: new Date(), cancelReason: reason }).where(and(eq(communityEvents.id, id), isNull(communityEvents.cancelledAt))).returning();
    if (!e) throw new BadRequestException('Event not found or already cancelled');
    const people = await this.db.select({ userId: eventRsvps.userId }).from(eventRsvps).where(and(eq(eventRsvps.eventId, id), inArray(eventRsvps.status, ['going', 'interested', 'waitlist'])));
    for (const p of people) {
      await this.notifications.notifyUser(p.userId, { category: 'community', titleKey: 'community.event_cancelled_title', bodyKey: 'community.event_cancelled_body', args: { event: e.title, reason }, data: { type: 'event', eventId: id } });
    }
    return { ...e, notified: people.length };
  }

  /** People who RSVPed; a division's staff see their own members. */
  attendees(id: string, regionId?: string) {
    return this.db
      .select({ userId: eventRsvps.userId, name: users.name, email: users.email, phone: users.phone, status: eventRsvps.status, guests: eventRsvps.guests, updatedAt: eventRsvps.updatedAt })
      .from(eventRsvps)
      .innerJoin(users, eq(users.id, eventRsvps.userId))
      .where(and(eq(eventRsvps.eventId, id), memberOf(eventRsvps.userId, regionId)))
      .orderBy(asc(eventRsvps.status), asc(eventRsvps.updatedAt));
  }

  async exportData(userId: string) {
    return { rsvps: await this.db.select().from(eventRsvps).where(eq(eventRsvps.userId, userId)) };
  }
}
