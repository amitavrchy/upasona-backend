import { createHmac } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, getTableName, gte, lt, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import type { Env } from '../../config/env.js';
import { REDIS } from '../../common/redis/redis.module.js';
import { ContentRegistry } from '../../common/content/content.registry.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays } from '../../common/time/dates.js';
import { UpasonaAdminService } from '../upasona/upasona.admin.service.js';
import { dauKey } from '../users/users.repository.js';
import type { AuthUser } from '../users/user.types.js';
import { analyticsDaily, analyticsEvents, type AnalyticsEventName } from './analytics.schema.js';

/** Event retention for opted-in product analytics. */
const RETENTION_DAYS = 180;

/** Funnels: the ordered events whose distinct actors are counted. */
export const FUNNELS: Record<string, { label: string; steps: { name: AnalyticsEventName; where?: Record<string, string | number> }[] }> = {
  onboarding: {
    label: 'Onboarding',
    steps: [
      { name: 'app_open' },
      { name: 'onboarding_step', where: { step: 1 } },
      { name: 'onboarding_step', where: { step: 2 } },
      { name: 'onboarding_step', where: { step: 3 } },
      { name: 'onboarding_complete' },
    ],
  },
  upasona: { label: 'Upasona session', steps: [{ name: 'upasona_open' }, { name: 'upasona_complete' }] },
  pranayam: { label: 'Pranayam session', steps: [{ name: 'pranayam_start' }, { name: 'pranayam_complete' }] },
  lesson: { label: 'Sanskrit lesson', steps: [{ name: 'lesson_start' }, { name: 'lesson_complete' }] },
  quiz: { label: 'Quiz', steps: [{ name: 'quiz_start' }, { name: 'quiz_complete' }] },
  donation: { label: 'Donation', steps: [{ name: 'donation_start' }, { name: 'donation_complete' }] },
};

export type IncomingEvent = { name: AnalyticsEventName; props?: Record<string, string | number | boolean>; occurredAt?: Date };

