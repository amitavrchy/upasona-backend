import { randomBytes, randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { contentVersions, sources, users } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { pickText } from '../../common/localized.js';
import { localDate } from '../../common/time/dates.js';
import { newerThanStored } from '../sync/lww.js';
import { GamificationService } from '../gamification/gamification.service.js';
import { MediaService } from '../media/media.service.js';
import { certificatePdf } from './certificate.js';
import { checkAnswer, publicData, sm2 } from './sanskrit.logic.js';
import {
  sanskritAttempts,
  sanskritCertificates,
  sanskritCourses,
  sanskritExercises,
  sanskritLessonProgress,
  sanskritLessons,
  sanskritSrs,
  sanskritTestAttempts,
  sanskritTests,
  sanskritUnits,
  sanskritWords,
  type LessonBlock,
} from './sanskrit.schema.js';
import { ref } from '../../db/ref.js';

type Exercise = typeof sanskritExercises.$inferSelect;
const NEW_CARDS_PER_DAY = 10;

@Injectable()
export class SanskritService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly media: MediaService,
    private readonly gamification: GamificationService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.gamification.registerMetric('lessons_completed', async (userId) => {
      const [r] = await this.db.select({ n: count() }).from(sanskritLessonProgress).where(eq(sanskritLessonProgress.userId, userId));
      return r.n;
    });
    this.gamification.registerMetric('tests_passed', async (userId) => {
      const [r] = await this.db
        .select({ n: sql<number>`count(distinct ${sanskritTestAttempts.testId})`.mapWith(Number) })
        .from(sanskritTestAttempts)
        .where(and(eq(sanskritTestAttempts.userId, userId), eq(sanskritTestAttempts.passed, true)));
      return r.n;
    });
    this.gamification.registerMetric('flashcards_reviewed', async (userId) => {
      const [r] = await this.db
        .select({ n: sql<number>`coalesce(sum(${sanskritSrs.reviews}), 0)`.mapWith(Number) })
        .from(sanskritSrs)
        .where(eq(sanskritSrs.userId, userId));
      return r.n;
    });
  }

  private async userToday(userId: string) {
    const [u] = await this.db.select({ timezone: users.timezone, name: users.name }).from(users).where(eq(users.id, userId));
    return { today: localDate(u?.timezone ?? 'Asia/Dhaka'), name: u?.name ?? '' };
  }

  // ---------- catalogue ----------

  courses() {
    return this.cache.wrap(publicCacheKey('sanskrit', 'courses'), 300, async () => {
      const rows = await this.db
        .select({
          id: sanskritCourses.id,
          slug: sanskritCourses.slug,
          subject: sanskritCourses.subject,
          title: sanskritCourses.title,
          description: sanskritCourses.description,
          level: sanskritCourses.level,
          coverKey: sanskritCourses.coverKey,
          license: sanskritCourses.license,
          attribution: sanskritCourses.attribution,
          sourceName: sources.name,
          lessons: sql<number>`(select count(*) from sanskrit_lessons l where l.course_id = ${ref(sanskritCourses.id)} and l.status = 'published')`.mapWith(Number),
        })
        .from(sanskritCourses)
        .leftJoin(sources, eq(sources.id, sanskritCourses.sourceId))
        .where(eq(sanskritCourses.status, 'published'))
        .orderBy(asc(sanskritCourses.level), asc(sanskritCourses.sortOrder));
      return this.media.withUrls(rows);
    });
  }

  /** Course outline: units → published lessons, plus its tests. */
  async course(slugOrId: string) {
    const course = (await this.courses()).find((c) => c.slug === slugOrId || c.id === slugOrId);
    if (!course) throw new NotFoundException('Course not found');
    return this.cache.wrap(publicCacheKey('sanskrit', 'course', course.id), 300, async () => {
      const [units, lessons, tests] = await Promise.all([
        this.db.select().from(sanskritUnits).where(eq(sanskritUnits.courseId, course.id)).orderBy(asc(sanskritUnits.position)),
        this.db
          .select({ id: sanskritLessons.id, unitId: sanskritLessons.unitId, title: sanskritLessons.title, position: sanskritLessons.position, xp: sanskritLessons.xp })
          .from(sanskritLessons)
          .where(and(eq(sanskritLessons.courseId, course.id), eq(sanskritLessons.status, 'published')))
          .orderBy(asc(sanskritLessons.position)),
        this.db
          .select({ id: sanskritTests.id, title: sanskritTests.title, level: sanskritTests.level, passingScore: sanskritTests.passingScore, certificate: sanskritTests.certificate })
          .from(sanskritTests)
          .where(and(eq(sanskritTests.courseId, course.id), eq(sanskritTests.status, 'published'))),
      ]);
      return {
        ...course,
        units: units.map((u) => ({ id: u.id, title: u.title, position: u.position, lessons: lessons.filter((l) => l.unitId === u.id) })),
        tests,
      };
    });
  }

  private async blocksWithUrls(blocks: LessonBlock[]) {
    return Promise.all(blocks.map(async (b) => ('key' in b ? { ...b, url: await this.media.url(b.key) } : b)));
  }

  private async publicExercises(rows: Exercise[], seed: string) {
    return Promise.all(
      rows.map(async (e) => {
        const data = publicData(e.type, e.data, `${seed}:${e.id}`);
        if (typeof data.audioKey === 'string') data.audioUrl = await this.media.url(data.audioKey);
        return { id: e.id, type: e.type, prompt: e.prompt, position: e.position, xp: e.xp, data };
      }),
    );
  }

  /** A published lesson with its blocks (media URLs) and exercises without answers. */
  async lesson(id: string, userId?: string) {
    const [l] = await this.db
      .select()
      .from(sanskritLessons)
      .where(and(eq(sanskritLessons.id, id), eq(sanskritLessons.status, 'published')));
    if (!l) throw new NotFoundException('Lesson not found');
    const exercises = await this.db.select().from(sanskritExercises).where(eq(sanskritExercises.lessonId, id)).orderBy(asc(sanskritExercises.position));
    return {
      id: l.id,
      courseId: l.courseId,
      unitId: l.unitId,
      title: l.title,
      xp: l.xp,
      license: l.license,
      attribution: l.attribution,
      blocks: await this.blocksWithUrls(l.blocks),
      exercises: await this.publicExercises(exercises, userId ?? 'anon'),
    };
  }

  // ---------- answering, lessons, tests ----------

  private async exercise(id: string) {
    const [e] = await this.db.select().from(sanskritExercises).where(eq(sanskritExercises.id, id));
    if (!e) throw new NotFoundException('Exercise not found');
    return e;
  }

  async answer(userId: string, exerciseId: string, answer: unknown, recordingKey?: string) {
    const e = await this.exercise(exerciseId);
    if (!e.lessonId) throw new BadRequestException('Test exercises are answered through the test');
    if (recordingKey && !recordingKey.startsWith(this.media.ownKey(`users/${userId}/recordings/`))) throw new BadRequestException('Not your recording');
    const result = checkAnswer(e.type, e.data, answer);
    await this.db.insert(sanskritAttempts).values({ userId, exerciseId, correct: result.correct, score: result.score, answer: answer ?? null, recordingKey: recordingKey ?? null });
    if (e.type === 'flashcard') await this.review(userId, `ex:${e.id}`, Math.round(result.score / 20));
    const reward = result.correct ? await this.gamification.award(userId, { source: 'sanskrit', amount: e.xp, refType: 'sanskrit_exercise', refId: e.id }) : { xp: 0, newBadges: [] };
    return { ...result, explanation: e.explanation, ...reward };
  }

  /** Mark a lesson complete (score = share of its exercises answered correctly). XP once per lesson. */
  async completeLesson(userId: string, lessonId: string) {
    const [l] = await this.db.select().from(sanskritLessons).where(and(eq(sanskritLessons.id, lessonId), eq(sanskritLessons.status, 'published')));
    if (!l) throw new NotFoundException('Lesson not found');
    const exercises = await this.db.select({ id: sanskritExercises.id }).from(sanskritExercises).where(eq(sanskritExercises.lessonId, lessonId));
    let score = 100;
    if (exercises.length) {
      const [r] = await this.db
        .select({ n: sql<number>`count(distinct ${sanskritAttempts.exerciseId})`.mapWith(Number) })
        .from(sanskritAttempts)
        .where(and(eq(sanskritAttempts.userId, userId), eq(sanskritAttempts.correct, true), inArray(sanskritAttempts.exerciseId, exercises.map((e) => e.id))));
      score = Math.round((r.n / exercises.length) * 100);
    }
    await this.db
      .insert(sanskritLessonProgress)
      .values({ userId, lessonId, score })
      .onConflictDoUpdate({ target: [sanskritLessonProgress.userId, sanskritLessonProgress.lessonId], set: { score: sql`greatest(${sanskritLessonProgress.score}, ${score})` } });
    const reward = await this.gamification.award(userId, { source: 'sanskrit', amount: l.xp, refType: 'sanskrit_lesson', refId: l.id });
    return { lessonId, score, ...reward, next: await this.nextLesson(userId, l.courseId) };
  }

  private async nextLesson(userId: string, courseId: string) {
    const outline = await this.course(courseId);
    const done = new Set(
      (await this.db.select({ id: sanskritLessonProgress.lessonId }).from(sanskritLessonProgress).where(eq(sanskritLessonProgress.userId, userId))).map((r) => r.id),
    );
    for (const u of outline.units) for (const l of u.lessons) if (!done.has(l.id)) return { id: l.id, title: l.title };
    return null;
  }

  /** Per course: lessons done, average score, next lesson, tests passed and certificates. */
  async progress(userId: string) {
    const courses = await this.courses();
    const done = await this.db
      .select({ lessonId: sanskritLessonProgress.lessonId, score: sanskritLessonProgress.score, courseId: sanskritLessons.courseId })
      .from(sanskritLessonProgress)
      .innerJoin(sanskritLessons, eq(sanskritLessons.id, sanskritLessonProgress.lessonId))
      .where(eq(sanskritLessonProgress.userId, userId));
    const passed = await this.db
      .selectDistinct({ testId: sanskritTestAttempts.testId })
      .from(sanskritTestAttempts)
      .where(and(eq(sanskritTestAttempts.userId, userId), eq(sanskritTestAttempts.passed, true)));
    return {
      courses: await Promise.all(
        courses.map(async (c) => {
          const mine = done.filter((d) => d.courseId === c.id);
          return {
            courseId: c.id,
            slug: c.slug,
            title: c.title,
            completed: mine.length,
            total: c.lessons,
            averageScore: mine.length ? Math.round(mine.reduce((n, d) => n + d.score, 0) / mine.length) : null,
            next: await this.nextLesson(userId, c.id),
          };
        }),
      ),
      testsPassed: passed.map((p) => p.testId),
      certificates: await this.certificates(userId),
    };
  }

  async test(id: string, userId: string) {
    const [t] = await this.db.select().from(sanskritTests).where(and(eq(sanskritTests.id, id), eq(sanskritTests.status, 'published')));
    if (!t) throw new NotFoundException('Test not found');
    const exercises = await this.db.select().from(sanskritExercises).where(eq(sanskritExercises.testId, id)).orderBy(asc(sanskritExercises.position));
    return { ...t, exercises: await this.publicExercises(exercises, userId) };
  }

  /** Grade a level test; passing awards XP once and, for certificate tests, issues a PDF certificate. */
  async submitTest(userId: string, testId: string, answers: { exerciseId: string; answer: unknown }[]) {
    const [t] = await this.db.select().from(sanskritTests).where(and(eq(sanskritTests.id, testId), eq(sanskritTests.status, 'published')));
    if (!t) throw new NotFoundException('Test not found');
    const exercises = await this.db.select().from(sanskritExercises).where(eq(sanskritExercises.testId, testId));
    if (!exercises.length) throw new BadRequestException('This test has no questions');
    const given = new Map(answers.map((a) => [a.exerciseId, a.answer]));
    const results = exercises.map((e) => ({ exerciseId: e.id, ...checkAnswer(e.type, e.data, given.get(e.id)), explanation: e.explanation }));
    const score = Math.round(results.reduce((n, r) => n + r.score, 0) / results.length);
    const passed = score >= t.passingScore;
    await this.db.insert(sanskritTestAttempts).values({ userId, testId, score, passed, answers });
    let reward: { xp: number; newBadges: unknown[] } = { xp: 0, newBadges: [] };
    let certificate = null;
    if (passed) {
      reward = await this.gamification.award(userId, { source: 'sanskrit', amount: t.xp, refType: 'sanskrit_test', refId: t.id });
      if (t.certificate) certificate = await this.issueCertificate(userId, t, score);
    }
    return { score, passed, passingScore: t.passingScore, results, certificate, ...reward };
  }

  // ---------- certificates ----------

  private async issueCertificate(userId: string, t: typeof sanskritTests.$inferSelect, score: number) {
    const [existing] = await this.db.select().from(sanskritCertificates).where(and(eq(sanskritCertificates.userId, userId), eq(sanskritCertificates.testId, t.id)));
    if (existing) return this.certificateView(existing);
    const { name } = await this.userToday(userId);
    const code = randomBytes(5).toString('hex').toUpperCase();
    const title = pickText(t.title, 'en');
    const issuedAt = new Date();
    const verifyUrl = `${this.config.get('PUBLIC_WEB_URL').replace(/\/$/, '')}/certificates/${code}`;
    const { app } = currentBrand(this.config);
    const recipientName = name || `${app} learner`;
    const pdf = await certificatePdf({ app, name: recipientName, title, score, code, issuedAt, verifyUrl });
    const pdfKey = this.media.ownKey(`users/${userId}/certificates/${code}.pdf`);
    await this.media.putBuffer(pdfKey, pdf, 'application/pdf');
    const [row] = await this.db
      .insert(sanskritCertificates)
      .values({ userId, testId: t.id, code, recipientName, title, score, pdfKey, issuedAt })
      .returning();
    return this.certificateView(row);
  }

  private async certificateView(c: typeof sanskritCertificates.$inferSelect) {
    return {
      id: c.id,
      code: c.code,
      title: c.title,
      recipientName: c.recipientName,
      score: c.score,
      issuedAt: c.issuedAt,
      downloadUrl: await this.media.url(c.pdfKey, { download: `${currentBrand(this.config).slug}-certificate-${c.code}.pdf` }),
    };
  }

  async certificates(userId: string) {
    const rows = await this.db.select().from(sanskritCertificates).where(eq(sanskritCertificates.userId, userId)).orderBy(desc(sanskritCertificates.issuedAt));
    return Promise.all(rows.map((r) => this.certificateView(r)));
  }

  /** Public verification of a certificate code. */
  async verify(code: string) {
    const [c] = await this.db.select().from(sanskritCertificates).where(eq(sanskritCertificates.code, code.toUpperCase()));
    if (!c) return { valid: false };
    return { valid: true, code: c.code, recipientName: c.recipientName, title: c.title, score: c.score, issuedAt: c.issuedAt };
  }

  // ---------- words & SRS ----------

  async wordOfDay(date: string) {
    return this.cache.wrap(publicCacheKey('sanskrit', 'word', date), 300, async () => {
      const cols = {
        id: sanskritWords.id,
        devanagari: sanskritWords.devanagari,
        transliteration: sanskritWords.transliteration,
        meaning: sanskritWords.meaning,
        partOfSpeech: sanskritWords.partOfSpeech,
        example: sanskritWords.example,
        audioKey: sanskritWords.audioKey,
        license: sanskritWords.license,
        attribution: sanskritWords.attribution,
      };
      const [pinned] = await this.db.select(cols).from(sanskritWords).where(and(eq(sanskritWords.status, 'published'), eq(sanskritWords.scheduledDate, date)));
      let word: typeof pinned | undefined = pinned;
      if (!word) {
        const pool = await this.db.select(cols).from(sanskritWords).where(and(eq(sanskritWords.status, 'published'), isNull(sanskritWords.scheduledDate))).orderBy(asc(sanskritWords.id));
        word = pool.length ? pool[Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000) % pool.length] : undefined;
      }
      return word ? { date, ...(await this.media.withUrls([word]))[0] } : { date, word: null };
    });
  }

  /** Cards due today: reviews first, then up to 10 new cards a day (words + flashcards of done lessons). */
  async dueCards(userId: string, limit = 20) {
    const { today } = await this.userToday(userId);
    const due = await this.db
      .select()
      .from(sanskritSrs)
      .where(and(eq(sanskritSrs.userId, userId), lte(sanskritSrs.dueOn, today)))
      .orderBy(asc(sanskritSrs.dueOn))
      .limit(limit);
    const [{ introduced }] = await this.db
      .select({ introduced: count() })
      .from(sanskritSrs)
      .where(and(eq(sanskritSrs.userId, userId), sql`${sanskritSrs.lastReviewedAt}::date = ${today}::date`, eq(sanskritSrs.reviews, 1)));
    const room = Math.max(0, Math.min(limit - due.length, NEW_CARDS_PER_DAY - introduced));
    const known = this.db.select({ c: sanskritSrs.cardId }).from(sanskritSrs).where(eq(sanskritSrs.userId, userId));
    const newWords = room
      ? await this.db
          .select({ id: sanskritWords.id })
          .from(sanskritWords)
          .where(and(eq(sanskritWords.status, 'published'), sql`'word:' || ${sanskritWords.id}::text not in (${known})`))
          .orderBy(asc(sanskritWords.createdAt))
          .limit(room)
      : [];
    const newFlash =
      room - newWords.length > 0
        ? await this.db
            .select({ id: sanskritExercises.id })
            .from(sanskritExercises)
            .innerJoin(sanskritLessonProgress, and(eq(sanskritLessonProgress.lessonId, sanskritExercises.lessonId), eq(sanskritLessonProgress.userId, userId)))
            .where(and(eq(sanskritExercises.type, 'flashcard'), sql`'ex:' || ${sanskritExercises.id}::text not in (${known})`))
            .limit(room - newWords.length)
        : [];
    const cardIds = [...due.map((d) => d.cardId), ...newWords.map((w) => `word:${w.id}`), ...newFlash.map((f) => `ex:${f.id}`)];
    return { today, cards: await this.cardContent(cardIds, new Map(due.map((d) => [d.cardId, d]))) };
  }

  private async cardContent(cardIds: string[], state: Map<string, typeof sanskritSrs.$inferSelect>) {
    const wordIds = cardIds.filter((c) => c.startsWith('word:')).map((c) => c.slice(5));
    const exIds = cardIds.filter((c) => c.startsWith('ex:')).map((c) => c.slice(3));
    const [words, exercises] = await Promise.all([
      wordIds.length ? this.db.select().from(sanskritWords).where(inArray(sanskritWords.id, wordIds)) : [],
      exIds.length ? this.db.select().from(sanskritExercises).where(inArray(sanskritExercises.id, exIds)) : [],
    ]);
    return Promise.all(
      cardIds.map(async (cardId) => {
        const s = state.get(cardId);
        const meta = { cardId, isNew: !s, intervalDays: s?.intervalDays ?? 0, reps: s?.reps ?? 0 };
        if (cardId.startsWith('word:')) {
          const w = words.find((x) => `word:${x.id}` === cardId);
          return w ? { ...meta, front: w.devanagari, transliteration: w.transliteration, back: w.meaning, audioUrl: await this.media.url(w.audioKey) } : null;
        }
        const e = exercises.find((x) => `ex:${x.id}` === cardId);
        const d = e?.data as { front: string; back: unknown; audioKey?: string } | undefined;
        return d ? { ...meta, front: d.front, back: d.back, audioUrl: await this.media.url(d.audioKey) } : null;
      }),
    ).then((cards) => cards.filter(Boolean));
  }

  /** Record a review (grade 0–5) with SM-2. One XP per card per day. */
  async review(userId: string, cardId: string, grade: number, clientUpdatedAt = new Date()) {
    const { today } = await this.userToday(userId);
    const [cur] = await this.db.select().from(sanskritSrs).where(and(eq(sanskritSrs.userId, userId), eq(sanskritSrs.cardId, cardId)));
    if (cur && cur.clientUpdatedAt > clientUpdatedAt) return { card: cur, applied: false, xp: 0 };
    const next = sm2(cur ?? { ease: 2.5, intervalDays: 0, reps: 0 }, grade, today);
    const values = { userId, cardId, ...next, reviews: (cur?.reviews ?? 0) + 1, lastReviewedAt: new Date(), clientUpdatedAt };
    const [row] = await this.db
      .insert(sanskritSrs)
      .values(values)
      .onConflictDoUpdate({
        target: [sanskritSrs.userId, sanskritSrs.cardId],
        set: { ease: next.ease, intervalDays: next.intervalDays, reps: next.reps, dueOn: next.dueOn, reviews: sql`${sanskritSrs.reviews} + 1`, lastReviewedAt: new Date(), clientUpdatedAt },
        where: newerThanStored(sanskritSrs.clientUpdatedAt),
      })
      .returning();
    const reward = await this.gamification.award(userId, { source: 'sanskrit', amount: 1, refType: 'sanskrit_srs', refId: `${cardId}:${today}` });
    return { card: row, applied: !!row, xp: reward.xp };
  }

  srsSummary(userId: string) {
    return this.db
      .select({
        total: count(),
        due: sql<number>`count(*) filter (where ${sanskritSrs.dueOn} <= current_date)`.mapWith(Number),
        mature: sql<number>`count(*) filter (where ${sanskritSrs.intervalDays} >= 21)`.mapWith(Number),
      })
      .from(sanskritSrs)
      .where(eq(sanskritSrs.userId, userId))
      .then((r) => r[0]);
  }

  /** Signed upload for a pronunciation recording, in the user's own folder. */
  async recordingUpload(userId: string, contentType: string, size: number) {
    const ext = contentType.split('/')[1].replace('mpeg', 'mp3');
    const key = this.media.ownKey(`users/${userId}/recordings/${randomUUID()}.${ext}`);
    return { key, upload: await this.media.signedUploadFor(key, contentType, size) };
  }

  // ---------- admin course builder ----------

  /** The full tree with drafts and answers, for the builder. */
  async adminTree(courseId: string) {
    const [course] = await this.db.select().from(sanskritCourses).where(eq(sanskritCourses.id, courseId));
    if (!course) throw new NotFoundException();
    const [units, lessons, tests] = await Promise.all([
      this.db.select().from(sanskritUnits).where(eq(sanskritUnits.courseId, courseId)).orderBy(asc(sanskritUnits.position)),
      this.db.select().from(sanskritLessons).where(eq(sanskritLessons.courseId, courseId)).orderBy(asc(sanskritLessons.position)),
      this.db.select().from(sanskritTests).where(eq(sanskritTests.courseId, courseId)),
    ]);
    const lessonIds = lessons.map((l) => l.id);
    const testIds = tests.map((t) => t.id);
    const owners = [lessonIds.length ? inArray(sanskritExercises.lessonId, lessonIds) : undefined, testIds.length ? inArray(sanskritExercises.testId, testIds) : undefined].filter(Boolean);
    const exercises = owners.length
      ? await this.db
          .select()
          .from(sanskritExercises)
          .where(or(...owners))
          .orderBy(asc(sanskritExercises.position))
      : [];
    return {
      course,
      units: units.map((u) => ({
        ...u,
        lessons: lessons.filter((l) => l.unitId === u.id).map((l) => ({ ...l, exercises: exercises.filter((e) => e.lessonId === l.id) })),
      })),
      tests: tests.map((t) => ({ ...t, exercises: exercises.filter((e) => e.testId === t.id) })),
    };
  }

  /** Apply a drag-and-drop reorder: unit order, lesson order, lessons moved between units. */
  async reorder(courseId: string, structure: { units: { id: string; lessons: string[] }[] }) {
    const units = await this.db.select({ id: sanskritUnits.id }).from(sanskritUnits).where(eq(sanskritUnits.courseId, courseId));
    const lessons = await this.db.select({ id: sanskritLessons.id }).from(sanskritLessons).where(eq(sanskritLessons.courseId, courseId));
    const unitIds = new Set(units.map((u) => u.id));
    const lessonIds = new Set(lessons.map((l) => l.id));
    const seen = new Set<string>();
    for (const u of structure.units) {
      if (!unitIds.has(u.id)) throw new BadRequestException(`Unit ${u.id} is not in this course`);
      for (const l of u.lessons) {
        if (!lessonIds.has(l) || seen.has(l)) throw new BadRequestException(`Lesson ${l} is unknown or listed twice`);
        seen.add(l);
      }
    }
    await this.db.transaction(async (tx) => {
      for (const [ui, u] of structure.units.entries()) {
        await tx.update(sanskritUnits).set({ position: ui }).where(eq(sanskritUnits.id, u.id));
        for (const [li, l] of u.lessons.entries()) await tx.update(sanskritLessons).set({ unitId: u.id, position: li }).where(eq(sanskritLessons.id, l));
      }
    });
    await this.cache.delPrefix('pub:sanskrit:');
    return this.adminTree(courseId);
  }

  /** Save the whole course tree as a numbered version (restorable reference for editors). */
  async snapshot(courseId: string, actorId: string, note?: string) {
    const tree = await this.adminTree(courseId);
    const [{ last }] = await this.db
      .select({ last: sql<number>`coalesce(max(${contentVersions.version}), 0)`.mapWith(Number) })
      .from(contentVersions)
      .where(and(eq(contentVersions.entityType, 'sanskrit_course_tree'), eq(contentVersions.entityId, courseId)));
    const [row] = await this.db
      .insert(contentVersions)
      .values({ entityType: 'sanskrit_course_tree', entityId: courseId, version: last + 1, status: tree.course.status, snapshot: tree as unknown as Record<string, unknown>, note: note ?? null, createdBy: actorId })
      .returning({ id: contentVersions.id, version: contentVersions.version, createdAt: contentVersions.createdAt });
    return row;
  }

  snapshots(courseId: string) {
    return this.db
      .select({ id: contentVersions.id, version: contentVersions.version, status: contentVersions.status, note: contentVersions.note, createdAt: contentVersions.createdAt })
      .from(contentVersions)
      .where(and(eq(contentVersions.entityType, 'sanskrit_course_tree'), eq(contentVersions.entityId, courseId)))
      .orderBy(desc(contentVersions.version));
  }

  // ---------- sync & privacy ----------

  pullSrs(userId: string, since: Date | null) {
    return this.db
      .select()
      .from(sanskritSrs)
      .where(and(eq(sanskritSrs.userId, userId), since ? gt(sanskritSrs.updatedAt, since) : undefined))
      .then((rows) => rows.map((r) => ({ id: r.cardId, ...r })));
  }

  async storageKeys(userId: string) {
    const [recs, certs] = await Promise.all([
      this.db.select({ k: sanskritAttempts.recordingKey }).from(sanskritAttempts).where(and(eq(sanskritAttempts.userId, userId), isNotNull(sanskritAttempts.recordingKey))),
      this.db.select({ k: sanskritCertificates.pdfKey }).from(sanskritCertificates).where(eq(sanskritCertificates.userId, userId)),
    ]);
    return [...recs, ...certs].map((r) => r.k!).filter(Boolean);
  }

  async exportData(userId: string) {
    const [progress, attempts, tests, certificates, srs] = await Promise.all([
      this.db.select().from(sanskritLessonProgress).where(eq(sanskritLessonProgress.userId, userId)),
      this.db.select().from(sanskritAttempts).where(eq(sanskritAttempts.userId, userId)),
      this.db.select().from(sanskritTestAttempts).where(eq(sanskritTestAttempts.userId, userId)),
      this.db.select().from(sanskritCertificates).where(eq(sanskritCertificates.userId, userId)),
      this.db.select().from(sanskritSrs).where(eq(sanskritSrs.userId, userId)),
    ]);
    return { progress, attempts, tests, certificates, srs };
  }
}
