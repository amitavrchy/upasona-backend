import { randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gt, gte, lte, or, sql, arrayContains } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import type { LocalizedText } from '../../common/localized.js';
import { newerThanStored } from '../sync/lww.js';
import { MediaService } from '../media/media.service.js';
import { kidsProgress, kidsSettings, kidsStories } from './kids.schema.js';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const CHALLENGE_TTL = 300;
const GATE_TTL = 600;
const MAX_PIN_FAILURES = 5;
const LOCK_MINUTES = 15;

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const DEVA_DIGITS = '०१२३४५६७८९';
const digits = (n: number, set: string) => String(n).replace(/\d/g, (d) => set[Number(d)]);

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pin, salt, 32);
  return `${salt.toString('base64')}:${hash.toString('base64')}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const actual = await scryptAsync(pin, Buffer.from(salt, 'base64'), 32);
  const expected = Buffer.from(hash, 'base64');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const summary = {
  id: kidsStories.id,
  slug: kidsStories.slug,
  title: kidsStories.title,
  summary: kidsStories.summary,
  coverKey: kidsStories.coverKey,
  ageMin: kidsStories.ageMin,
  ageMax: kidsStories.ageMax,
  readingMinutes: kidsStories.readingMinutes,
  tags: kidsStories.tags,
  license: kidsStories.license,
  attribution: kidsStories.attribution,
};

@Injectable()
export class KidsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
  ) {}

  // ---------- stories ----------

  stories(q: { age?: number; tag?: string }) {
    return this.cache.wrap(publicCacheKey('kids', 'stories', q.age, q.tag), 300, async () => {
      const rows = await this.db
        .select({ ...summary, hasAudio: sql<boolean>`${kidsStories.audio} <> '{}'::jsonb`, questions: sql<number>`jsonb_array_length(${kidsStories.quiz})`.mapWith(Number) })
        .from(kidsStories)
        .where(
          and(
            eq(kidsStories.status, 'published'),
            q.age !== undefined ? and(lte(kidsStories.ageMin, q.age), gte(kidsStories.ageMax, q.age)) : undefined,
            q.tag ? arrayContains(kidsStories.tags, [q.tag]) : undefined,
          ),
        )
        .orderBy(asc(kidsStories.sortOrder), asc(kidsStories.slug));
      return this.media.withUrls(rows);
    });
  }

  private async load(idOrSlug: string) {
    const [row] = await this.db
      .select({ s: kidsStories, sourceName: sources.name, sourceUrl: sources.url })
      .from(kidsStories)
      .leftJoin(sources, eq(sources.id, kidsStories.sourceId))
      .where(and(eq(kidsStories.status, 'published'), or(sql`${kidsStories.id}::text = ${idOrSlug}`, eq(kidsStories.slug, idOrSlug))));
    if (!row) throw new NotFoundException('Story not found');
    return row;
  }

  /** Pages with illustrations, narration per language, the moral and the quiz (answers withheld). */
  async story(idOrSlug: string) {
    const { s, sourceName, sourceUrl } = await this.load(idOrSlug);
    const audio: Record<string, string | null> = {};
    for (const [locale, key] of Object.entries(s.audio)) audio[locale] = await this.media.url(key);
    return {
      id: s.id,
      slug: s.slug,
      title: s.title,
      summary: s.summary,
      coverUrl: await this.media.url(s.coverKey),
      pages: await Promise.all(s.pages.map(async (p) => ({ text: p.text, imageUrl: await this.media.url(p.imageKey ?? null) }))),
      audio,
      moral: s.moral,
      quiz: s.quiz.map((q, i) => ({ index: i, prompt: q.prompt, options: q.options })),
      ageMin: s.ageMin,
      ageMax: s.ageMax,
      readingMinutes: s.readingMinutes,
      tags: s.tags,
      license: s.license,
      attribution: s.attribution,
      sourceName,
      sourceUrl,
    };
  }

  async submitQuiz(idOrSlug: string, answers: number[], userId: string | null) {
    const { s } = await this.load(idOrSlug);
    const results = s.quiz.map((q, i) => ({ index: i, correct: answers[i] === q.correctIndex, correctIndex: q.correctIndex }));
    const score = results.filter((r) => r.correct).length;
    if (userId) {
      const now = new Date();
      await this.db
        .insert(kidsProgress)
        .values({ userId, storyId: s.id, lastPage: s.pages.length - 1, completed: true, quizScore: score, quizTotal: results.length, completedAt: now, clientUpdatedAt: now })
        .onConflictDoUpdate({
          target: [kidsProgress.userId, kidsProgress.storyId],
          set: { completed: true, quizScore: sql`greatest(coalesce(${kidsProgress.quizScore}, 0), ${score})`, quizTotal: results.length, completedAt: sql`coalesce(${kidsProgress.completedAt}, ${now.toISOString()}::timestamptz)`, clientUpdatedAt: now },
        });
    }
    return { score, total: results.length, results, moral: s.moral };
  }

  progress(userId: string) {
    return this.db
      .select({ storyId: kidsProgress.storyId, slug: kidsStories.slug, title: kidsStories.title, lastPage: kidsProgress.lastPage, completed: kidsProgress.completed, quizScore: kidsProgress.quizScore, quizTotal: kidsProgress.quizTotal, completedAt: kidsProgress.completedAt, updatedAt: kidsProgress.updatedAt })
      .from(kidsProgress)
      .innerJoin(kidsStories, eq(kidsStories.id, kidsProgress.storyId))
      .where(eq(kidsProgress.userId, userId))
      .orderBy(sql`${kidsProgress.updatedAt} desc`);
  }

  async saveProgress(userId: string, storyId: string, r: { lastPage: number; completed?: boolean; clientUpdatedAt?: Date }) {
    const clientUpdatedAt = r.clientUpdatedAt ?? new Date();
    const completed = r.completed ?? false;
    const [row] = await this.db
      .insert(kidsProgress)
      .values({ userId, storyId, lastPage: r.lastPage, completed, completedAt: completed ? clientUpdatedAt : null, clientUpdatedAt })
      .onConflictDoUpdate({
        target: [kidsProgress.userId, kidsProgress.storyId],
        // Completion is sticky: an older device can't un-complete a story.
        set: { lastPage: r.lastPage, completed: sql`${kidsProgress.completed} or ${completed}`, completedAt: sql`coalesce(${kidsProgress.completedAt}, excluded.completed_at)`, clientUpdatedAt },
        where: newerThanStored(kidsProgress.clientUpdatedAt),
      })
      .returning();
    return { row, applied: !!row };
  }

  pullProgress(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(kidsProgress)
      .where(and(eq(kidsProgress.userId, userId), since ? gt(kidsProgress.updatedAt, since) : undefined))
      .then((rows) => rows.map((r) => ({ id: r.storyId, ...r })));
  }

  // ---------- parental gate ----------

  /** An adult-level arithmetic question (two-digit × one-digit), valid for 5 minutes and one try. */
  async challenge() {
    const a = randomInt(12, 40);
    const b = randomInt(3, 10);
    const id = randomUUID();
    await this.cache.set(`kids:gate:c:${id}`, a * b, CHALLENGE_TTL);
    const question: LocalizedText = {
      bn: `${digits(a, BN_DIGITS)} × ${digits(b, BN_DIGITS)} = ?`,
      en: `${a} × ${b} = ?`,
      hi: `${digits(a, DEVA_DIGITS)} × ${digits(b, DEVA_DIGITS)} = ?`,
      sa: `${digits(a, DEVA_DIGITS)} × ${digits(b, DEVA_DIGITS)} = ?`,
    };
    return { challengeId: id, question, expiresIn: CHALLENGE_TTL };
  }

  private async issue(userId: string | null) {
    const token = randomBytes(24).toString('base64url');
    await this.cache.set(`kids:gate:t:${token}`, userId ?? 'guest', GATE_TTL);
    return { gateToken: token, expiresAt: new Date(Date.now() + GATE_TTL * 1000) };
  }

  async answerChallenge(challengeId: string, answer: number, userId: string | null) {
    const key = `kids:gate:c:${challengeId}`;
    const expected = await this.cache.get<number>(key);
    await this.cache.del(key); // one attempt per challenge
    if (expected === undefined || expected !== answer) throw new ForbiddenException({ message: 'Incorrect answer', errorCode: 'gate_failed' });
    return this.issue(userId);
  }

  async settings(userId: string) {
    const [row] = await this.db.select().from(kidsSettings).where(eq(kidsSettings.userId, userId));
    return { hasPin: !!row?.pinHash, childAge: row?.childAge ?? null, dailyLimitMinutes: row?.dailyLimitMinutes ?? null };
  }

  async answerPin(userId: string, pin: string) {
    const [row] = await this.db.select().from(kidsSettings).where(eq(kidsSettings.userId, userId));
    if (!row?.pinHash) throw new NotFoundException('No parental PIN set');
    if (row.lockedUntil && row.lockedUntil > new Date()) {
      throw new HttpException({ message: 'Too many attempts. Try again later.', errorCode: 'gate_locked', details: { lockedUntil: row.lockedUntil } }, HttpStatus.TOO_MANY_REQUESTS);
    }
    if (!(await verifyPin(pin, row.pinHash))) {
      const failures = row.failedAttempts + 1;
      const lock = failures >= MAX_PIN_FAILURES;
      await this.db
        .update(kidsSettings)
        .set({ failedAttempts: lock ? 0 : failures, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null })
        .where(eq(kidsSettings.userId, userId));
      throw new ForbiddenException({ message: 'Incorrect PIN', errorCode: 'gate_failed', details: { attemptsLeft: lock ? 0 : MAX_PIN_FAILURES - failures } });
    }
    await this.db.update(kidsSettings).set({ failedAttempts: 0, lockedUntil: null }).where(eq(kidsSettings.userId, userId));
    return this.issue(userId);
  }

  /** Changing kids settings needs a gate token issued to this user in the last 10 minutes. */
  async requireGate(userId: string, token: string | undefined) {
    const owner = token ? await this.cache.get<string>(`kids:gate:t:${token}`) : undefined;
    if (owner !== userId) throw new ForbiddenException({ message: 'Parental gate required', errorCode: 'parental_gate_required' });
  }

  async saveSettings(userId: string, patch: { pin?: string | null; childAge?: number | null; dailyLimitMinutes?: number | null }) {
    const set: Partial<typeof kidsSettings.$inferInsert> = {};
    if (patch.pin !== undefined) set.pinHash = patch.pin === null ? null : await hashPin(patch.pin);
    if (patch.childAge !== undefined) set.childAge = patch.childAge;
    if (patch.dailyLimitMinutes !== undefined) set.dailyLimitMinutes = patch.dailyLimitMinutes;
    await this.db
      .insert(kidsSettings)
      .values({ userId, ...set })
      .onConflictDoUpdate({ target: kidsSettings.userId, set: { ...set, failedAttempts: 0, lockedUntil: null } });
    return this.settings(userId);
  }

  async exportData(userId: string) {
    const [progress, settings] = await Promise.all([
      this.db.select().from(kidsProgress).where(eq(kidsProgress.userId, userId)),
      this.settings(userId),
    ]);
    return { progress, settings };
  }
}