const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class AnalyticsService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: ConfigService<Env, true>,
    private readonly scheduler: SchedulerService,
    private readonly upasona: UpasonaAdminService,
    private readonly registry: ContentRegistry,
  ) {}

  onModuleInit() {
    this.scheduler.register({ name: 'analytics.rollup', pattern: '20 0 * * *', handler: () => this.rollup(addDays(today(), -1)) });
    this.scheduler.register({ name: 'analytics.retention', pattern: '40 3 * * *', handler: () => this.purge() });
  }

  /**
   * Content inventory for the dashboard: per registered content type, how many items exist and
   * (for workflow types) how many are in each status. One UNION query over the registered tables.
   */
  async contentCounts() {
    const types = this.registry.all();
    if (!types.length) return [];
    const parts = types.map((t) => {
      const name = getTableName(t.table);
      return t.workflow
        ? sql.raw(`select '${t.entityType}' as type, status::text as status, count(*)::int as n from "${name}" group by status`)
        : sql.raw(`select '${t.entityType}' as type, null as status, count(*)::int as n from "${name}"`);
    });
    const { rows } = await this.db.execute<{ type: string; status: string | null; n: number }>(sql.join(parts, sql.raw(' union all ')));
    return types
      .map((t) => {
        const mine = rows.filter((r) => r.type === t.entityType);
        const byStatus = Object.fromEntries(mine.filter((r) => r.status).map((r) => [r.status!, r.n]));
        return { entityType: t.entityType, module: t.module, path: t.path ?? null, workflow: t.workflow, total: mine.reduce((s, r) => s + r.n, 0), byStatus };
      })
      .sort((a, b) => a.module.localeCompare(b.module) || a.entityType.localeCompare(b.entityType));
  }

  // ---------- collection ----------

  /** Keyed hash: funnels can count people without the events naming them. */
  private actor(id: string) {
    return createHmac('sha256', this.config.get('JWT_SECRET', { infer: true })).update(`analytics:${id}`).digest('base64url').slice(0, 32);
  }

  /**
   * Store events only with consent: a signed-in user's saved choice, or (signed out) the
   * consent the client collected. Without it the batch is dropped.
   */
  async collect(user: AuthUser | null, b: { consent: boolean; anonymousId?: string; platform?: string; appVersion?: string; locale?: string; events: IncomingEvent[] }) {
    let consent = b.consent;
    if (user) {
      const [u] = await this.db.select({ c: users.analyticsConsent }).from(users).where(eq(users.id, user.id));
      consent = Boolean(u?.c);
    }
    const who = user?.id ?? b.anonymousId;
    if (!consent || !who) return { accepted: 0 };
    const now = Date.now();
    const rows = b.events
      // Clock-skewed or replayed batches: keep the last 7 days, never the future.
      .filter((e) => !e.occurredAt || (e.occurredAt.getTime() <= now + 300_000 && e.occurredAt.getTime() > now - 7 * 86_400_000))
      .map((e) => ({ name: e.name, actor: this.actor(who), platform: b.platform ?? null, appVersion: b.appVersion ?? null, locale: b.locale ?? null, props: e.props ?? {}, occurredAt: e.occurredAt ?? new Date() }));
    if (rows.length) await this.db.insert(analyticsEvents).values(rows);
    return { accepted: rows.length };
  }

  async purge() {
    const r = await this.db.delete(analyticsEvents).where(lt(analyticsEvents.occurredAt, sql`now() - make_interval(days => ${RETENTION_DAYS})`)).returning({ id: analyticsEvents.id });
    return r.length;
  }

  // ---------- active users ----------

  private async uniques(dates: string[]) {
    return dates.length ? this.redis.pfcount(...dates.map(dauKey)) : 0;
  }

  /** DAU for the day, WAU and MAU for the 7 and 30 days ending on it. */
  async activeOn(date: string) {
    const window = (n: number) => Array.from({ length: n }, (_, i) => addDays(date, -i));
    const [dau, wau, mau] = await Promise.all([this.uniques([date]), this.uniques(window(7)), this.uniques(window(30))]);
    return { dau, wau, mau };
  }

  /** Store a day's aggregates (nightly, for the previous UTC day). */
  async rollup(date: string) {
    const active = await this.activeOn(date);
    const [{ n }] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(users)
      .where(and(gte(users.createdAt, sql`${date}::date`), lt(users.createdAt, sql`${date}::date + 1`)));
    await this.db
      .insert(analyticsDaily)
      .values({ date, ...active, newUsers: n })
      .onConflictDoUpdate({ target: analyticsDaily.date, set: { ...active, newUsers: n, computedAt: new Date() } });
    return { date, ...active, newUsers: n };
  }

  // ---------- dashboard ----------

  async overview(days: number) {
    const to = today();
    const from = addDays(to, -(days - 1));
    const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
    const stored = new Map((await this.db.select().from(analyticsDaily).where(gte(analyticsDaily.date, from))).map((r) => [r.date, r]));
    const signups = new Map(
      (
        await this.db.execute<{ date: string; n: number }>(sql`
          select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as date, count(*)::int as n
          from users where created_at >= ${from}::date and role = 'user' group by 1`)
      ).rows.map((r) => [r.date, r.n]),
    );
    // Live HyperLogLog counts; fall back to the stored roll-up if Redis lost a day.
    const series = await Promise.all(
      dates.map(async (date) => {
        const live = await this.uniques([date]);
        return { date, dau: live || stored.get(date)?.dau || 0, newUsers: signups.get(date) ?? 0 };
      }),
    );
    const current = await this.activeOn(to);
    const [totals] = (
      await this.db.execute<{ users: number; consented: number; disabled: number }>(sql`
        select count(*) filter (where role = 'user')::int as users,
          count(*) filter (where role = 'user' and analytics_consent)::int as consented,
          count(*) filter (where disabled)::int as disabled
        from users`)
    ).rows;
    const platforms = (await this.db.execute<{ platform: string; devices: number }>(sql`select platform, count(*)::int as devices from devices group by 1 order by 2 desc`)).rows;
    const locales = (await this.db.execute<{ locale: string; users: number }>(sql`select locale::text as locale, count(*)::int as users from users where role = 'user' group by 1 order by 2 desc`)).rows;
    return {
      from,
      to,
      ...current,
      stickiness: current.mau ? current.dau / current.mau : 0,
      totals,
      series,
      platforms,
      locales,
    };
  }

  /** Completion and streaks across practices, with upasona drop-off from its own analytics. */
  async engagement(days: number) {
    const to = today();
    const from = addDays(to, -(days - 1));
    const upasona = await this.upasona.analytics({ from, to });
    const [other] = (
      await this.db.execute<Record<string, number>>(sql`
        select
          (select count(*)::int from pranayam_logs where date between ${from}::date and ${to}::date) as pranayam_sessions,
          (select count(distinct user_id)::int from pranayam_logs where date between ${from}::date and ${to}::date) as pranayam_users,
          (select count(*)::int from sanskrit_lesson_progress where completed_at >= ${from}::date) as lessons_completed,
          (select count(*)::int from quiz_attempts where started_at >= ${from}::date) as quizzes_started,
          (select count(*)::int from quiz_attempts where completed_at >= ${from}::date) as quizzes_completed,
          (select count(*)::int from plan_enrollments where created_at >= ${from}::date) as plans_started,
          (select count(*)::int from plan_enrollments where status = 'completed' and updated_at >= ${from}::date) as plans_completed,
          (select count(*)::int from kids_progress where updated_at >= ${from}::date) as stories_opened,
          (select count(*)::int from kids_progress where completed and completed_at >= ${from}::date) as stories_completed`)
    ).rows;
    const rate = (done: number, started: number) => (started ? Math.min(1, done / started) : 0);
    const upasonaRate = upasona.daily.length ? upasona.daily.reduce((s, d) => s + d.completionRate, 0) / upasona.daily.length : 0;
    return {
      from,
      to,
      completion: {
        upasona: upasonaRate,
        quiz: rate(other.quizzes_completed, other.quizzes_started),
        readingPlans: rate(other.plans_completed, other.plans_started),
        kidsStories: rate(other.stories_completed, other.stories_opened),
      },
      counts: other,
      upasona: { daily: upasona.daily, totals: upasona.totals, bySlot: upasona.bySlot },
      streakDistribution: upasona.streakDistribution,
      dropOff: upasona.dropOff,
    };
  }

  /** Distinct opted-in actors reaching each step (an actor counts for a step only after reaching the previous one). */
  async funnel(name: string, days: number) {
    const f = FUNNELS[name];
    if (!f) return null;
    const since = new Date(Date.now() - days * 86_400_000);
    let previous: Set<string> | null = null;
    const steps: { name: string; where?: Record<string, string | number>; actors: number; conversion: number }[] = [];
    for (const step of f.steps) {
      const conds = [eq(analyticsEvents.name, step.name), gte(analyticsEvents.occurredAt, since)];
      for (const [k, v] of Object.entries(step.where ?? {})) conds.push(sql`${analyticsEvents.props} ->> ${k} = ${String(v)}`);
      const rows = await this.db.selectDistinct({ actor: analyticsEvents.actor }).from(analyticsEvents).where(and(...conds));
      const reached: Set<string> = new Set(rows.map((r) => r.actor).filter((a) => !previous || previous.has(a)));
      steps.push({ name: step.name, where: step.where, actors: reached.size, conversion: steps.length && steps[0].actors ? reached.size / steps[0].actors : 1 });
      previous = reached;
    }
    return {
      funnel: name,
      label: f.label,
      days,
      steps: steps.map((s, i) => ({ ...s, dropOff: i ? 1 - (steps[i - 1].actors ? s.actors / steps[i - 1].actors : 0) : 0 })),
    };
  }

  /** Most-used content over the period. */
  async popular(days: number, limit: number) {
    const since = sql`now() - make_interval(days => ${days})`;
    const q = async (s: ReturnType<typeof sql>) => (await this.db.execute<Record<string, unknown>>(s)).rows;
    const [audio, books, plans, quizzes, lessons, stories, names] = await Promise.all([
      q(sql`select t.id, t.title, count(*)::int as plays, count(distinct p.user_id)::int as listeners, coalesce(sum(p.seconds) / 60, 0)::int as minutes
            from audio_plays p join audio_tracks t on t.id = p.track_id where p.created_at >= ${since} group by t.id order by plays desc limit ${limit}`),
      q(sql`select b.id, b.title, count(*)::int as readers from library_positions lp join library_books b on b.id = lp.book_id
            where lp.updated_at >= ${since} group by b.id order by readers desc limit ${limit}`),
      q(sql`select rp.id, rp.title, count(*)::int as enrollments, count(*) filter (where e.status = 'completed')::int as completed
            from plan_enrollments e join reading_plans rp on rp.id = e.plan_id where e.created_at >= ${since} group by rp.id order by enrollments desc limit ${limit}`),
      q(sql`select qz.id, qz.title, count(*)::int as attempts, count(a.completed_at)::int as completed
            from quiz_attempts a join quizzes qz on qz.id = a.quiz_id where a.started_at >= ${since} group by qz.id order by attempts desc limit ${limit}`),
      q(sql`select l.id, l.title, count(*)::int as completions from sanskrit_lesson_progress lp join sanskrit_lessons l on l.id = lp.lesson_id
            where lp.completed_at >= ${since} group by l.id order by completions desc limit ${limit}`),
      q(sql`select s.id, s.title, count(*)::int as readers, count(*) filter (where kp.completed)::int as completed
            from kids_progress kp join kids_stories s on s.id = kp.story_id where kp.updated_at >= ${since} group by s.id order by readers desc limit ${limit}`),
      q(sql`select n.id, n.latin as title, count(*)::int as favorites from name_favorites f join baby_names n on n.id = f.name_id
            where f.created_at >= ${since} group by n.id order by favorites desc limit ${limit}`),
    ]);
    return { days, audio, books, plans, quizzes, lessons, stories, names };
  }

  /** Stored daily roll-ups for longer ranges (CSV-friendly). */
  history(from: string, to: string) {
    return this.db.select().from(analyticsDaily).where(and(gte(analyticsDaily.date, from), lt(analyticsDaily.date, addDays(to, 1)))).orderBy(asc(analyticsDaily.date));
  }
}
