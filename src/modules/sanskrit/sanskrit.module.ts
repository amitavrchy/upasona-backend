import { Body, Controller, Get, HttpCode, Module, Param, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Authenticate } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { isoDate, localDate } from '../../common/time/dates.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { COURSE_SUBJECTS, type CourseSubject, sanskritCourses, sanskritExercises, sanskritLessons, sanskritTests, sanskritUnits, sanskritWords } from './sanskrit.schema.js';
import {
  answerSchema,
  courseSchema,
  exerciseSchema,
  exerciseUpdate,
  lessonSchema,
  reviewSchema,
  structureSchema,
  testSchema,
  testSubmitSchema,
  unitSchema,
  uploadSchema,
  wordSchema,
} from './sanskrit.schemas.js';
import { SanskritService } from './sanskrit.service.js';
import { PremiumFeature, PremiumOpen } from '../premium/premium.decorator.js';

const CoursesAdmin = createAdminCrudController({
  path: 'sanskrit/courses',
  module: 'sanskrit',
  entityType: 'sanskrit_course',
  table: sanskritCourses,
  create: courseSchema,
  update: courseSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'description'],
  labelField: 'title',
  searchColumns: () => [sanskritCourses.slug, sanskritCourses.title],
  orderColumn: () => sanskritCourses.sortOrder,
});
const UnitsAdmin = createAdminCrudController({
  path: 'sanskrit/units',
  module: 'sanskrit',
  entityType: 'sanskrit_unit',
  table: sanskritUnits,
  create: unitSchema,
  update: unitSchema.partial(),
  localizedFields: ['title'],
  labelField: 'title',
  filters: z.object({ courseId: z.uuid().optional() }),
  where: (f) => (f.courseId ? eq(sanskritUnits.courseId, f.courseId) : undefined),
  orderColumn: () => sanskritUnits.position,
});
const LessonsAdmin = createAdminCrudController({
  path: 'sanskrit/lessons',
  module: 'sanskrit',
  entityType: 'sanskrit_lesson',
  table: sanskritLessons,
  create: lessonSchema,
  update: lessonSchema.partial(),
  workflow: true,
  localizedFields: ['title'],
  labelField: 'title',
  filters: z.object({ courseId: z.uuid().optional(), unitId: z.uuid().optional() }),
  where: (f) => and(f.courseId ? eq(sanskritLessons.courseId, f.courseId) : undefined, f.unitId ? eq(sanskritLessons.unitId, f.unitId) : undefined),
  orderColumn: () => sanskritLessons.position,
});
const ExercisesAdmin = createAdminCrudController({
  path: 'sanskrit/exercises',
  module: 'sanskrit',
  entityType: 'sanskrit_exercise',
  table: sanskritExercises,
  create: exerciseSchema,
  update: exerciseUpdate,
  localizedFields: ['prompt', 'explanation'],
  labelField: 'prompt',
  filters: z.object({ lessonId: z.uuid().optional(), testId: z.uuid().optional() }),
  where: (f) => and(f.lessonId ? eq(sanskritExercises.lessonId, f.lessonId) : undefined, f.testId ? eq(sanskritExercises.testId, f.testId) : undefined),
  orderColumn: () => sanskritExercises.position,
});
const TestsAdmin = createAdminCrudController({
  path: 'sanskrit/tests',
  module: 'sanskrit',
  entityType: 'sanskrit_test',
  table: sanskritTests,
  create: testSchema,
  update: testSchema.partial(),
  workflow: true,
  localizedFields: ['title'],
  labelField: 'title',
  filters: z.object({ courseId: z.uuid().optional() }),
  where: (f) => (f.courseId ? eq(sanskritTests.courseId, f.courseId) : undefined),
});
const WordsAdmin = createAdminCrudController({
  path: 'sanskrit/words',
  module: 'sanskrit',
  entityType: 'sanskrit_word',
  table: sanskritWords,
  create: wordSchema,
  update: wordSchema.partial(),
  workflow: true,
  localizedFields: ['meaning'],
  labelField: 'devanagari',
  searchColumns: () => [sanskritWords.devanagari, sanskritWords.transliteration, sanskritWords.meaning],
});

@ApiTags('sanskrit')
@Authenticate({ optional: true })
@Can.Anyone()
@PremiumFeature('sanskrit')
@Controller('sanskrit')
export class SanskritPublicController {
  constructor(private readonly sanskrit: SanskritService) {}

  /** Published courses; ?subject=hindi for the Hindi ones. */
  @Get('courses')
  async courses(@Query({ schema: z.object({ subject: z.enum(COURSE_SUBJECTS).optional() }) }) q: { subject?: CourseSubject }) {
    const all = await this.sanskrit.courses();
    return q.subject ? all.filter((c) => c.subject === q.subject) : all;
  }

  @Get('courses/:slug')
  course(@Param('slug', { schema: z.string().min(1).max(80) }) slug: string) {
    return this.sanskrit.course(slug);
  }

  @Get('word-of-the-day')
  word(@Query({ schema: z.object({ date: isoDate.optional() }) }) q: { date?: string }) {
    return this.sanskrit.wordOfDay(q.date ?? localDate('Asia/Dhaka'));
  }

