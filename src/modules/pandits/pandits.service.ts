import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { ModerationService } from '../../common/moderation/moderation.module.js';
import { RemindersService } from '../../common/queue/reminders.service.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { zonedInstant } from '../../common/time/dates.js';
import { MediaService } from '../media/media.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { AuthUser } from '../users/user.types.js';
import { panditBookings, panditReviews, pandits, type BookingStatus, type WeeklyHours } from './pandits.schema.js';

type Pandit = typeof pandits.$inferSelect;
type Booking = typeof panditBookings.$inferSelect;
type Actor = 'user' | 'pandit' | 'admin';

const PUBLIC = {
  id: pandits.id,
  slug: pandits.slug,
  name: pandits.name,
  bio: pandits.bio,
  photoKey: pandits.photoKey,
  tradition: pandits.tradition,
  languages: pandits.languages,
  services: pandits.services,
  city: pandits.city,
  serviceArea: pandits.serviceArea,
  requirements: pandits.requirements,
  unavailableDates: pandits.unavailableDates,
  regionId: pandits.regionId,
  country: pandits.country,
  serviceRadiusKm: pandits.serviceRadiusKm,
  timezone: pandits.timezone,
  weeklyHours: pandits.weeklyHours,
  acceptingBookings: pandits.acceptingBookings,
  verified: pandits.verified,
  ratingAvg: pandits.ratingAvg,
  ratingCount: pandits.ratingCount,
  license: pandits.license,
  attribution: pandits.attribution,
};
const published = eq(pandits.status, 'published');
/** Bookings that hold the pandit's time. */
const HOLDING: BookingStatus[] = ['requested', 'accepted'];

/** Weekday (0 = Sunday) of a calendar date. */
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** Whether [start, start + duration) on that weekday falls inside the pandit's hours (none set = any time). */
export function withinHours(hours: WeeklyHours[], date: string, startTime: string, durationMinutes: number): boolean {
  if (!hours.length) return true;
  const day = weekday(date);
  const s = minutes(startTime);
  return hours.some((h) => h.day === day && s >= minutes(h.start) && s + durationMinutes <= minutes(h.end));
}

