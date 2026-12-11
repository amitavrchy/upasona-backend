import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { REDIS, RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { localDate } from '../../common/time/dates.js';
import { computeStreaks } from '../../common/time/streaks.js';
import { MediaService } from '../media/media.service.js';
import { badges, userBadges, xpEvents, type BadgeMetric, type XpSource } from './gamification.schema.js';

type MetricFn = (userId: string, source?: XpSource) => Promise<number>;

/** ISO week id, e.g. 2026-W50, for weekly leaderboards. */
export function isoWeek(at: Date): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const boardKey = (source: XpSource, period: 'all' | 'week', at = new Date()) => (period === 'all' ? `lb:${source}:all` : `lb:${source}:week:${isoWeek(at)}`);

/**
 * XP, streaks, badges and leaderboards for learning (quiz and Sanskrit only). Feature
 * modules register metrics such as lessons_completed that badge rules can use.
 */
@Injectable()
export class GamificationService implements OnModuleInit {
  private readonly logger = new Logger(GamificationService.name);
  private readonly metrics = new Map<BadgeMetric, MetricFn>();

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly scheduler: SchedulerService,
  ) {}

  onModuleInit() {
    this.registerMetric('xp_total', (userId, source) => this.totalXp(userId, source));
    this.registerMetric('streak_days', async (userId, source) => (await this.streak(userId, source)).longest);
    this.scheduler.register({ name: 'gamification.rebuild-leaderboards', pattern: '30 3 * * *', handler: () => this.rebuildLeaderboards() });
  }

  registerMetric(metric: BadgeMetric, fn: MetricFn) {
    this.metrics.set(metric, fn);
  }

  private async userDate(userId: string) {
    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    return localDate(u?.timezone ?? 'Asia/Dhaka');
  }

  /** Award XP once per (refType, refId). Returns the XP granted now (0 if already granted) and new badges. */
  async award(userId: string, e: { source: XpSource; amount: number; refType: string; refId: string }) {
    let granted = 0;
    if (e.amount > 0) {
      const rows = await this.db
        .insert(xpEvents)
        .values({ userId, source: e.source, amount: e.amount, refType: e.refType, refId: e.refId, date: await this.userDate(userId) })
        .onConflictDoNothing()
        .returning({ amount: xpEvents.amount });
      granted = rows[0]?.amount ?? 0;
      if (granted) {
        const week = boardKey(e.source, 'week');
        await this.redis.multi().zincrby(boardKey(e.source, 'all'), granted, userId).zincrby(week, granted, userId).expire(week, 40 * 86400).exec();
      }
    }
    const newBadges = await this.evaluateBadges(userId);
    return { xp: granted, newBadges };
  }

  async totalXp(userId: string, source?: XpSource) {
    const [r] = await this.db
      .select({ xp: sql<number>`coalesce(sum(${xpEvents.amount}), 0)`.mapWith(Number) })
      .from(xpEvents)
      .where(and(eq(xpEvents.userId, userId), source ? eq(xpEvents.source, source) : undefined));
    return r.xp;
  }

  async streak(userId: string, source?: XpSource) {
    const rows = await this.db
      .selectDistinct({ date: xpEvents.date })
      .from(xpEvents)
      .where(and(eq(xpEvents.userId, userId), source ? eq(xpEvents.source, source) : undefined));
    return computeStreaks(
      rows.map((r) => r.date),
      await this.userDate(userId),
    );
  }

  private publishedBadges() {
    return this.cache.wrap(publicCacheKey('quiz', 'badges'), 300, () =>
      this.db
        .select({ id: badges.id, slug: badges.slug, name: badges.name, description: badges.description, iconKey: badges.iconKey, rule: badges.rule })
        .from(badges)
        .where(eq(badges.status, 'published'))
        .orderBy(asc(badges.slug)),
    );
  }

  /** Award every published badge whose rule the user now meets. */
  async evaluateBadges(userId: string) {
    const all = await this.publishedBadges();
    if (!all.length) return [];
    const owned = new Set((await this.db.select({ id: userBadges.badgeId }).from(userBadges).where(eq(userBadges.userId, userId))).map((r) => r.id));
    const awarded = [];
    for (const b of all.filter((x) => !owned.has(x.id))) {
      const fn = this.metrics.get(b.rule.metric);
      if (!fn) continue;
      if ((await fn(userId, b.rule.source)) >= b.rule.threshold) {
        const rows = await this.db.insert(userBadges).values({ userId, badgeId: b.id }).onConflictDoNothing().returning();
        if (rows.length) awarded.push(b);
      }
    }
    return this.media.withUrls(awarded);
  }

  async profile(userId: string) {
    const [owned, quizXp, sanskritXp, quizStreak, sanskritStreak, all] = await Promise.all([
      this.db.select({ badgeId: userBadges.badgeId, awardedAt: userBadges.awardedAt }).from(userBadges).where(eq(userBadges.userId, userId)),
      this.totalXp(userId, 'quiz'),
      this.totalXp(userId, 'sanskrit'),
      this.streak(userId, 'quiz'),
      this.streak(userId, 'sanskrit'),
      this.publishedBadges(),
    ]);
    const total = quizXp + sanskritXp;
    const earned = new Map(owned.map((o) => [o.badgeId, o.awardedAt]));
    return {
      xp: { total, quiz: quizXp, sanskrit: sanskritXp },
      level: Math.floor(Math.sqrt(total / 50)) + 1,
      streaks: { quiz: quizStreak, sanskrit: sanskritStreak },
      badges: (await this.media.withUrls(all)).map((b) => ({ ...b, earned: earned.has(b.id), awardedAt: earned.get(b.id) ?? null })),
    };
  }

  /** Top 50 for quiz or Sanskrit, all-time or this week, plus the caller's own rank. */
  async leaderboard(source: XpSource, period: 'all' | 'week', userId?: string) {
    const key = boardKey(source, period);
    const flat = await this.redis.zrevrange(key, 0, 49, 'WITHSCORES');
    const entries: { userId: string; xp: number }[] = [];
    for (let i = 0; i < flat.length; i += 2) entries.push({ userId: flat[i], xp: Number(flat[i + 1]) });
    const names = entries.length
      ? await this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, entries.map((e) => e.userId)))
      : [];
    const nameOf = new Map(names.map((n) => [n.id, n.name]));
    let me: { rank: number; xp: number } | null = null;
    if (userId) {
      const [rank, score] = await Promise.all([this.redis.zrevrank(key, userId), this.redis.zscore(key, userId)]);
      if (rank !== null) me = { rank: rank + 1, xp: Number(score) };
    }
    return {
      source,
      period,
      entries: entries.map((e, i) => ({
        rank: i + 1,
        // First name only on public boards.
        name: (nameOf.get(e.userId) ?? '').split(' ')[0] || `Seeker ${e.userId.slice(0, 4).toUpperCase()}`,
        xp: e.xp,
        isMe: e.userId === userId,
      })),
      me,
    };
  }

  /** Rebuild the boards from xp_events (after a Redis flush, and nightly as a check). */
  async rebuildLeaderboards() {
    const now = new Date();
    for (const source of ['quiz', 'sanskrit'] as const) {
      const all = await this.db
        .select({ userId: xpEvents.userId, xp: sql<number>`sum(${xpEvents.amount})`.mapWith(Number) })
        .from(xpEvents)
        .where(eq(xpEvents.source, source))
        .groupBy(xpEvents.userId);
      const weekStart = new Date(now);
      weekStart.setUTCDate(now.getUTCDate() - ((now.getUTCDay() || 7) - 1));
      weekStart.setUTCHours(0, 0, 0, 0);
      const week = await this.db
        .select({ userId: xpEvents.userId, xp: sql<number>`sum(${xpEvents.amount})`.mapWith(Number) })
        .from(xpEvents)
        .where(and(eq(xpEvents.source, source), sql`${xpEvents.createdAt} >= ${weekStart}`))
        .groupBy(xpEvents.userId);
      for (const [key, rows] of [
        [boardKey(source, 'all', now), all],
        [boardKey(source, 'week', now), week],
      ] as const) {
        const tmp = `${key}:rebuild`;
        const m = this.redis.multi().del(tmp);
        for (const r of rows) m.zadd(tmp, r.xp, r.userId);
        if (rows.length) m.rename(tmp, key);
        else m.del(key);
        await m.exec();
      }
    }
    this.logger.log('Leaderboards rebuilt');
  }

  async exportData(userId: string) {
    const [events, owned] = await Promise.all([
      this.db.select().from(xpEvents).where(eq(xpEvents.userId, userId)),
      this.db.select().from(userBadges).where(eq(userBadges.userId, userId)),
    ]);
    return { xpEvents: events, badges: owned };
  }
}
