import { BadRequestException, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { OnEvent } from '@nestjs/event-emitter';
import { I18nService } from '@nestjs/i18n';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { notificationPrefs, regions, sources, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { pickText, resolveLocale, type LocalizedText } from '../../common/localized.js';
import { RemindersService } from '../../common/queue/reminders.service.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays, dateRange, localDate, zonedInstant } from '../../common/time/dates.js';
import { MediaService } from '../media/media.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { dailyAssignments, dailyMantras, motivationalItems } from './daily.schema.js';
import { ref } from '../../db/ref.js';

type Kind = 'mantra' | 'night_mantra' | 'motivation';
const TABLE = { mantra: dailyMantras, night_mantra: dailyMantras, motivation: motivationalItems } as const;
const KINDS = ['mantra', 'night_mantra', 'motivation'] as const;
/** Mantra kinds are one table split by slot; motivation has none. */
const slotWhere = (kind: Kind) => (kind === 'mantra' ? eq(dailyMantras.slot, 'morning') : kind === 'night_mantra' ? eq(dailyMantras.slot, 'night') : undefined);
/** A push kind: which preference holds the time, the reminder job and the notification category. */
const PUSH = {
  mantra: { pref: 'dailyMantraTime', job: 'daily.mantra', category: 'daily_mantra', titleKey: 'mantra.title' },
  night_mantra: { pref: 'nightMantraTime', job: 'daily.night-mantra', category: 'night_mantra', titleKey: 'mantra.night_title' },
} as const;
type PushKind = keyof typeof PUSH;

/**
 * The daily mantra and motivational item. A date resolves to: an admin assignment, else an
 * item scheduled for that date, else the least recently used published item from the pool
 * (recorded so the choice is stable and visible in the admin queue).
 */
@Injectable()
export class DailyService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly reminders: RemindersService,
    private readonly scheduler: SchedulerService,
    private readonly notifications: NotificationsService,
    private readonly i18n: I18nService,
  ) {}

  onModuleInit() {
    this.scheduler.register({ name: 'daily.autofill', pattern: '20 0 * * *', handler: () => this.autofill(this.todayUtc(), 14) });
    this.scheduler.register({ name: 'daily.plan-mantra-push', pattern: '13 */4 * * *', handler: () => this.planAll() });
    this.reminders.register<{ userId: string; date: string; fireAt: string }>('daily.mantra', (d) => this.fire(d, 'mantra'));
    this.reminders.register<{ userId: string; date: string; fireAt: string }>('daily.night-mantra', (d) => this.fire(d, 'night_mantra'));
  }

  private todayUtc() {
    return new Date().toISOString().slice(0, 10);
  }

  async defaultToday() {
    const [r] = await this.db.select({ timezone: regions.timezone }).from(regions).where(eq(regions.active, true)).orderBy(desc(regions.isDefault)).limit(1);
    return localDate(r?.timezone ?? 'Asia/Dhaka');
  }

  private async item(kind: Kind, id: string) {
    if (kind !== 'motivation') {
      const [m] = await this.db
        .select({
          id: dailyMantras.id,
          title: dailyMantras.title,
          slot: dailyMantras.slot,
          sanskrit: dailyMantras.sanskrit,
          transliteration: dailyMantras.transliteration,
          meaning: dailyMantras.meaning,
          audioKey: dailyMantras.audioKey,
          license: dailyMantras.license,
          attribution: dailyMantras.attribution,
          sourceName: sources.name,
          status: dailyMantras.status,
        })
        .from(dailyMantras)
        .leftJoin(sources, eq(sources.id, dailyMantras.sourceId))
        .where(eq(dailyMantras.id, id));
      return m && m.status === 'published' ? (await this.media.withUrls([m]))[0] : null;
    }
    const [q] = await this.db
      .select({
        id: motivationalItems.id,
        kind: motivationalItems.kind,
        body: motivationalItems.body,
        author: motivationalItems.author,
        imageKey: motivationalItems.imageKey,
        license: motivationalItems.license,
        attribution: motivationalItems.attribution,
        sourceName: sources.name,
        status: motivationalItems.status,
      })
      .from(motivationalItems)
      .leftJoin(sources, eq(sources.id, motivationalItems.sourceId))
      .where(eq(motivationalItems.id, id));
    return q && q.status === 'published' ? (await this.media.withUrls([q]))[0] : null;
  }

  /** The item id for a date, creating the auto-fill assignment if needed. Null when nothing is published. */
  async resolveId(kind: Kind, date: string): Promise<string | null> {
    const t = TABLE[kind];
    const [assigned] = await this.db.select().from(dailyAssignments).where(and(eq(dailyAssignments.date, date), eq(dailyAssignments.kind, kind)));
    if (assigned) {
      const [ok] = await this.db.select({ id: t.id }).from(t).where(and(eq(t.id, assigned.itemId), eq(t.status, 'published'), slotWhere(kind)));
      if (ok) return ok.id;
      await this.db.delete(dailyAssignments).where(and(eq(dailyAssignments.date, date), eq(dailyAssignments.kind, kind)));
    }
    const [pinned] = await this.db.select({ id: t.id }).from(t).where(and(eq(t.scheduledDate, date), eq(t.status, 'published'), slotWhere(kind)));
    let chosen = pinned?.id ?? null;
    let auto = false;
    if (!chosen) {
      // Least recently shown pool item; ties broken at random.
      const [pick] = await this.db
        .select({ id: t.id })
        .from(t)
        .where(and(eq(t.status, 'published'), isNull(t.scheduledDate), slotWhere(kind)))
        .orderBy(
          sql`(select max(a.date) from daily_assignments a where a.kind = ${kind} and a.item_id = ${ref(t.id)}) asc nulls first`,
          sql`random()`,
        )
        .limit(1);
      chosen = pick?.id ?? null;
      auto = true;
    }
    if (!chosen) return null;
    await this.db.insert(dailyAssignments).values({ date, kind, itemId: chosen, auto }).onConflictDoNothing();
    const [final] = await this.db.select({ itemId: dailyAssignments.itemId }).from(dailyAssignments).where(and(eq(dailyAssignments.date, date), eq(dailyAssignments.kind, kind)));
    return final?.itemId ?? chosen;
  }

  async forDate(date: string) {
    return this.cache.wrap(publicCacheKey('daily_content', 'day', date), 300, async () => {
      const [mantraId, nightId, motivationId] = await Promise.all([this.resolveId('mantra', date), this.resolveId('night_mantra', date), this.resolveId('motivation', date)]);
      return {
        date,
        mantra: mantraId ? await this.item('mantra', mantraId) : null,
        nightMantra: nightId ? await this.item('night_mantra', nightId) : null,
        motivation: motivationId ? await this.item('motivation', motivationId) : null,
      };
    });
  }

  /** Today and the next days, for home-screen widgets to refresh offline. */
  async widget(from: string, days: number) {
    return { generatedAt: new Date().toISOString(), days: await Promise.all(dateRange(from, addDays(from, days - 1)).map((d) => this.forDate(d))) };
  }

  // ---------- admin queue ----------

  /** Per date: what will show and why (pinned, assigned, auto) or a gap. */
  async queue(from: string, days: number) {
    const to = addDays(from, days - 1);
    const assigned = await this.db
      .select()
      .from(dailyAssignments)
      .where(and(sql`${dailyAssignments.date} >= ${from}`, sql`${dailyAssignments.date} <= ${to}`));
    const [mantraPinsAll, motivationPins, poolSizes] = await Promise.all([
      this.db.select({ id: dailyMantras.id, date: dailyMantras.scheduledDate, status: dailyMantras.status, slot: dailyMantras.slot }).from(dailyMantras).where(isNotNull(dailyMantras.scheduledDate)),
      this.db.select({ id: motivationalItems.id, date: motivationalItems.scheduledDate, status: motivationalItems.status }).from(motivationalItems).where(isNotNull(motivationalItems.scheduledDate)),
      Promise.all(
        KINDS.map(async (k) => {
          const t = TABLE[k];
          const [r] = await this.db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(t).where(and(eq(t.status, 'published'), isNull(t.scheduledDate), slotWhere(k)));
          return [k, r.n] as const;
        }),
      ),
    ]);
    const ids = { mantra: assigned.filter((a) => a.kind !== 'motivation').map((a) => a.itemId), motivation: assigned.filter((a) => a.kind === 'motivation').map((a) => a.itemId) };
    const [mantras, motivations] = await Promise.all([
      ids.mantra.length
        ? this.db
            .select({ id: dailyMantras.id, title: dailyMantras.title, sanskrit: dailyMantras.sanskrit })
            .from(dailyMantras)
            .where(inArray(dailyMantras.id, ids.mantra))
            .then((rows) => rows.map((m) => ({ id: m.id, label: (m.title ?? m.sanskrit) as unknown })))
        : [],
      ids.motivation.length ? this.db.select({ id: motivationalItems.id, label: motivationalItems.body }).from(motivationalItems).where(inArray(motivationalItems.id, ids.motivation)) : [],
    ]);
    const label = new Map<string, unknown>([...mantras, ...motivations].map((x) => [x.id, x.label]));
    const pins = { mantra: mantraPinsAll.filter((p) => p.slot === 'morning'), night_mantra: mantraPinsAll.filter((p) => p.slot === 'night'), motivation: motivationPins };
    return {
      from,
      to,
      poolSize: Object.fromEntries(poolSizes),
      days: dateRange(from, to).map((date) => ({
        date,
        ...Object.fromEntries(
          KINDS.map((kind) => {
            const a = assigned.find((x) => x.date === date && x.kind === kind);
            const pin = pins[kind].find((p) => p.date === date);
            const state = a ? (a.auto ? 'auto' : 'assigned') : pin ? (pin.status === 'published' ? 'pinned' : 'pinned_unpublished') : 'gap';
            return [kind, { state, itemId: a?.itemId ?? pin?.id ?? null, label: a ? label.get(a.itemId) : null }];
          }),
        ),
      })),
    };
  }

  /** Fill every date in the range from the pool where nothing is pinned or assigned. */
  async autofill(from: string, days: number) {
    let filled = 0;
    for (const date of dateRange(from, addDays(from, days - 1))) {
      for (const kind of KINDS) {
        const [had] = await this.db.select({ d: dailyAssignments.date }).from(dailyAssignments).where(and(eq(dailyAssignments.date, date), eq(dailyAssignments.kind, kind)));
        if (!had && (await this.resolveId(kind, date))) filled++;
      }
    }
    await this.cache.delPrefix('pub:daily_content:');
    return { filled };
  }

  async assign(date: string, kind: Kind, itemId: string) {
    const t = TABLE[kind];
    const [exists] = await this.db.select({ id: t.id }).from(t).where(and(eq(t.id, itemId), slotWhere(kind)));
    if (!exists) throw new BadRequestException('Unknown item');
    await this.db
      .insert(dailyAssignments)
      .values({ date, kind, itemId, auto: false })
      .onConflictDoUpdate({ target: [dailyAssignments.date, dailyAssignments.kind], set: { itemId, auto: false } });
    await this.cache.delPrefix('pub:daily_content:');
    return this.queue(date, 1);
  }

  async unassign(date: string, kind: Kind) {
    await this.db.delete(dailyAssignments).where(and(eq(dailyAssignments.date, date), eq(dailyAssignments.kind, kind)));
    await this.cache.delPrefix('pub:daily_content:');
  }

  // ---------- push at the user's chosen time ----------

  /** Queue today's and tomorrow's morning and bedtime mantra pushes for the matching users. */
  private async planUsers(where: ReturnType<typeof and>) {
    let lastId: string | null = null;
    let queued = 0;
    for (;;) {
      const page: { userId: string; mantra: string | null; night: string | null; timezone: string }[] = await this.db
        .select({ userId: notificationPrefs.userId, mantra: notificationPrefs.dailyMantraTime, night: notificationPrefs.nightMantraTime, timezone: users.timezone })
        .from(notificationPrefs)
        .innerJoin(users, eq(users.id, notificationPrefs.userId))
        .where(and(where, eq(notificationPrefs.pushEnabled, true), lastId ? gt(notificationPrefs.userId, lastId) : undefined))
        .orderBy(asc(notificationPrefs.userId))
        .limit(500);
      if (!page.length) break;
      lastId = page[page.length - 1].userId;
      for (const u of page) {
        const today = localDate(u.timezone);
        for (const [kind, time] of [['mantra', u.mantra], ['night_mantra', u.night]] as const) {
          if (!time) continue;
          for (const date of [today, addDays(today, 1)]) {
            const fireAt = zonedInstant(date, time.slice(0, 5), u.timezone);
            if (fireAt.getTime() - Date.now() > 30 * 3600_000) continue;
            if (await this.reminders.schedule(PUSH[kind].job, `${u.userId}-${date}`, fireAt, { userId: u.userId, date })) queued++;
          }
        }
      }
    }
    return queued;
  }

  planAll() {
    return this.planUsers(and(eq(users.disabled, false), gt(users.lastActiveAt, sql`now() - interval '30 days'`)));
  }

  @OnEvent('notification-prefs.updated')
  async onPrefs(e: { userId: string }) {
    await this.planUsers(eq(notificationPrefs.userId, e.userId));
  }

  async fire(d: { userId: string; date: string; fireAt: string }, kind: PushKind = 'mantra') {
    const push = PUSH[kind];
    const [row] = await this.db
      .select({ time: notificationPrefs[push.pref], timezone: users.timezone, locale: users.locale })
      .from(notificationPrefs)
      .innerJoin(users, eq(users.id, notificationPrefs.userId))
      .where(eq(notificationPrefs.userId, d.userId));
    if (!row?.time) return 'off';
    if (Math.abs(zonedInstant(d.date, row.time.slice(0, 5), row.timezone).getTime() - Date.parse(d.fireAt)) > 60_000) return 'stale';
    const day = (await this.forDate(d.date)) as Record<'mantra' | 'nightMantra', { id: string; title: LocalizedText | null; sanskrit: string; meaning: LocalizedText } | null>;
    const mantra = kind === 'mantra' ? day.mantra : day.nightMantra;
    if (!mantra) return 'no_mantra';
    const locale = resolveLocale(row.locale);
    const heading = this.i18n.translate(push.titleKey, { locale });
    return this.notifications.sendToUser(d.userId, {
      category: push.category,
      title: mantra.title ? `${heading}: ${pickText(mantra.title, locale)}` : heading,
      body: `${mantra.sanskrit}\n${pickText(mantra.meaning, locale)}`.slice(0, 900),
      data: { type: push.category, date: d.date, mantraId: mantra.id, deepLink: kind === 'mantra' ? '/daily' : '/daily?slot=night' },
    });
  }
}
