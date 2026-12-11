import { Body, Controller, Get, HttpCode, Module, Param, Post, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { addDays, isoDate } from '../../common/time/dates.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { quizCategories, quizDifficulty, quizQuestions, quizzes } from './quiz.schema.js';
import { QuizService } from './quiz.service.js';

const categoryBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,60}$/),
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  sortOrder: z.number().int().default(0),
});
const questionBase = z.object({
  categoryId: z.uuid().nullable().optional(),
  difficulty: z.enum(quizDifficulty.enumValues).default('easy'),
  type: z.enum(['mcq', 'true_false']).default('mcq'),
  question: localizedText,
  options: z.array(localizedText).min(2).max(6),
  correctIndex: z.coerce.number().int().min(0),
  explanation: optionalLocalizedText.nullable().optional(),
  ...contentMeta,
});
const checkQuestion = (q: Partial<z.infer<typeof questionBase>>, ctx: z.RefinementCtx) => {
  if (q.options && q.correctIndex !== undefined && q.correctIndex >= q.options.length) ctx.addIssue({ code: 'custom', message: 'correctIndex must point at an option', path: ['correctIndex'] });
  if (q.type === 'true_false' && q.options && q.options.length !== 2) ctx.addIssue({ code: 'custom', message: 'True/false questions have two options', path: ['options'] });
};
const quizBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  kind: z.enum(['daily', 'topic']).default('topic'),
  title: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  categoryId: z.uuid().nullable().optional(),
  difficulty: z.enum(quizDifficulty.enumValues).nullable().optional(),
  questionIds: z.array(z.uuid()).max(100).default([]),
  questionCount: z.number().int().min(1).max(100).default(10),
  scheduledDate: isoDate.nullable().optional(),
  timeLimitSeconds: z.number().int().min(30).max(7200).nullable().optional(),
  xpPerCorrect: z.number().int().min(0).max(50).default(2),
  ...contentMeta,
});

const CategoriesAdmin = createAdminCrudController({
  path: 'quiz/categories',
  module: 'quiz',
  entityType: 'quiz_category',
  table: quizCategories,
  create: categoryBase.superRefine(rejectOutOfScope(['name', 'slug'])),
  update: categoryBase.partial().superRefine(rejectOutOfScope(['name', 'slug'])),
  localizedFields: ['name', 'description'],
  labelField: 'name',
  orderColumn: () => quizCategories.sortOrder,
});
const QuestionsAdmin = createAdminCrudController({
  path: 'quiz/questions',
  module: 'quiz',
  entityType: 'quiz_question',
  table: quizQuestions,
  create: questionBase.superRefine(checkQuestion),
  update: questionBase.partial().superRefine(checkQuestion),
  workflow: true,
  localizedFields: ['question', 'explanation'],
  labelField: 'question',
  searchColumns: () => [quizQuestions.question],
  filters: z.object({ categoryId: z.uuid().optional(), difficulty: z.enum(quizDifficulty.enumValues).optional() }),
  where: (f) => and(f.categoryId ? eq(quizQuestions.categoryId, f.categoryId) : undefined, f.difficulty ? eq(quizQuestions.difficulty, f.difficulty) : undefined),
});
const QuizzesAdmin = createAdminCrudController({
  path: 'quiz/quizzes',
  module: 'quiz',
  entityType: 'quiz',
  table: quizzes,
  create: quizBase,
  update: quizBase.partial(),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [quizzes.slug, quizzes.title],
  filters: z.object({ kind: z.enum(['daily', 'topic']).optional() }),
  where: (f) => (f.kind ? eq(quizzes.kind, f.kind) : undefined),
});

const submitSchema = z.object({ answers: z.array(z.object({ questionId: z.uuid(), choice: z.number().int().min(0).nullable() })).max(100) });
const rangeQuery = z.object({ from: isoDate.optional(), days: z.coerce.number().int().min(1).max(90).default(30) });

@ApiTags('quiz')
@Controller('quiz')
export class QuizController {
  constructor(private readonly quiz: QuizService) {}

  @Public()
  @Get('categories')
  categories() {
    return this.quiz.categories();
  }

  @Public()
  @Get('topics')
  topics(@Query({ schema: z.object({ categoryId: z.uuid().optional() }) }) q: { categoryId?: string }) {
    return this.quiz.topicQuizzes(q.categoryId);
  }

  @Public()
  @Get('daily')
  daily(@Query({ schema: z.object({ date: isoDate.optional() }) }) q: { date?: string }) {
    return this.quiz.daily(q.date);
  }

  @ApiBearerAuth()
  @Can.Anyone()
  @Post(':id/start')
  start(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.quiz.start(user.id, id);
  }

  /** Grade an attempt: per-question results with explanations, XP, streak and new badges. */
  @ApiBearerAuth()
  @Can.Anyone()
  @Post('attempts/:id/submit')
  @HttpCode(200)
  submit(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: submitSchema }) b: z.infer<typeof submitSchema>) {
    return this.quiz.submit(user.id, id, b.answers);
  }

  @ApiBearerAuth()
  @Can.Anyone()
  @Get('history')
  history(@CurrentUser() user: AuthUser) {
    return this.quiz.history(user.id);
  }
}

@ApiTags('admin:quiz')
@ApiBearerAuth()
@Controller('admin/quiz')
export class QuizAdminController {
  constructor(private readonly quiz: QuizService) {}

  @Get('schedule')
  @AdminAccess('quiz', 'read')
  async schedule(@Query({ schema: rangeQuery }) q: z.infer<typeof rangeQuery>) {
    return this.quiz.schedule(q.from ?? (await this.quiz.defaultToday()), q.days);
  }

  /** Auto-fill daily quizzes from the question bank for dates without one. */
  @Post('schedule/generate')
  @AdminAccess('quiz', 'publish')
  @HttpCode(200)
  async generate(@Body({ schema: z.object({ from: isoDate.optional(), days: z.number().int().min(1).max(90).default(14) }) }) b: { from?: string; days: number }) {
    return this.quiz.ensureDaily(b.from ?? (await this.quiz.defaultToday()), b.days);
  }

  @Get('stats')
  @AdminAccess('quiz', 'read')
  async stats(@Query({ schema: z.object({ from: isoDate.optional(), to: isoDate.optional() }) }) q: { from?: string; to?: string }) {
    const to = q.to ?? (await this.quiz.defaultToday());
    return this.quiz.stats(q.from ?? addDays(to, -29), to);
  }
}

@Module({ controllers: [QuizController, QuizAdminController, CategoriesAdmin, QuestionsAdmin, QuizzesAdmin], providers: [QuizService] })
export class QuizModule implements OnModuleInit {
  constructor(
    private readonly quiz: QuizService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'quiz', export: (u) => this.quiz.exportData(u) });
  }
}