  @PremiumOpen()
  @Get('certificates/:code/verify')
  verify(@Param('code', { schema: z.string().regex(/^[A-Za-z0-9]{6,20}$/) }) code: string) {
    return this.sanskrit.verify(code);
  }
}

@ApiTags('sanskrit')
@ApiBearerAuth()
@Can.Anyone()
@PremiumFeature('sanskrit')
@Controller('sanskrit')
export class SanskritUserController {
  constructor(private readonly sanskrit: SanskritService) {}

  /** Lesson blocks (video/audio/text) and exercises without answers. */
  @Get('lessons/:id')
  lesson(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.sanskrit.lesson(id, user.id);
  }

  /** Check one answer (matching, fill-in, MCQ, pronunciation score, flashcard grade). */
  @Post('exercises/:id/answer')
  @HttpCode(200)
  answer(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: answerSchema }) b: z.infer<typeof answerSchema>) {
    return this.sanskrit.answer(user.id, id, b.answer, b.recordingKey);
  }

  @Post('lessons/:id/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.sanskrit.completeLesson(user.id, id);
  }

  @Get('progress')
  progress(@CurrentUser() user: AuthUser) {
    return this.sanskrit.progress(user.id);
  }

  @Get('tests/:id')
  test(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.sanskrit.test(id, user.id);
  }

  @Post('tests/:id/submit')
  @HttpCode(200)
  submit(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: testSubmitSchema }) b: z.infer<typeof testSubmitSchema>) {
    return this.sanskrit.submitTest(user.id, id, b.answers);
  }

  @Get('certificates')
  certificates(@CurrentUser() user: AuthUser) {
    return this.sanskrit.certificates(user.id);
  }

  /** SRS flashcards due today (reviews, then new cards). */
  @Get('srs/due')
  due(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }) }) q: { limit: number }) {
    return this.sanskrit.dueCards(user.id, q.limit);
  }

  @Get('srs/summary')
  srsSummary(@CurrentUser() user: AuthUser) {
    return this.sanskrit.srsSummary(user.id);
  }

  @Post('srs/review')
  @HttpCode(200)
  review(@CurrentUser() user: AuthUser, @Body({ schema: reviewSchema }) b: z.infer<typeof reviewSchema>) {
    return this.sanskrit.review(user.id, b.cardId, b.grade, b.clientUpdatedAt);
  }

  /** Signed upload for a pronunciation recording (record-and-compare). */
  @Post('recordings/upload-url')
  @HttpCode(200)
  upload(@CurrentUser() user: AuthUser, @Body({ schema: uploadSchema }) b: z.infer<typeof uploadSchema>) {
    return this.sanskrit.recordingUpload(user.id, b.contentType, b.size);
  }
}

@ApiTags('admin:sanskrit')
@ApiBearerAuth()
@Controller('admin/sanskrit')
export class SanskritAdminController {
  constructor(private readonly sanskrit: SanskritService) {}

  /** Full course tree (drafts and answers included) for the course builder. */
  @Get('courses/:id/tree')
  @AdminAccess('sanskrit', 'read')
  tree(@Param('id', { schema: uuidParam }) id: string) {
    return this.sanskrit.adminTree(id);
  }

  /** Save a drag-and-drop reorder of units and lessons. */
  @Put('courses/:id/structure')
  @AdminAccess('sanskrit', 'write')
  reorder(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: structureSchema }) b: z.infer<typeof structureSchema>) {
    return this.sanskrit.reorder(id, b);
  }

  @Post('courses/:id/snapshots')
  @AdminAccess('sanskrit', 'write')
  snapshot(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser, @Body({ schema: z.object({ note: z.string().max(500).optional() }) }) b: { note?: string }) {
    return this.sanskrit.snapshot(id, user.id, b.note);
  }

  @Get('courses/:id/snapshots')
  @AdminAccess('sanskrit', 'read')
  snapshots(@Param('id', { schema: uuidParam }) id: string) {
    return this.sanskrit.snapshots(id);
  }
}

const syncReview = z.object({ cardId: z.string().regex(/^(word|ex):[0-9a-f-]{36}$/), grade: z.number().int().min(0).max(5), clientUpdatedAt: z.coerce.date() });

@Module({
  controllers: [SanskritPublicController, SanskritUserController, SanskritAdminController, CoursesAdmin, UnitsAdmin, LessonsAdmin, ExercisesAdmin, TestsAdmin, WordsAdmin],
  providers: [SanskritService],
})
export class SanskritModule implements OnModuleInit {
  constructor(
    private readonly sanskrit: SanskritService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    // Offline reviews are pushed as events (card + grade); the server re-applies SM-2.
    this.sync.register({
      name: 'sanskrit_srs',
      pull: (u, s) => this.sanskrit.pullSrs(u, s),
      push: async (userId, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        for (const r of records) {
          const parsed = syncReview.safeParse(r);
          if (!parsed.success) {
            result.rejected.push({ id: typeof r.cardId === 'string' ? r.cardId : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          const res = await this.sanskrit.review(userId, parsed.data.cardId, parsed.data.grade, parsed.data.clientUpdatedAt);
          if (res.applied) result.applied++;
          else result.stale.push(parsed.data.cardId);
        }
        return result;
      },
    });
    this.privacy.register({ name: 'sanskrit', export: (u) => this.sanskrit.exportData(u), storageKeys: (u) => this.sanskrit.storageKeys(u) });
  }
}
