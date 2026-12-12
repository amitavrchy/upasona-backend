import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, lte, or, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { sources, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { UserKeysService } from '../../common/crypto/user-keys.service.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { addDays, daysBetween, localDate } from '../../common/time/dates.js';
import { isUniqueViolation } from '../../db/errors.js';
import { newerThanStored } from '../sync/lww.js';
import { MediaService } from '../media/media.service.js';
import {
  planEnrollments,
  readingPlanDays,
  readingPlans,
  scriptureChapters,
  scriptureCommentaries,
  scriptureTexts,
  scriptureVerses,
  verseBookmarks,
  verseNotes,
  verseReads,
} from './scripture.schema.js';
import { SyncService } from '../sync/sync.service.js';
import { ref } from '../../db/ref.js';

type Enrollment = typeof planEnrollments.$inferSelect;
export const sortKeyOf = (chapter: number, verse: number) => chapter * 1000 + verse;

/** The plan day the user is on (pauses and catch-up shifts excluded), 1…planDays. */
export function currentPlanDay(e: Pick<Enrollment, 'startedOn' | 'status' | 'pausedOn' | 'offsetDays'>, planDays: number, today: string) {
  const until = e.status === 'paused' && e.pausedOn ? e.pausedOn : today;
  return Math.min(planDays, Math.max(1, daysBetween(e.startedOn, until) - e.offsetDays + 1));
}

/** Split an ordered verse list into N days, keeping each day's rows within one text. */
export function splitIntoDays(verses: { textId: string; sortKey: number }[], days: number) {
  const out: { day: number; textId: string; fromSortKey: number; toSortKey: number }[] = [];
  if (!verses.length) return out;
  const n = Math.min(days, verses.length);
  for (let d = 0; d < n; d++) {
    const chunk = verses.slice(Math.floor((d * verses.length) / n), Math.floor(((d + 1) * verses.length) / n));
    let start = chunk[0];
    for (let i = 1; i <= chunk.length; i++) {
      const cur = chunk[i];
      if (!cur || cur.textId !== start.textId) {
        out.push({ day: d + 1, textId: start.textId, fromSortKey: start.sortKey, toSortKey: chunk[i - 1].sortKey });
        start = cur;
      }
    }
  }
  return out;
}

@Injectable()
export class ScriptureService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly keys: UserKeysService,
    private readonly sync: SyncService,
  ) {}

  // ---------- public reading ----------

  texts() {
    return this.cache.wrap(publicCacheKey('scripture', 'texts'), 300, async () => {
      const rows = await this.db
        .select({
          id: scriptureTexts.id,
          slug: scriptureTexts.slug,
          kind: scriptureTexts.kind,
          title: scriptureTexts.title,
          description: scriptureTexts.description,
          tradition: scriptureTexts.tradition,
          coverKey: scriptureTexts.coverKey,
          license: scriptureTexts.license,
          attribution: scriptureTexts.attribution,
          sourceName: sources.name,
          verseCount: sql<number>`(select count(*) from scripture_verses v where v.text_id = ${ref(scriptureTexts.id)} and v.status = 'published')`.mapWith(Number),
          chapterCount: sql<number>`(select count(*) from scripture_chapters c where c.text_id = ${ref(scriptureTexts.id)})`.mapWith(Number),
        })
        .from(scriptureTexts)
        .leftJoin(sources, eq(sources.id, scriptureTexts.sourceId))
        .where(eq(scriptureTexts.status, 'published'))
        .orderBy(asc(scriptureTexts.sortOrder), asc(scriptureTexts.slug));
      return this.media.withUrls(rows);
    });
  }

  private async publishedText(slugOrId: string) {
    const texts = await this.texts();
    const t = texts.find((x) => x.slug === slugOrId || x.id === slugOrId);
    if (!t) throw new NotFoundException('Text not found');
    return t;
  }

  async text(slugOrId: string) {
    const t = await this.publishedText(slugOrId);
    return this.cache.wrap(publicCacheKey('scripture', 'text', t.id), 300, async () => {
      const [chapters, plans] = await Promise.all([
        this.db
          .select({
            id: scriptureChapters.id,
            number: scriptureChapters.number,
            title: scriptureChapters.title,
            summary: scriptureChapters.summary,
            verseCount: sql<number>`(select count(*) from scripture_verses v where v.chapter_id = ${ref(scriptureChapters.id)} and v.status = 'published')`.mapWith(Number),
          })
          .from(scriptureChapters)
          .where(eq(scriptureChapters.textId, t.id))
          .orderBy(asc(scriptureChapters.number)),
        this.plans(t.id),
      ]);
      return { ...t, chapters, plans };
    });
  }

  /** Published verses with their commentaries (and sources) for a sortKey range or chapter. */
  private async versesWhere(where: ReturnType<typeof and>) {
    const verses = await this.db
      .select({
        id: scriptureVerses.id,
        textId: scriptureVerses.textId,
        chapter: scriptureVerses.chapter,
        number: scriptureVerses.number,
        sortKey: scriptureVerses.sortKey,
        devanagari: scriptureVerses.devanagari,
        transliteration: scriptureVerses.transliteration,
        wordMeanings: scriptureVerses.wordMeanings,
        translation: scriptureVerses.translation,
        audioKey: scriptureVerses.audioKey,
        license: scriptureVerses.license,
        attribution: scriptureVerses.attribution,
        sourceName: sources.name,
      })
      .from(scriptureVerses)
      .leftJoin(sources, eq(sources.id, scriptureVerses.sourceId))
      .where(and(eq(scriptureVerses.status, 'published'), where))
      .orderBy(asc(scriptureVerses.sortKey));
    if (!verses.length) return [];
    const commentaries = await this.db
      .select({
        id: scriptureCommentaries.id,
        verseId: scriptureCommentaries.verseId,
        author: scriptureCommentaries.author,
        tradition: scriptureCommentaries.tradition,
        body: scriptureCommentaries.body,
        license: scriptureCommentaries.license,
        attribution: scriptureCommentaries.attribution,
        sourceName: sources.name,
        sourceUrl: sources.url,
      })
      .from(scriptureCommentaries)
      .leftJoin(sources, eq(sources.id, scriptureCommentaries.sourceId))
      .where(and(eq(scriptureCommentaries.status, 'published'), inArray(scriptureCommentaries.verseId, verses.map((v) => v.id))));
    const withUrls = await this.media.withUrls(verses);
    return withUrls.map((v) => ({ ...v, ref: `${v.chapter}.${v.number}`, commentaries: commentaries.filter((c) => c.verseId === v.id) }));
  }

  async chapter(slugOrId: string, number: number) {
    const t = await this.publishedText(slugOrId);
    return this.cache.wrap(publicCacheKey('scripture', 'chapter', t.id, number), 300, async () => {
      const [ch] = await this.db
        .select()
        .from(scriptureChapters)
        .where(and(eq(scriptureChapters.textId, t.id), eq(scriptureChapters.number, number)));
      if (!ch) throw new NotFoundException('Chapter not found');
      return { text: { id: t.id, slug: t.slug, title: t.title }, chapter: ch, verses: await this.versesWhere(eq(scriptureVerses.chapterId, ch.id)) };
    });
  }

  /**
   * A whole text for offline reading: every chapter with its published verses and commentaries.
   * `updatedAt` is the newest change, so the app can tell whether its copy is outdated.
   */
  async offlineText(slugOrId: string) {
    const t = await this.publishedText(slugOrId);
    return this.cache.wrap(publicCacheKey('scripture', 'offline', t.id), 300, async () => {
      const chapters = await this.db.select().from(scriptureChapters).where(eq(scriptureChapters.textId, t.id)).orderBy(asc(scriptureChapters.number));
      const verses = await this.versesWhere(eq(scriptureVerses.textId, t.id));
      const { rows } = await this.db.execute<{ updated_at: string | Date | null }>(
        sql`select greatest((select max(updated_at) from scripture_verses where text_id = ${t.id}), (select max(updated_at) from scripture_chapters where text_id = ${t.id})) as updated_at`,
      );
      const stamp = { updatedAt: rows[0]?.updated_at ?? null };
      return {
        text: t,
        updatedAt: stamp?.updatedAt ? new Date(stamp.updatedAt).toISOString() : null,
        verseCount: verses.length,
        chapters: chapters.map((ch) => ({ ...ch, verses: verses.filter((v) => v.chapter === ch.number) })),
      };
    });
  }

  async verse(id: string) {
    const [v] = await this.versesWhere(eq(scriptureVerses.id, id));
    if (!v) throw new NotFoundException();
    return v;
  }

  search(q: string, textId?: string, limit = 20) {
    const term = `%${q.replace(/[%_]/g, '\\$&')}%`;
    return this.db
      .select({
        id: scriptureVerses.id,
        textId: scriptureVerses.textId,
        chapter: scriptureVerses.chapter,
        number: scriptureVerses.number,
        devanagari: scriptureVerses.devanagari,
        translation: scriptureVerses.translation,
      })
      .from(scriptureVerses)
      .where(
        and(
          eq(scriptureVerses.status, 'published'),
          textId ? eq(scriptureVerses.textId, textId) : undefined,
          or(
            ilike(scriptureVerses.devanagari, term),
            ilike(sql`${scriptureVerses.translation}::text`, term),
            ilike(sql`${scriptureVerses.transliteration}::text`, term),
          ),
        ),
      )
      .orderBy(asc(scriptureVerses.textId), asc(scriptureVerses.sortKey))
      .limit(limit);
  }

  plans(textId?: string) {
    return this.db
      .select({
        id: readingPlans.id,
        slug: readingPlans.slug,
        textId: readingPlans.textId,
        title: readingPlans.title,
        description: readingPlans.description,
        days: readingPlans.days,
        isCustom: readingPlans.isCustom,
      })
      .from(readingPlans)
      .where(and(eq(readingPlans.status, 'published'), textId ? eq(readingPlans.textId, textId) : undefined))
      .orderBy(asc(readingPlans.days));
  }

  async plan(id: string, publishedOnly = true) {
    const [p] = await this.db
      .select()
      .from(readingPlans)
      .where(and(eq(readingPlans.id, id), publishedOnly ? eq(readingPlans.status, 'published') : undefined));
    if (!p) throw new NotFoundException('Plan not found');
    const days = await this.db.select().from(readingPlanDays).where(eq(readingPlanDays.planId, id)).orderBy(asc(readingPlanDays.day));
    return { ...p, schedule: days };
  }

  /** The verses for one day of a plan. */
  async planDayReading(planId: string, day: number) {
    const rows = await this.db
      .select()
      .from(readingPlanDays)
      .where(and(eq(readingPlanDays.planId, planId), eq(readingPlanDays.day, day)))
      .orderBy(asc(readingPlanDays.id));
    const parts = [];
    for (const r of rows) {
      parts.push({
        textId: r.textId,
        title: r.title,
        verses: await this.versesWhere(and(eq(scriptureVerses.textId, r.textId), gte(scriptureVerses.sortKey, r.fromSortKey), lte(scriptureVerses.sortKey, r.toSortKey))),
      });
    }
    return { day, parts };
  }

  // ---------- admin plan building ----------

  /** Fill a standard plan by spreading the texts' verses evenly over its days. */
  async generatePlan(planId: string, textIds?: string[]) {
    const plan = await this.plan(planId, false);
    const ids = textIds ?? (plan.textId ? [plan.textId] : []);
    if (!ids.length) throw new BadRequestException('Give textIds for a plan without a text');
    const verses: { textId: string; sortKey: number }[] = [];
    for (const textId of ids) {
      verses.push(
        ...(await this.db
          .select({ textId: scriptureVerses.textId, sortKey: scriptureVerses.sortKey })
          .from(scriptureVerses)
          .where(and(eq(scriptureVerses.textId, textId), sql`${scriptureVerses.status} <> 'archived'`))
          .orderBy(asc(scriptureVerses.sortKey))),
      );
    }
    if (!verses.length) throw new BadRequestException('These texts have no verses yet');
    const rows = splitIntoDays(verses, plan.days);
    const days = Math.max(...rows.map((r) => r.day));
    await this.db.transaction(async (tx) => {
      await tx.delete(readingPlanDays).where(eq(readingPlanDays.planId, planId));
      await tx.insert(readingPlanDays).values(rows.map((r) => ({ ...r, planId })));
      // Fewer verses than days: the plan becomes as long as its content.
      if (days < plan.days) await tx.update(readingPlans).set({ days }).where(eq(readingPlans.id, planId));
    });
    await this.invalidate();
    return { days, rows: rows.length, verses: verses.length };
  }

  /** Set a custom plan's days explicitly by verse references ("2.47"). */
  async setPlanDays(planId: string, days: { day: number; textId: string; fromRef: string; toRef: string; title?: Record<string, string | undefined> | null }[]) {
    const plan = await this.plan(planId, false);
    const toKey = (ref: string) => {
      const [c, v] = ref.split('.').map(Number);
      return sortKeyOf(c, v);
    };
    const rows = days.map((d) => {
      if (d.day > plan.days) throw new BadRequestException(`Day ${d.day} is past the plan length (${plan.days})`);
      const from = toKey(d.fromRef);
      const to = toKey(d.toRef);
      if (from > to) throw new BadRequestException(`Day ${d.day}: ${d.fromRef} comes after ${d.toRef}`);
      return { planId, day: d.day, textId: d.textId, fromSortKey: from, toSortKey: to, title: d.title?.bn ? (d.title as { bn: string }) : null };
    });
    await this.db.transaction(async (tx) => {
      await tx.delete(readingPlanDays).where(eq(readingPlanDays.planId, planId));
      await tx.insert(readingPlanDays).values(rows);
    });
    await this.invalidate();
    return { rows: rows.length };
  }

  invalidate() {
    return this.cache.delPrefix('pub:scripture:');
  }

  // ---------- enrollments ----------

  private async userToday(userId: string) {
    const [u] = await this.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    return { today: localDate(u?.timezone ?? 'Asia/Dhaka'), timezone: u?.timezone ?? 'Asia/Dhaka' };
  }

  private async view(e: Enrollment, today: string) {
    const [plan] = await this.db
      .select({ id: readingPlans.id, title: readingPlans.title, days: readingPlans.days, textId: readingPlans.textId })
      .from(readingPlans)
      .where(eq(readingPlans.id, e.planId));
    const days = plan?.days ?? 1;
    const current = currentPlanDay(e, days, today);
    const done = new Set(e.completedDays);
    const missed = Array.from({ length: current - 1 }, (_, i) => i + 1).filter((d) => !done.has(d));
    return {
      ...e,
      plan,
      currentDay: current,
      missedDays: missed,
      todayDone: done.has(current),
      progress: Math.min(1, done.size / days),
      expectedEnd: addDays(today, days - current),
    };
  }

  async enrollments(userId: string) {
    const { today } = await this.userToday(userId);
    const rows = await this.db.select().from(planEnrollments).where(eq(planEnrollments.userId, userId)).orderBy(desc(planEnrollments.createdAt));
    return Promise.all(rows.map((r) => this.view(r, today)));
  }

  private async own(userId: string, id: string) {
    const [e] = await this.db.select().from(planEnrollments).where(and(eq(planEnrollments.id, id), eq(planEnrollments.userId, userId)));
    if (!e) throw new NotFoundException('Enrollment not found');
    return e;
  }

  async enroll(userId: string, input: { id?: string; planId: string; startOn?: string; reminderTime?: string | null }) {
    await this.plan(input.planId);
    const { today } = await this.userToday(userId);
    try {
      const [row] = await this.db
        .insert(planEnrollments)
        .values({ id: input.id ?? randomUUID(), userId, planId: input.planId, startedOn: input.startOn ?? today, reminderTime: input.reminderTime ?? null, clientUpdatedAt: new Date() })
        .returning();
      return this.view(row, today);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Already following this plan');
      throw error;
    }
  }

  private async save(e: Enrollment, set: Partial<Enrollment>) {
    const [row] = await this.db
      .update(planEnrollments)
      .set({ ...set, clientUpdatedAt: new Date() })
      .where(eq(planEnrollments.id, e.id))
      .returning();
    return row;
  }

  async reading(userId: string, id: string, day?: number) {
    const e = await this.own(userId, id);
    const { today } = await this.userToday(userId);
    const v = await this.view(e, today);
    const d = day ?? v.currentDay;
    if (d < 1 || d > (v.plan?.days ?? 0)) throw new BadRequestException('No such day');
    return { enrollment: v, ...(await this.planDayReading(e.planId, d)) };
  }

  async completeDay(userId: string, id: string, day: number) {
    const e = await this.own(userId, id);
    const { today } = await this.userToday(userId);
    const v = await this.view(e, today);
    if (day < 1 || day > (v.plan?.days ?? 0)) throw new BadRequestException('No such day');
    if (day > v.currentDay) throw new BadRequestException('That day has not come yet');
    const completed = [...new Set([...e.completedDays, day])].sort((a, b) => a - b);
    const status = completed.length >= (v.plan?.days ?? Infinity) ? 'completed' : e.status;
    return this.view(await this.save(e, { completedDays: completed, status }), today);
  }

  async pause(userId: string, id: string) {
    const e = await this.own(userId, id);
    if (e.status !== 'active') throw new BadRequestException('Only an active plan can be paused');
    const { today } = await this.userToday(userId);
    return this.view(await this.save(e, { status: 'paused', pausedOn: today }), today);
  }

  async resume(userId: string, id: string) {
    const e = await this.own(userId, id);
    if (e.status !== 'paused' || !e.pausedOn) throw new BadRequestException('The plan is not paused');
    const { today } = await this.userToday(userId);
    return this.view(await this.save(e, { status: 'active', pausedOn: null, offsetDays: e.offsetDays + daysBetween(e.pausedOn, today) }), today);
  }

  /**
   * Catch-up after missed days. shift: move the schedule so today is the first unread day.
   * combine: keep the schedule and return every missed day's reading to read now.
   */
  async catchUp(userId: string, id: string, strategy: 'shift' | 'combine') {
    const e = await this.own(userId, id);
    const { today } = await this.userToday(userId);
    const v = await this.view(e, today);
    if (!v.missedDays.length) return { enrollment: v, readings: [] };
    if (strategy === 'shift') {
      const first = v.missedDays[0];
      const offsetDays = daysBetween(e.startedOn, today) + 1 - first;
      return { enrollment: await this.view(await this.save(e, { offsetDays }), today), readings: [] };
    }
    const readings = [];
    for (const d of v.missedDays.slice(0, 14)) readings.push(await this.planDayReading(e.planId, d));
    return { enrollment: v, readings };
  }

  async updateEnrollment(userId: string, id: string, reminderTime: string | null) {
    const e = await this.own(userId, id);
    const { today } = await this.userToday(userId);
    return this.view(await this.save(e, { reminderTime }), today);
  }

  async unenroll(userId: string, id: string) {
    await this.own(userId, id);
    await this.db.delete(planEnrollments).where(eq(planEnrollments.id, id));
    await this.sync.tombstone(userId, 'scripture_enrollments', id);
  }

  // ---------- bookmarks, notes, progress ----------

  bookmarks(userId: string) {
    return this.db
      .select({
        id: verseBookmarks.id,
        verseId: verseBookmarks.verseId,
        createdAt: verseBookmarks.updatedAt,
        textId: scriptureVerses.textId,
        chapter: scriptureVerses.chapter,
        number: scriptureVerses.number,
        devanagari: scriptureVerses.devanagari,
        translation: scriptureVerses.translation,
      })
      .from(verseBookmarks)
      .innerJoin(scriptureVerses, eq(scriptureVerses.id, verseBookmarks.verseId))
      .where(eq(verseBookmarks.userId, userId))
      .orderBy(desc(verseBookmarks.updatedAt));
  }

  async bookmark(userId: string, verseId: string, id?: string, clientUpdatedAt?: Date) {
    const [row] = await this.db
      .insert(verseBookmarks)
      .values({ id: id ?? randomUUID(), userId, verseId, clientUpdatedAt: clientUpdatedAt ?? new Date() })
      .onConflictDoUpdate({ target: [verseBookmarks.userId, verseBookmarks.verseId], set: { clientUpdatedAt: clientUpdatedAt ?? new Date() }, where: newerThanStored(verseBookmarks.clientUpdatedAt) })
      .returning();
    return { row, applied: !!row };
  }

  /** Sync deletes address records by id. */
  async removeBookmarkById(userId: string, id: string) {
    const [b] = await this.db.select({ verseId: verseBookmarks.verseId }).from(verseBookmarks).where(and(eq(verseBookmarks.id, id), eq(verseBookmarks.userId, userId)));
    return b ? (await this.removeBookmark(userId, b.verseId)).length > 0 : false;
  }

  async deleteNoteById(userId: string, id: string) {
    const [n] = await this.db.select({ verseId: verseNotes.verseId }).from(verseNotes).where(and(eq(verseNotes.id, id), eq(verseNotes.userId, userId)));
    return n ? (await this.deleteNote(userId, n.verseId)).length > 0 : false;
  }

  async removeBookmark(userId: string, verseId: string) {
    const rows = await this.db.delete(verseBookmarks).where(and(eq(verseBookmarks.userId, userId), eq(verseBookmarks.verseId, verseId))).returning({ id: verseBookmarks.id });
    for (const r of rows) await this.sync.tombstone(userId, 'scripture_bookmarks', r.id);
    return rows;
  }

  private async decryptNote(userId: string, n: typeof verseNotes.$inferSelect) {
    const { bodyEncrypted, ...rest } = n;
    return { ...rest, body: await this.keys.decryptFor(userId, bodyEncrypted) };
  }

  async notes(userId: string, verseId?: string) {
    const rows = await this.db
      .select()
      .from(verseNotes)
      .where(and(eq(verseNotes.userId, userId), verseId ? eq(verseNotes.verseId, verseId) : undefined))
      .orderBy(desc(verseNotes.updatedAt));
    return Promise.all(rows.map((r) => this.decryptNote(userId, r)));
  }

  async saveNote(userId: string, verseId: string, body: string, clientUpdatedAt?: Date, id?: string) {
    const values = { id: id ?? randomUUID(), userId, verseId, bodyEncrypted: await this.keys.encryptFor(userId, body), clientUpdatedAt: clientUpdatedAt ?? new Date() };
    const [row] = await this.db
      .insert(verseNotes)
      .values(values)
      .onConflictDoUpdate({
        target: [verseNotes.userId, verseNotes.verseId],
        set: { bodyEncrypted: values.bodyEncrypted, clientUpdatedAt: values.clientUpdatedAt },
        where: newerThanStored(verseNotes.clientUpdatedAt),
      })
      .returning();
    return { row: row ? await this.decryptNote(userId, row) : null, applied: !!row };
  }

  async deleteNote(userId: string, verseId: string) {
    const rows = await this.db.delete(verseNotes).where(and(eq(verseNotes.userId, userId), eq(verseNotes.verseId, verseId))).returning({ id: verseNotes.id });
    for (const r of rows) await this.sync.tombstone(userId, 'scripture_notes', r.id);
    return rows;
  }

  async markRead(userId: string, verseIds: string[]) {
    if (!verseIds.length) return { marked: 0 };
    const verses = await this.db.select({ id: scriptureVerses.id, textId: scriptureVerses.textId }).from(scriptureVerses).where(inArray(scriptureVerses.id, verseIds));
    if (!verses.length) return { marked: 0 };
    const rows = await this.db
      .insert(verseReads)
      .values(verses.map((v) => ({ userId, verseId: v.id, textId: v.textId })))
      .onConflictDoNothing()
      .returning({ id: verseReads.verseId });
    return { marked: rows.length };
  }

  /** Read share per text and the last verse read. */
  async progress(userId: string) {
    const texts = await this.texts();
    const reads = await this.db
      .select({ textId: verseReads.textId, read: count() })
      .from(verseReads)
      .where(eq(verseReads.userId, userId))
      .groupBy(verseReads.textId);
    const [last] = await this.db
      .select({ verseId: verseReads.verseId, textId: verseReads.textId, readAt: verseReads.readAt, chapter: scriptureVerses.chapter, number: scriptureVerses.number })
      .from(verseReads)
      .innerJoin(scriptureVerses, eq(scriptureVerses.id, verseReads.verseId))
      .where(eq(verseReads.userId, userId))
      .orderBy(desc(verseReads.readAt))
      .limit(1);
    return {
      lastRead: last ?? null,
      texts: texts.map((t) => {
        const read = reads.find((r) => r.textId === t.id)?.read ?? 0;
        return { textId: t.id, slug: t.slug, title: t.title, read, total: t.verseCount, share: t.verseCount ? Math.min(1, read / t.verseCount) : 0 };
      }),
    };
  }

  // ---------- sync & privacy ----------

  pullEnrollments(userId: string, since: Date | null) {
    return this.db.select().from(planEnrollments).where(and(eq(planEnrollments.userId, userId), since ? gt(planEnrollments.updatedAt, since) : undefined));
  }

  /** Offline enrollment changes (completed days, pause state, reminder) with last-write-wins. */
  async pushEnrollment(userId: string, r: { id: string; planId: string; startedOn: string; status: 'active' | 'paused' | 'completed'; pausedOn?: string | null; offsetDays: number; completedDays: number[]; reminderTime?: string | null; clientUpdatedAt: Date }) {
    const values = { ...r, userId, pausedOn: r.pausedOn ?? null, reminderTime: r.reminderTime ?? null };
    const { id: _id, userId: _u, planId: _p, ...set } = values;
    const [row] = await this.db
      .insert(planEnrollments)
      .values(values)
      .onConflictDoUpdate({ target: planEnrollments.id, set, where: and(newerThanStored(planEnrollments.clientUpdatedAt), eq(planEnrollments.userId, userId)) })
      .returning();
    return { applied: !!row };
  }

  pullBookmarks(userId: string, since: Date | null) {
    return this.db.select().from(verseBookmarks).where(and(eq(verseBookmarks.userId, userId), since ? gt(verseBookmarks.updatedAt, since) : undefined));
  }

  async pullNotes(userId: string, since: Date | null) {
    const rows = await this.db.select().from(verseNotes).where(and(eq(verseNotes.userId, userId), since ? gt(verseNotes.updatedAt, since) : undefined));
    return Promise.all(rows.map((r) => this.decryptNote(userId, r)));
  }

  pullReads(userId: string, since: Date | null) {
    return this.db
      .select({ id: verseReads.verseId, verseId: verseReads.verseId, textId: verseReads.textId, readAt: verseReads.readAt })
      .from(verseReads)
      .where(and(eq(verseReads.userId, userId), since ? gt(verseReads.readAt, since) : undefined));
  }

  async exportData(userId: string) {
    const [enrollments, bookmarks, notes, reads] = await Promise.all([
      this.db.select().from(planEnrollments).where(eq(planEnrollments.userId, userId)),
      this.db.select().from(verseBookmarks).where(eq(verseBookmarks.userId, userId)),
      this.notes(userId),
      this.db.select().from(verseReads).where(eq(verseReads.userId, userId)),
    ]);
    return { enrollments, bookmarks, notes, reads };
  }
}
