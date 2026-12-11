import { randomUUID } from 'node:crypto';
import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, gt, gte, lte, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { UserKeysService } from '../../common/crypto/user-keys.service.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { addDays, daysBetween, localDate } from '../../common/time/dates.js';
import { computeStreaks } from '../../common/time/streaks.js';
import { newerThanStored } from '../sync/lww.js';
import { MediaService } from '../media/media.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { pranayamAcknowledgements, pranayamLogs, pranayamTypes, type PranayamLevel } from './pranayam.schema.js';
import { SyncService } from '../sync/sync.service.js';

export interface PranayamLogInput {
  id?: string;
  typeId: string;
  level: PranayamLevel;
  rounds?: number;
  durationSeconds: number;
  startedAt?: Date;
  date?: string;
  note?: string | null;
  acknowledged?: boolean;
  clientUpdatedAt?: Date;
}

@Injectable()
export class PranayamService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly settings: SettingsService,
    private readonly keys: UserKeysService,
    private readonly sync: SyncService,
  ) {}

  /** Published types with levels, safety notes, media URLs and source, plus the general disclaimer. */
  async types() {
    return this.cache.wrap(publicCacheKey('pranayam', 'types'), 300, async () => {
      const rows = await this.db
        .select({
          id: pranayamTypes.id,
          slug: pranayamTypes.slug,
          name: pranayamTypes.name,
          summary: pranayamTypes.summary,
          instructions: pranayamTypes.instructions,
          benefits: pranayamTypes.benefits,
          safetyNotes: pranayamTypes.safetyNotes,
          contraindications: pranayamTypes.contraindications,
          warningLevel: pranayamTypes.warningLevel,
          technique: pranayamTypes.technique,
          levels: pranayamTypes.levels,
          voiceCues: pranayamTypes.voiceCues,
          videoKey: pranayamTypes.videoKey,
          audioKey: pranayamTypes.audioKey,
          imageKey: pranayamTypes.imageKey,
          sortOrder: pranayamTypes.sortOrder,
          license: pranayamTypes.license,
          attribution: pranayamTypes.attribution,
          sourceName: sources.name,
          sourceUrl: sources.url,
        })
        .from(pranayamTypes)
        .leftJoin(sources, eq(sources.id, pranayamTypes.sourceId))
        .where(eq(pranayamTypes.status, 'published'))
        .orderBy(asc(pranayamTypes.sortOrder), asc(pranayamTypes.slug));
      return {
        disclaimer: await this.settings.get('pranayam.disclaimer'),
        types: await this.media.withUrls(rows),
      };
    });
  }

  async type(idOrSlug: string) {
    const { types } = await this.types();
    const t = types.find((x) => x.id === idOrSlug || x.slug === idOrSlug);
    if (!t) throw new NotFoundException();
    return t;
  }

  acknowledgements(userId: string) {
    return this.db
      .select({ subject: pranayamAcknowledgements.subject, acknowledgedAt: pranayamAcknowledgements.acknowledgedAt })
      .from(pranayamAcknowledgements)
      .where(eq(pranayamAcknowledgements.userId, userId));
  }

  async acknowledge(userId: string, subject: string) {
    await this.db.insert(pranayamAcknowledgements).values({ userId, subject }).onConflictDoNothing();
    return this.acknowledgements(userId);
  }

  /**
   * Record a session. Every user must accept the general disclaimer once, and each
   * strong-warning type (Kapalbhati, Bhastrika…) separately, before a session is stored.
   */
  async log(userId: string, input: PranayamLogInput) {
    const [type] = await this.db.select().from(pranayamTypes).where(eq(pranayamTypes.id, input.typeId));
    if (!type) throw new BadRequestException('Unknown pranayam type');
    if (!type.levels.some((l) => l.level === input.level)) throw new BadRequestException('This type has no such level');

    const required = ['general', ...(type.warningLevel === 'strong' ? [type.id] : [])];
    if (input.acknowledged) {
      for (const subject of required) await this.db.insert(pranayamAcknowledgements).values({ userId, subject }).onConflictDoNothing();
    } else {
      const have = new Set((await this.acknowledgements(userId)).map((a) => a.subject));
      const missing = required.filter((s) => !have.has(s));
      if (missing.length) {
        throw new HttpException({ message: 'Accept the safety warning first', errorCode: 'acknowledgement_required', details: { subjects: missing } }, HttpStatus.PRECONDITION_REQUIRED);
      }
    }

    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    const startedAt = input.startedAt ?? new Date(Date.now() - input.durationSeconds * 1000);
    const values = {
      id: input.id ?? randomUUID(),
      userId,
      typeId: type.id,
      typeSlug: type.slug,
      level: input.level,
      rounds: input.rounds ?? 0,
      durationSeconds: input.durationSeconds,
      date: input.date ?? localDate(u?.timezone ?? 'Asia/Dhaka', startedAt),
      startedAt,
      noteEncrypted: input.note ? await this.keys.encryptFor(userId, input.note) : null,
      clientUpdatedAt: input.clientUpdatedAt ?? new Date(),
    };
    const { id: _id, userId: _u, ...set } = values;
    const [row] = await this.db
      .insert(pranayamLogs)
      .values(values)
      .onConflictDoUpdate({ target: pranayamLogs.id, set, where: and(newerThanStored(pranayamLogs.clientUpdatedAt), eq(pranayamLogs.userId, userId)) })
      .returning();
    if (row) return { row: await this.decrypt(userId, row), applied: true };
    const [stored] = await this.db.select().from(pranayamLogs).where(and(eq(pranayamLogs.id, values.id), eq(pranayamLogs.userId, userId)));
    if (!stored) throw new BadRequestException('Id belongs to another record');
    return { row: await this.decrypt(userId, stored), applied: false };
  }

  private async decrypt(userId: string, row: typeof pranayamLogs.$inferSelect) {
    const { noteEncrypted, ...rest } = row;
    return { ...rest, note: noteEncrypted ? await this.keys.decryptFor(userId, noteEncrypted) : null };
  }

  async deleteLog(userId: string, id: string) {
    const rows = await this.db.delete(pranayamLogs).where(and(eq(pranayamLogs.id, id), eq(pranayamLogs.userId, userId))).returning({ id: pranayamLogs.id });
    if (!rows.length) throw new NotFoundException();
    await this.sync.tombstone(userId, 'pranayam_sessions', id);
  }

  private async today(userId: string) {
    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    return localDate(u?.timezone ?? 'Asia/Dhaka');
  }

  async history(userId: string, opts: { from?: string; to?: string }) {
    const today = await this.today(userId);
    const to = opts.to ?? today;
    const from = opts.from ?? addDays(to, -29);
    if (from > to || daysBetween(from, to) > 400) throw new BadRequestException('Range must be 1–400 days');
    const rows = await this.db
      .select()
      .from(pranayamLogs)
      .where(and(eq(pranayamLogs.userId, userId), gte(pranayamLogs.date, from), lte(pranayamLogs.date, to)))
      .orderBy(desc(pranayamLogs.startedAt));
    return { from, to, sessions: await Promise.all(rows.map((r) => this.decrypt(userId, r))) };
  }

  /** Tracker: streak, totals, per-type and per-level breakdown, last 30 days of minutes. */
  async stats(userId: string) {
    const today = await this.today(userId);
    const [days, byType, byLevel] = await Promise.all([
      this.db
        .select({ date: pranayamLogs.date, sessions: sql<number>`count(*)`.mapWith(Number), seconds: sql<number>`sum(${pranayamLogs.durationSeconds})`.mapWith(Number) })
        .from(pranayamLogs)
        .where(eq(pranayamLogs.userId, userId))
        .groupBy(pranayamLogs.date),
      this.db
        .select({ typeSlug: pranayamLogs.typeSlug, sessions: sql<number>`count(*)`.mapWith(Number), seconds: sql<number>`sum(${pranayamLogs.durationSeconds})`.mapWith(Number) })
        .from(pranayamLogs)
        .where(eq(pranayamLogs.userId, userId))
        .groupBy(pranayamLogs.typeSlug),
      this.db
        .select({ level: pranayamLogs.level, sessions: sql<number>`count(*)`.mapWith(Number) })
        .from(pranayamLogs)
        .where(eq(pranayamLogs.userId, userId))
        .groupBy(pranayamLogs.level),
    ]);
    const streak = computeStreaks(days.map((d) => d.date), today);
    const since = addDays(today, -29);
    return {
      currentStreak: streak.current,
      longestStreak: streak.longest,
      totalSessions: days.reduce((n, d) => n + d.sessions, 0),
      totalMinutes: Math.round(days.reduce((n, d) => n + d.seconds, 0) / 60),
      daysPracticed: days.length,
      byType: byType.map((t) => ({ typeSlug: t.typeSlug, sessions: t.sessions, minutes: Math.round(t.seconds / 60) })),
      byLevel,
      last30Days: days
        .filter((d) => d.date >= since)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => ({ date: d.date, minutes: Math.round(d.seconds / 60), sessions: d.sessions })),
    };
  }

  /** Seconds of pranayam per day: feeds the Ashtanga Pranayama limb automatically. */
  async secondsByDate(userId: string, from: string, to: string): Promise<Map<string, number>> {
    const rows = await this.db
      .select({ date: pranayamLogs.date, seconds: sql<number>`sum(${pranayamLogs.durationSeconds})`.mapWith(Number) })
      .from(pranayamLogs)
      .where(and(eq(pranayamLogs.userId, userId), gte(pranayamLogs.date, from), lte(pranayamLogs.date, to)))
      .groupBy(pranayamLogs.date);
    return new Map(rows.map((r) => [r.date, r.seconds]));
  }

  async totalSeconds(userId: string) {
    const [r] = await this.db
      .select({ seconds: sql<number>`coalesce(sum(${pranayamLogs.durationSeconds}), 0)`.mapWith(Number), days: sql<number>`count(distinct ${pranayamLogs.date})`.mapWith(Number) })
      .from(pranayamLogs)
      .where(eq(pranayamLogs.userId, userId));
    return r;
  }

  async pull(userId: string, since: Date | null) {
    const rows = await this.db
      .select()
      .from(pranayamLogs)
      .where(and(eq(pranayamLogs.userId, userId), since ? gt(pranayamLogs.updatedAt, since) : undefined));
    return Promise.all(rows.map((r) => this.decrypt(userId, r)));
  }

  async exportData(userId: string) {
    const rows = await this.db.select().from(pranayamLogs).where(eq(pranayamLogs.userId, userId)).orderBy(asc(pranayamLogs.startedAt));
    return { acknowledgements: await this.acknowledgements(userId), sessions: await Promise.all(rows.map((r) => this.decrypt(userId, r))) };
  }

  /** Admin usage: sessions, minutes and users per type over a period. */
  async analytics(from: string, to: string) {
    const rows = await this.db
      .select({
        typeSlug: pranayamLogs.typeSlug,
        sessions: sql<number>`count(*)`.mapWith(Number),
        minutes: sql<number>`coalesce(sum(${pranayamLogs.durationSeconds}) / 60, 0)`.mapWith(Number),
        users: sql<number>`count(distinct ${pranayamLogs.userId})`.mapWith(Number),
      })
      .from(pranayamLogs)
      .where(and(gte(pranayamLogs.date, from), lte(pranayamLogs.date, to)))
      .groupBy(pranayamLogs.typeSlug)
      .orderBy(desc(sql`count(*)`));
    const [{ users: activeUsers }] = await this.db
      .select({ users: sql<number>`count(distinct ${pranayamLogs.userId})`.mapWith(Number) })
      .from(pranayamLogs)
      .where(and(gte(pranayamLogs.date, from), lte(pranayamLogs.date, to)));
    return { from, to, activeUsers, byType: rows };
  }
}
