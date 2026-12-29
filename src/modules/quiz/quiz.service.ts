import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, count, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { ConfigService } from '@nestjs/config';
import { currentBrand } from '../../common/brand.js';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { regions, sources } from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import { publicCacheKey } from '../../common/content/content.registry.js';
import { SchedulerService } from '../../common/queue/scheduler.service.js';
import { addDays, dateRange, localDate } from '../../common/time/dates.js';
import { GamificationService } from '../gamification/gamification.service.js';
import { quizAttempts, quizCategories, quizQuestions, quizzes } from './quiz.schema.js';

type Quiz = typeof quizzes.$inferSelect;

@Injectable()
export class QuizService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
    private readonly gamification: GamificationService,
    private readonly scheduler: SchedulerService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.gamification.registerMetric('quizzes_completed', async (userId) => {
      const [r] = await this.db
        .select({ n: sql<number>`count(distinct ${quizAttempts.quizId})`.mapWith(Number) })
        .from(quizAttempts)
        .where(and(eq(quizAttempts.userId, userId), isNotNull(quizAttempts.completedAt)));
      return r.n;
    });
    this.gamification.registerMetric('perfect_quizzes', async (userId) => {
      const [r] = await this.db
        .select({ n: sql<number>`count(distinct ${quizAttempts.quizId})`.mapWith(Number) })
        .from(quizAttempts)
        .where(and(eq(quizAttempts.userId, userId), sql`${quizAttempts.correct} = ${quizAttempts.total}`, isNotNull(quizAttempts.completedAt)));
      return r.n;
    });
    this.scheduler.register({ name: 'quiz.generate-daily', pattern: '25 0 * * *', handler: async () => this.ensureDaily(await this.defaultToday(), 7) });
  }

  async defaultToday() {
    const [r] = await this.db.select({ timezone: regions.timezone }).from(regions).where(eq(regions.active, true)).orderBy(desc(regions.isDefault)).limit(1);
    return localDate(r?.timezone ?? 'Asia/Dhaka');
  }

  categories() {
    return this.cache.wrap(publicCacheKey('quiz', 'categories'), 300, () =>
      this.db.select({ id: quizCategories.id, slug: quizCategories.slug, name: quizCategories.name, description: quizCategories.description }).from(quizCategories).orderBy(asc(quizCategories.sortOrder)),
    );
  }

  topicQuizzes(categoryId?: string) {
    return this.db
      .select({
        id: quizzes.id,
        slug: quizzes.slug,
        title: quizzes.title,
        description: quizzes.description,
        categoryId: quizzes.categoryId,
        difficulty: quizzes.difficulty,
        questionCount: quizzes.questionCount,
        timeLimitSeconds: quizzes.timeLimitSeconds,
      })
      .from(quizzes)
      .where(and(eq(quizzes.kind, 'topic'), eq(quizzes.status, 'published'), categoryId ? eq(quizzes.categoryId, categoryId) : undefined))
      .orderBy(asc(quizzes.slug));
  }

  /** A random spread of published questions across difficulties. */
  private async sample(n: number, categoryId?: string | null, difficulty?: string | null) {
    const rows = await this.db
      .select({ id: quizQuestions.id })
      .from(quizQuestions)
      .where(
        and(
          eq(quizQuestions.status, 'published'),
          categoryId ? eq(quizQuestions.categoryId, categoryId) : undefined,
          difficulty ? eq(quizQuestions.difficulty, difficulty as 'easy') : undefined,
        ),
      )
      .orderBy(sql`random()`)
      .limit(n);
    return rows.map((r) => r.id);
  }

  /** Make sure a published daily quiz exists for each date in the range (auto-filled from the bank). */
  async ensureDaily(from: string, days: number) {
    let created = 0;
    for (const date of dateRange(from, addDays(from, days - 1))) {
      const [has] = await this.db.select({ id: quizzes.id }).from(quizzes).where(eq(quizzes.scheduledDate, date));
      if (has) continue;
      const ids = await this.sample(10);
      if (!ids.length) break;
      const rows = await this.db
        .insert(quizzes)
        .values({
          slug: `daily-${date}`,
          kind: 'daily',
          title: { bn: `আজকের কুইজ · ${date}`, en: `Daily quiz · ${date}`, hi: `आज की क्विज़ · ${date}` },
          questionIds: ids,
          questionCount: ids.length,
          scheduledDate: date,
          status: 'published',
          publishedAt: new Date(),
          license: `${currentBrand(this.config).app} original`,
        })
        .onConflictDoNothing()
        .returning({ id: quizzes.id });
      created += rows.length;
    }
    return { created };
  }

  async daily(date?: string) {
    const d = date ?? (await this.defaultToday());
    let [q] = await this.db.select().from(quizzes).where(and(eq(quizzes.scheduledDate, d), eq(quizzes.status, 'published')));
    if (!q) {
      await this.ensureDaily(d, 1);
      [q] = await this.db.select().from(quizzes).where(and(eq(quizzes.scheduledDate, d), eq(quizzes.status, 'published')));
    }
    if (!q) throw new NotFoundException('No quiz today yet');
    return { id: q.id, slug: q.slug, title: q.title, date: d, questionCount: q.questionCount, timeLimitSeconds: q.timeLimitSeconds };
  }

  private async questions(ids: string[], withAnswers: boolean) {
    if (!ids.length) return [];
    const rows = await this.db
      .select({
        id: quizQuestions.id,
        type: quizQuestions.type,
        difficulty: quizQuestions.difficulty,
        question: quizQuestions.question,
        options: quizQuestions.options,
        correctIndex: quizQuestions.correctIndex,
        explanation: quizQuestions.explanation,
        license: quizQuestions.license,
        attribution: quizQuestions.attribution,
        sourceName: sources.name,
      })
      .from(quizQuestions)
      .leftJoin(sources, eq(sources.id, quizQuestions.sourceId))
      .where(inArray(quizQuestions.id, ids));
    const order = new Map(ids.map((id, i) => [id, i]));
    return rows
      .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
      .map(({ correctIndex, explanation, ...q }) => (withAnswers ? { ...q, correctIndex, explanation } : q));
  }

  /** Start an attempt: fixes its questions and returns them without answers. A daily quiz is taken once. */
  async start(userId: string, quizId: string) {
    const [q] = await this.db.select().from(quizzes).where(and(eq(quizzes.id, quizId), eq(quizzes.status, 'published')));
    if (!q) throw new NotFoundException('Quiz not found');
    if (q.kind === 'daily') {
      const [done] = await this.db
        .select({ id: quizAttempts.id })
        .from(quizAttempts)
        .where(and(eq(quizAttempts.userId, userId), eq(quizAttempts.quizId, quizId), isNotNull(quizAttempts.completedAt)));
      if (done) throw new ConflictException("You've already taken today's quiz");
    }
    const ids = q.questionIds.length ? q.questionIds : await this.sample(q.questionCount, q.categoryId, q.difficulty);
    if (!ids.length) throw new BadRequestException('This quiz has no questions yet');
    const [attempt] = await this.db.insert(quizAttempts).values({ userId, quizId, questionIds: ids, total: ids.length }).returning();
    return { attemptId: attempt.id, quiz: this.quizView(q), questions: await this.questions(ids, false) };
  }

  private quizView(q: Quiz) {
    return { id: q.id, slug: q.slug, kind: q.kind, title: q.title, timeLimitSeconds: q.timeLimitSeconds, xpPerCorrect: q.xpPerCorrect };
  }

  /** Grade an attempt. XP (correct × xpPerCorrect) is granted once per quiz, on the first attempt. */
  async submit(userId: string, attemptId: string, answers: { questionId: string; choice: number | null }[]) {
    const [a] = await this.db.select().from(quizAttempts).where(and(eq(quizAttempts.id, attemptId), eq(quizAttempts.userId, userId)));
    if (!a) throw new NotFoundException('Attempt not found');
    if (a.completedAt) throw new ConflictException('This attempt was already submitted');
    const [q] = await this.db.select().from(quizzes).where(eq(quizzes.id, a.quizId));
    // Answers after the time limit (plus 30 s grace) are still graded but earn no XP.
    const late = !!(q?.timeLimitSeconds && Date.now() - a.startedAt.getTime() > (q.timeLimitSeconds + 30) * 1000);
    const given = new Map(answers.map((x) => [x.questionId, x.choice]));
    const qs = await this.questions(a.questionIds, true);
    const results = qs.map((x) => {
      const choice = given.get(x.id) ?? null;
      return { questionId: x.id, choice, correctIndex: (x as { correctIndex: number }).correctIndex, correct: choice === (x as { correctIndex: number }).correctIndex, explanation: (x as { explanation: unknown }).explanation };
    });
    const correct = results.filter((r) => r.correct).length;
    // Mark complete first so badge rules (quizzes completed, perfect quizzes) count this attempt.
    await this.db
      .update(quizAttempts)
      .set({ answers: results.map((r) => ({ questionId: r.questionId, choice: r.choice })), correct, completedAt: new Date() })
      .where(eq(quizAttempts.id, a.id));
    const reward = late
      ? { xp: 0, newBadges: await this.gamification.evaluateBadges(userId) }
      : await this.gamification.award(userId, { source: 'quiz', amount: correct * (q?.xpPerCorrect ?? 2), refType: 'quiz', refId: a.quizId });
    if (reward.xp) await this.db.update(quizAttempts).set({ xp: reward.xp }).where(eq(quizAttempts.id, a.id));
    return { attemptId: a.id, correct, total: a.total, late, results, ...reward, streak: await this.gamification.streak(userId, 'quiz') };
  }

  history(userId: string) {
    return this.db
      .select({ id: quizAttempts.id, quizId: quizAttempts.quizId, title: quizzes.title, kind: quizzes.kind, correct: quizAttempts.correct, total: quizAttempts.total, xp: quizAttempts.xp, completedAt: quizAttempts.completedAt })
      .from(quizAttempts)
      .innerJoin(quizzes, eq(quizzes.id, quizAttempts.quizId))
      .where(and(eq(quizAttempts.userId, userId), isNotNull(quizAttempts.completedAt)))
      .orderBy(desc(quizAttempts.completedAt))
      .limit(50);
  }

  // ---------- admin ----------

  /** Daily quiz calendar: which dates have a quiz and which are gaps. */
  async schedule(from: string, days: number) {
    const to = addDays(from, days - 1);
    const rows = await this.db
      .select({ id: quizzes.id, date: quizzes.scheduledDate, title: quizzes.title, status: quizzes.status, questionCount: quizzes.questionCount })
      .from(quizzes)
      .where(and(isNotNull(quizzes.scheduledDate), sql`${quizzes.scheduledDate} between ${from} and ${to}`));
    const [{ bank }] = await this.db.select({ bank: count() }).from(quizQuestions).where(eq(quizQuestions.status, 'published'));
    return { from, to, bankSize: bank, days: dateRange(from, to).map((date) => ({ date, quiz: rows.find((r) => r.date === date) ?? null })) };
  }

  async stats(from: string, to: string) {
    const rows = await this.db
      .select({
        quizId: quizAttempts.quizId,
        title: quizzes.title,
        attempts: count(),
        avgScore: sql<number>`avg(${quizAttempts.correct}::float / nullif(${quizAttempts.total}, 0))`.mapWith(Number),
      })
      .from(quizAttempts)
      .innerJoin(quizzes, eq(quizzes.id, quizAttempts.quizId))
      .where(and(isNotNull(quizAttempts.completedAt), sql`${quizAttempts.completedAt}::date between ${from} and ${to}`))
      .groupBy(quizAttempts.quizId, quizzes.title)
      .orderBy(desc(count()))
      .limit(50);
    return { from, to, quizzes: rows };
  }

  async exportData(userId: string) {
    return { attempts: await this.db.select().from(quizAttempts).where(eq(quizAttempts.userId, userId)) };
  }
}
