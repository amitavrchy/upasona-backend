import { Body, Controller, Get, Headers, HttpCode, Module, Param, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { SyncRegistry, type SyncPushResult } from '../sync/sync.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { kidsStories } from './kids.schema.js';
import { KidsService } from './kids.service.js';

const question = z
  .object({ prompt: localizedText, options: z.array(localizedText).min(2).max(6), correctIndex: z.number().int().min(0) })
  .refine((q) => q.correctIndex < q.options.length, { message: 'correctIndex is outside the options', path: ['correctIndex'] });
const storyBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  title: localizedText,
  summary: optionalLocalizedText.nullable().optional(),
  pages: z.array(z.object({ text: localizedText, imageKey: z.string().max(300).nullable().optional() })).min(1).max(60),
  coverKey: z.string().max(300).nullable().optional(),
  audio: z.partialRecord(z.enum(['bn', 'en', 'hi', 'sa']), z.string().max(300)).default({}),
  moral: localizedText,
  quiz: z.array(question).max(10).default([]),
  ageMin: z.number().int().min(2).max(16).default(3),
  ageMax: z.number().int().min(2).max(16).default(12),
  readingMinutes: z.number().int().min(1).max(120).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  sortOrder: z.number().int().default(0),
  ...contentMeta,
});
const guard = rejectOutOfScope(['title', 'slug', 'summary', 'moral']);
const ages = (s: { ageMin?: number; ageMax?: number }, ctx: z.RefinementCtx) => {
  if (s.ageMin !== undefined && s.ageMax !== undefined && s.ageMax < s.ageMin) ctx.addIssue({ code: 'custom', message: 'ageMax is below ageMin', path: ['ageMax'] });
};

const StoriesAdmin = createAdminCrudController({
  path: 'kids/stories',
  module: 'kids',
  entityType: 'kids_story',
  table: kidsStories,
  create: storyBase.superRefine(guard).superRefine(ages),
  update: storyBase.partial().superRefine(guard).superRefine(ages),
  workflow: true,
  localizedFields: ['title', 'summary', 'moral'],
  labelField: 'title',
  searchColumns: () => [kidsStories.slug, kidsStories.title],
  orderColumn: () => kidsStories.sortOrder,
});

const idOrSlug = z.string().min(1).max(80);
const GATE_HEADER = 'x-parental-gate';

@ApiTags('kids')
@Public()
@Controller('kids')
export class KidsPublicController {
  constructor(private readonly kids: KidsService) {}

  @Get('stories')
  stories(@Query({ schema: z.object({ age: z.coerce.number().int().min(2).max(16).optional(), tag: z.string().max(40).optional() }) }) q: { age?: number; tag?: string }) {
    return this.kids.stories(q);
  }

  @Get('stories/:id')
  story(@Param('id', { schema: idOrSlug }) id: string) {
    return this.kids.story(id);
  }

  /** Parental gate step 1: an adult-level question (shown before settings, links out, or leaving kids mode). */
  @Get('gate/challenge')
  challenge() {
    return this.kids.challenge();
  }
}

@ApiTags('kids')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('kids')
export class KidsOptionalController {
  constructor(private readonly kids: KidsService) {}

  /** Score a story quiz; a signed-in child's progress is saved. */
  @Post('stories/:id/quiz')
  @HttpCode(200)
  quiz(@Param('id', { schema: idOrSlug }) id: string, @Body({ schema: z.object({ answers: z.array(z.number().int().min(0).max(10)).max(10) }) }) b: { answers: number[] }, @CurrentUser() user: AuthUser | null) {
    return this.kids.submitQuiz(id, b.answers, user?.id ?? null);
  }

  /** Parental gate step 2: answer the challenge → a gate token valid for 10 minutes. */
  @Post('gate/challenge/verify')
  @HttpCode(200)
  verify(@Body({ schema: z.object({ challengeId: z.uuid(), answer: z.number().int() }) }) b: { challengeId: string; answer: number }, @CurrentUser() user: AuthUser | null) {
    return this.kids.answerChallenge(b.challengeId, b.answer, user?.id ?? null);
  }
}

const pin = z.string().regex(/^\d{4,6}$/, 'PIN must be 4–6 digits');
const settingsSchema = z.object({
  pin: pin.nullable().optional(),
  childAge: z.number().int().min(2).max(16).nullable().optional(),
  dailyLimitMinutes: z.number().int().min(5).max(600).nullable().optional(),
});

@ApiTags('kids')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/kids')
export class KidsUserController {
  constructor(private readonly kids: KidsService) {}

  @Get('progress')
  progress(@CurrentUser() user: AuthUser) {
    return this.kids.progress(user.id);
  }

  @Put('progress/:storyId')
  async saveProgress(
    @CurrentUser() user: AuthUser,
    @Param('storyId', { schema: uuidParam }) storyId: string,
    @Body({ schema: z.object({ lastPage: z.number().int().min(0).max(100), completed: z.boolean().optional() }) }) b: { lastPage: number; completed?: boolean },
  ) {
    return (await this.kids.saveProgress(user.id, storyId, b)).row;
  }

  /** Parental gate with the family PIN (locks for 15 minutes after 5 wrong tries). */
  @Post('gate/pin')
  @HttpCode(200)
  verifyPin(@CurrentUser() user: AuthUser, @Body({ schema: z.object({ pin }) }) b: { pin: string }) {
    return this.kids.answerPin(user.id, b.pin);
  }

  @Get('settings')
  settings(@CurrentUser() user: AuthUser) {
    return this.kids.settings(user.id);
  }

  /** Set/remove the PIN, child age and daily limit. Requires a gate token (challenge or PIN). */
  @Put('settings')
  @ApiHeader({ name: GATE_HEADER, required: true })
  async saveSettings(@CurrentUser() user: AuthUser, @Headers(GATE_HEADER) gate: string | undefined, @Body({ schema: settingsSchema }) b: z.infer<typeof settingsSchema>) {
    await this.kids.requireGate(user.id, gate);
    return this.kids.saveSettings(user.id, b);
  }
}

const syncProgress = z.object({ id: z.uuid(), lastPage: z.number().int().min(0).max(100), completed: z.boolean().optional(), clientUpdatedAt: z.coerce.date() });

@Module({ controllers: [KidsPublicController, KidsOptionalController, KidsUserController, StoriesAdmin], providers: [KidsService] })
export class KidsModule implements OnModuleInit {
  constructor(
    private readonly kids: KidsService,
    private readonly sync: SyncRegistry,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    // Progress is keyed by story id.
    this.sync.register({
      name: 'kids_progress',
      pull: (u, s) => this.kids.pullProgress(u, s),
      push: async (u, records) => {
        const result: SyncPushResult = { applied: 0, stale: [], rejected: [] };
        for (const record of records) {
          const parsed = syncProgress.safeParse(record);
          if (!parsed.success) {
            result.rejected.push({ id: typeof record.id === 'string' ? record.id : undefined, reason: parsed.error.issues[0]?.message ?? 'invalid' });
            continue;
          }
          try {
            if ((await this.kids.saveProgress(u, parsed.data.id, parsed.data)).applied) result.applied++;
            else result.stale.push(parsed.data.id);
          } catch (error) {
            result.rejected.push({ id: parsed.data.id, reason: (error as Error).message });
          }
        }
        return result;
      },
    });
    this.privacy.register({ name: 'kids', export: (userId) => this.kids.exportData(userId) });
  }
}