@Injectable()
export class PanditsService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly media: MediaService,
    private readonly notifications: NotificationsService,
    private readonly reminders: RemindersService,
    private readonly scheduler: SchedulerService,
    private readonly moderation: ModerationService,
  ) {}

  onModuleInit() {
    this.reminders.register<{ bookingId: string }>('pandits.reminder', (d) => this.remind(d.bookingId));
    this.scheduler.register({ name: 'pandits.housekeeping', pattern: '7 * * * *', handler: () => this.housekeeping() });
  }

  // ---------- directory ----------

  async list(q: { q?: string; city?: string; country?: string; language?: string; service?: string; tradition?: string; lat?: number; lng?: number; limit: number; offset: number }) {
    const term = q.q ? `%${q.q.replace(/[%_]/g, '\\$&')}%` : null;
    const near = q.lat !== undefined && q.lng !== undefined;
    const distance = near
      ? sql<number>`earth_distance(ll_to_earth(${q.lat}::float8, ${q.lng}::float8), ll_to_earth(${pandits.latitude}, ${pandits.longitude}))`
      : sql<number>`null`;
    const conds: (SQL | undefined)[] = [
      published,
      term ? or(sql`${pandits.name}::text ilike ${term}`, sql`${pandits.services}::text ilike ${term}`) : undefined,
      q.city ? sql`${pandits.city} ilike ${q.city}` : undefined,
      q.country ? eq(pandits.country, q.country.toUpperCase()) : undefined,
      q.language ? sql`${q.language} = any(${pandits.languages})` : undefined,
      q.service ? sql`${pandits.services} @> ${JSON.stringify([{ key: q.service }])}::jsonb` : undefined,
      q.tradition ? eq(pandits.tradition, q.tradition as never) : undefined,
      // Near a point: within the pandit's own service radius.
      near ? sql`${pandits.latitude} is not null and ${distance} <= ${pandits.serviceRadiusKm} * 1000` : undefined,
    ];
    const rows = await this.db
      .select({ ...PUBLIC, distanceM: distance.mapWith(Number) })
      .from(pandits)
      .where(and(...conds))
      .orderBy(...(near ? [distance] : [desc(pandits.verified), desc(pandits.ratingAvg), asc(pandits.slug)]))
      .limit(q.limit)
      .offset(q.offset);
    return Promise.all(rows.map(async (r) => ({ ...r, distanceM: near ? Math.round(r.distanceM) : null, photoUrl: await this.media.url(r.photoKey) })));
  }

  private async publishedPandit(idOrSlug: string): Promise<Pandit> {
    const [p] = await this.db.select().from(pandits).where(and(published, or(sql`${pandits.id}::text = ${idOrSlug}`, eq(pandits.slug, idOrSlug))));
    if (!p) throw new NotFoundException('Pandit not found');
    return p;
  }

  async get(idOrSlug: string) {
    const p = await this.publishedPandit(idOrSlug);
    const reviews = await this.db
      .select({ rating: panditReviews.rating, comment: panditReviews.comment, createdAt: panditReviews.createdAt, name: users.name })
      .from(panditReviews)
      .innerJoin(users, eq(users.id, panditReviews.userId))
      .where(and(eq(panditReviews.panditId, p.id), eq(panditReviews.status, 'visible')))
      .orderBy(desc(panditReviews.createdAt))
      .limit(20);
    const pub = Object.fromEntries(Object.keys(PUBLIC).map((k) => [k, p[k as keyof Pandit]]));
    return { ...pub, photoUrl: await this.media.url(p.photoKey), reviews };
  }

  /** Weekly hours and the busy intervals between two instants (no booking details). */
  async availability(idOrSlug: string, from: Date, to: Date) {
    const p = await this.publishedPandit(idOrSlug);
    const busy = await this.db
      .select({ startsAt: panditBookings.startsAt, endsAt: panditBookings.endsAt })
      .from(panditBookings)
      .where(and(eq(panditBookings.panditId, p.id), eq(panditBookings.status, 'accepted'), lt(panditBookings.startsAt, to), gt(panditBookings.endsAt, from)))
      .orderBy(asc(panditBookings.startsAt));
    return { timezone: p.timezone, weeklyHours: p.weeklyHours, acceptingBookings: p.acceptingBookings, unavailableDates: p.unavailableDates, busy };
  }

  // ---------- booking ----------

  private overlap(panditId: string, startsAt: Date, endsAt: Date, exceptId?: string) {
    return this.db
      .select({ id: panditBookings.id })
      .from(panditBookings)
      .where(
        and(
          eq(panditBookings.panditId, panditId),
          eq(panditBookings.status, 'accepted'),
          lt(panditBookings.startsAt, endsAt),
          gt(panditBookings.endsAt, startsAt),
          exceptId ? ne(panditBookings.id, exceptId) : undefined,
        ),
      )
      .limit(1);
  }

  async request(user: AuthUser, idOrSlug: string, b: { serviceKey: string; date: string; startTime: string; mode: 'in_person' | 'online'; address?: string; notes?: string; contactPhone?: string }) {
    const p = await this.publishedPandit(idOrSlug);
    if (!p.acceptingBookings) throw new ConflictException('This pandit is not taking bookings now');
    const service = p.services.find((s) => s.key === b.serviceKey);
    if (!service) throw new BadRequestException('Unknown service');
    if (b.mode === 'online' && !service.online) throw new BadRequestException('This service is not offered online');
    if (b.mode === 'in_person' && !b.address) throw new BadRequestException('An address is needed for an in-person booking');
    const startsAt = zonedInstant(b.date, b.startTime, p.timezone);
    const endsAt = new Date(startsAt.getTime() + service.durationMinutes * 60_000);
    if (startsAt.getTime() < Date.now() + 2 * 3600_000) throw new BadRequestException('Book at least 2 hours ahead');
    if (startsAt.getTime() > Date.now() + 180 * 86_400_000) throw new BadRequestException('Book at most 180 days ahead');
    if (p.unavailableDates.includes(b.date)) throw new BadRequestException('The pandit is away on this date');
    if (!withinHours(p.weeklyHours, b.date, b.startTime, service.durationMinutes)) throw new BadRequestException('Outside the pandit’s hours');
    if ((await this.overlap(p.id, startsAt, endsAt)).length) throw new ConflictException('That time is already booked');
    const [{ open }] = await this.db
      .select({ open: sql<number>`count(*)::int` })
      .from(panditBookings)
      .where(and(eq(panditBookings.userId, user.id), eq(panditBookings.status, 'requested')));
    if (open >= 5) throw new ConflictException('You already have 5 requests waiting for an answer');
    const [row] = await this.db
      .insert(panditBookings)
      .values({ panditId: p.id, userId: user.id, serviceKey: service.key, serviceName: service.name, date: b.date, startTime: b.startTime.slice(0, 5), startsAt, endsAt, mode: b.mode, address: b.address ?? null, notes: b.notes ?? null, contactPhone: b.contactPhone ?? null })
      .returning();
    if (p.userId) await this.notify(p.userId, 'requested', row, p);
    return row;
  }

  private async booking(id: string) {
    const [row] = await this.db.select({ b: panditBookings, p: pandits }).from(panditBookings).innerJoin(pandits, eq(pandits.id, panditBookings.panditId)).where(eq(panditBookings.id, id));
    if (!row) throw new NotFoundException('Booking not found');
    return row;
  }

  /** A booking as its user sees it: the pandit's contact appears once accepted. */
  private forUser(b: Booking, p: Pandit) {
    const accepted = b.status === 'accepted' || b.status === 'completed';
    return { ...b, pandit: { id: p.id, slug: p.slug, name: p.name, phone: accepted ? p.phone : null, email: accepted ? p.email : null } };
  }

  /** As the pandit sees it: the user's phone and address appear once accepted. */
  private forPandit(b: Booking, name: string | null) {
    const accepted = b.status === 'accepted' || b.status === 'completed';
    return { ...b, userName: name, contactPhone: accepted ? b.contactPhone : null, address: accepted ? b.address : null };
  }

  async myBookings(userId: string) {
    const rows = await this.db.select({ b: panditBookings, p: pandits }).from(panditBookings).innerJoin(pandits, eq(pandits.id, panditBookings.panditId)).where(eq(panditBookings.userId, userId)).orderBy(desc(panditBookings.startsAt)).limit(200);
    return rows.map((r) => this.forUser(r.b, r.p));
  }

  async myBooking(userId: string, id: string) {
    const { b, p } = await this.booking(id);
    if (b.userId !== userId) throw new NotFoundException('Booking not found');
    return this.forUser(b, p);
  }

  async myPandit(userId: string) {
    const [p] = await this.db.select().from(pandits).where(eq(pandits.userId, userId));
    if (!p) throw new NotFoundException('No pandit profile is linked to this account');
    return p;
  }

  async panditBookings(userId: string, status?: BookingStatus) {
    const p = await this.myPandit(userId);
    const rows = await this.db
      .select({ b: panditBookings, name: users.name })
      .from(panditBookings)
      .innerJoin(users, eq(users.id, panditBookings.userId))
      .where(and(eq(panditBookings.panditId, p.id), status ? eq(panditBookings.status, status) : undefined))
      .orderBy(asc(panditBookings.startsAt))
      .limit(200);
    return rows.map((r) => this.forPandit(r.b, r.name));
  }

  async updateMyAvailability(userId: string, b: { weeklyHours?: WeeklyHours[]; acceptingBookings?: boolean }) {
    const p = await this.myPandit(userId);
    const [row] = await this.db.update(pandits).set(b).where(eq(pandits.id, p.id)).returning();
    return row;
  }

  /** Who may act on a booking: its user, the linked pandit account, or staff. */
  private async authorize(id: string, user: AuthUser, as: Actor) {
    const row = await this.booking(id);
    if (as === 'user' && row.b.userId !== user.id) throw new NotFoundException('Booking not found');
    if (as === 'pandit' && row.p.userId !== user.id) throw new NotFoundException('Booking not found');
    return row;
  }

  private async setStatus(id: string, from: BookingStatus[], set: Partial<typeof panditBookings.$inferInsert>) {
    const [row] = await this.db
      .update(panditBookings)
      .set(set)
      .where(and(eq(panditBookings.id, id), inArray(panditBookings.status, from)))
      .returning();
    if (!row) throw new ConflictException('The booking changed meanwhile; reload and retry');
    return row;
  }

  async accept(id: string, user: AuthUser, as: Actor) {
    const { b, p } = await this.authorize(id, user, as);
    if (b.status !== 'requested') throw new ConflictException(`Booking is ${b.status}`);
    if (b.startsAt.getTime() < Date.now()) throw new ConflictException('This request has expired');
    if ((await this.overlap(p.id, b.startsAt, b.endsAt, b.id)).length) throw new ConflictException('Another accepted booking overlaps this time');
    const row = await this.setStatus(id, ['requested'], { status: 'accepted', respondedAt: new Date() });
    // Remind the user a day before (or 2 hours before, for bookings made at short notice).
    const dayBefore = new Date(b.startsAt.getTime() - 86_400_000);
    const fireAt = dayBefore.getTime() > Date.now() ? dayBefore : new Date(b.startsAt.getTime() - 2 * 3600_000);
    await this.reminders.schedule('pandits.reminder', b.id, fireAt, { bookingId: b.id });
    await this.notify(b.userId, 'accepted', row, p);
    return as === 'pandit' ? this.forPandit(row, null) : row;
  }

  async decline(id: string, user: AuthUser, as: Actor, reason?: string) {
    const { b, p } = await this.authorize(id, user, as);
    if (b.status !== 'requested') throw new ConflictException(`Booking is ${b.status}`);
    const row = await this.setStatus(id, ['requested'], { status: 'declined', declineReason: reason ?? null, respondedAt: new Date() });
    await this.notify(b.userId, 'declined', row, p, reason);
    return row;
  }

  async cancel(id: string, user: AuthUser, as: Actor, reason?: string) {
    const { b, p } = await this.authorize(id, user, as);
    if (!HOLDING.includes(b.status)) throw new ConflictException(`Booking is ${b.status}`);
    if (b.startsAt.getTime() < Date.now()) throw new ConflictException('The booking has already started');
    const row = await this.setStatus(id, HOLDING, { status: 'cancelled', cancelledBy: as, declineReason: reason ?? null });
    // Tell the other side.
    if (as !== 'user') await this.notify(b.userId, 'cancelled', row, p, reason);
    if (as !== 'pandit' && p.userId) await this.notify(p.userId, 'cancelled', row, p, reason);
    return row;
  }

  async complete(id: string, user: AuthUser, as: Actor) {
    const { b } = await this.authorize(id, user, as);
    if (b.status !== 'accepted') throw new ConflictException(`Booking is ${b.status}`);
    if (b.startsAt.getTime() > Date.now()) throw new ConflictException('The booking has not started yet');
    return this.setStatus(id, ['accepted'], { status: 'completed' });
  }

  /** One review per completed booking; text goes through the moderation filter. */
  async review(userId: string, id: string, b: { rating: number; comment?: string }) {
    const { b: booking } = await this.booking(id);
    if (booking.userId !== userId) throw new NotFoundException('Booking not found');
    if (booking.status !== 'completed') throw new ConflictException('Only completed bookings can be reviewed');
    const verdict = b.comment ? await this.moderation.check(b.comment) : { action: 'allow' as const, reasons: [] };
    if (verdict.action === 'block') throw new BadRequestException({ message: 'This review cannot be posted', errorCode: 'moderation_blocked', details: verdict.reasons });
    const [row] = await this.db
      .insert(panditReviews)
      .values({ bookingId: id, panditId: booking.panditId, userId, rating: b.rating, comment: b.comment ?? null, status: verdict.action === 'review' ? 'pending' : 'visible' })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new ConflictException('This booking already has a review');
    await this.refreshRating(booking.panditId);
    return row;
  }

  async refreshRating(panditId: string) {
    await this.db.execute(sql`
      update pandits set
        rating_avg = coalesce((select avg(rating)::real from pandit_reviews where pandit_id = ${panditId} and status = 'visible'), 0),
        rating_count = (select count(*)::int from pandit_reviews where pandit_id = ${panditId} and status = 'visible')
      where id = ${panditId}`);
  }

  // ---------- admin ----------

  adminBookings(q: { status?: BookingStatus; panditId?: string; limit: number; offset: number }) {
    return this.db
      .select()
      .from(panditBookings)
      .where(and(q.status ? eq(panditBookings.status, q.status) : undefined, q.panditId ? eq(panditBookings.panditId, q.panditId) : undefined))
      .orderBy(desc(panditBookings.createdAt))
      .limit(q.limit)
      .offset(q.offset);
  }

  adminReviews(q: { status?: 'visible' | 'pending' | 'hidden'; limit: number; offset: number }) {
    return this.db
      .select()
      .from(panditReviews)
      .where(q.status ? eq(panditReviews.status, q.status) : undefined)
      .orderBy(desc(panditReviews.createdAt))
      .limit(q.limit)
      .offset(q.offset);
  }

  async setReviewStatus(id: string, status: 'visible' | 'hidden') {
    const [row] = await this.db.update(panditReviews).set({ status }).where(eq(panditReviews.id, id)).returning();
    if (!row) throw new NotFoundException('Review not found');
    await this.refreshRating(row.panditId);
    return row;
  }

  /** Link (or unlink) a pandit profile to an app account. */
  async link(panditId: string, userId: string | null) {
    try {
      const [row] = await this.db.update(pandits).set({ userId }).where(eq(pandits.id, panditId)).returning();
      if (!row) throw new NotFoundException('Pandit not found');
      return row;
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === '23505') throw new ConflictException('That account is already linked to another pandit');
      throw error;
    }
  }

  // ---------- reminders & housekeeping ----------

  private async remind(bookingId: string) {
    const [row] = await this.db.select({ b: panditBookings, p: pandits }).from(panditBookings).innerJoin(pandits, eq(pandits.id, panditBookings.panditId)).where(eq(panditBookings.id, bookingId));
    if (!row || row.b.status !== 'accepted' || row.b.startsAt.getTime() < Date.now()) return;
    await this.notify(row.b.userId, 'reminder', row.b, row.p);
    if (row.p.userId) await this.notify(row.p.userId, 'reminder', row.b, row.p);
  }

  /** Requests nobody answered before their time expire; accepted bookings that ended are completed. */
  async housekeeping() {
    const now = new Date();
    const expired = await this.db.update(panditBookings).set({ status: 'expired' }).where(and(eq(panditBookings.status, 'requested'), lt(panditBookings.startsAt, now))).returning({ id: panditBookings.id });
    const completed = await this.db
      .update(panditBookings)
      .set({ status: 'completed' })
      .where(and(eq(panditBookings.status, 'accepted'), lt(panditBookings.endsAt, new Date(now.getTime() - 6 * 3600_000))))
      .returning({ id: panditBookings.id });
    return { expired: expired.length, completed: completed.length };
  }

  private notify(userId: string, what: 'requested' | 'accepted' | 'declined' | 'cancelled' | 'reminder', b: Booking, p: Pandit, reason?: string) {
    return this.notifications.notifyUser(userId, {
      category: 'pandit_booking',
      titleKey: `community.booking_${what}_title`,
      bodyKey: `community.booking_${what}_body`,
      args: { pandit: p.name, service: b.serviceName, date: b.date, time: b.startTime, reason: reason ?? '' },
      data: { type: 'pandit_booking', bookingId: b.id, status: b.status },
    });
  }

  async exportData(userId: string) {
    return {
      bookings: await this.db.select().from(panditBookings).where(eq(panditBookings.userId, userId)),
      reviews: await this.db.select().from(panditReviews).where(eq(panditReviews.userId, userId)),
    };
  }
}

