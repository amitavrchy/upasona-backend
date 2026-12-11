import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createAdminCrudController, uuidParam, withoutDefaults } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { MODERATION_CATEGORIES, moderationTerms } from '../../common/moderation/moderation.schema.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { REPORT_REASONS, forumCategories, type ForumTarget, type ReportReason } from './forum.schema.js';
import { ForumService } from './forum.service.js';

const categoryBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  name: localizedText,
  description: optionalLocalizedText.nullable().optional(),
  sortOrder: z.number().int().default(0),
  locked: z.boolean().default(false),
});
const CategoriesAdmin = createAdminCrudController({
  path: 'forum/categories',
  module: 'forum',
  entityType: 'forum_category',
  table: forumCategories,
  create: categoryBase.superRefine(rejectOutOfScope(['name', 'slug', 'description'])),
  update: categoryBase.partial().superRefine(rejectOutOfScope(['name', 'slug', 'description'])),
  localizedFields: ['name', 'description'],
  labelField: 'name',
  searchColumns: () => [forumCategories.slug, forumCategories.name],
  orderColumn: () => forumCategories.sortOrder,
});

const regexOk = (t: { kind?: string; pattern?: string }, ctx: z.RefinementCtx) => {
  if (t.kind !== 'regex' || !t.pattern) return;
  try {
    new RegExp(t.pattern, 'iu');
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid regular expression', path: ['pattern'] });
  }
};
const termBase = z.object({
  pattern: z.string().trim().min(2).max(300),
  kind: z.enum(['keyword', 'regex']).default('keyword'),
  category: z.enum(MODERATION_CATEGORIES).default('other'),
  action: z.enum(['block', 'review']).default('review'),
  enabled: z.boolean().default(true),
});
// Writes clear `pub:forum:*`, which includes the cached term list.
const TermsAdmin = createAdminCrudController({
  path: 'forum/moderation-terms',
  module: 'forum',
  entityType: 'moderation_term',
  table: moderationTerms,
  create: termBase.superRefine(regexOk),
  update: z
    .object({ pattern: z.string().trim().min(2).max(300).optional(), kind: z.enum(['keyword', 'regex']).optional(), category: z.enum(MODERATION_CATEGORIES).optional(), action: z.enum(['block', 'review']).optional(), enabled: z.boolean().optional() })
    .superRefine(regexOk),
  labelField: 'pattern',
  searchColumns: () => [moderationTerms.pattern],
  orderColumn: () => moderationTerms.pattern,
});

const listQuery = z.object({
  category: z.string().max(80).optional(),
  q: z.string().trim().max(100).optional(),
  tag: z.string().trim().max(40).optional(),
  sort: z.enum(['active', 'new', 'top', 'unanswered']).default('active'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
const target = z.enum(['post', 'answer']);

@ApiTags('forum')
@Authenticate({ optional: true })
@Can.Anyone()
@Controller('forum')
export class ForumPublicController {
  constructor(private readonly forum: ForumService) {}

  @Get('categories')
  categories() {
    return this.forum.categories();
  }

  @Get('posts')
  posts(@Query({ schema: listQuery }) q: z.infer<typeof listQuery>) {
    return this.forum.posts(q);
  }

  @Get('posts/:id')
  post(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser | null) {
    return this.forum.post(id, user);
  }
}

const postSchema = z.object({
  categoryId: z.string().min(1).max(80),
  title: z.string().trim().min(8).max(200),
  body: z.string().trim().min(10).max(10_000),
  tags: z.array(z.string().trim().min(2).max(30)).max(5).default([]),
  locale: z.enum(['bn', 'en', 'hi', 'sa']).default('bn'),
});
const answerSchema = z.object({ body: z.string().trim().min(2).max(10_000) });

@ApiTags('forum')
@ApiBearerAuth()
@Can.Anyone()
@Controller('forum')
export class ForumUserController {
  constructor(private readonly forum: ForumService) {}

  /** New thread; the hate/spam filter publishes it, holds it for a moderator, or refuses it (422). */
  @Post('posts')
  create(@CurrentUser() user: AuthUser, @Body({ schema: postSchema }) b: z.infer<typeof postSchema>) {
    return this.forum.createPost(user, b);
  }

  @Patch('posts/:id')
  edit(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: withoutDefaults(postSchema.pick({ title: true, body: true, tags: true }).partial()) }) b: { title?: string; body?: string; tags?: string[] }) {
    return this.forum.editPost(user, id, b);
  }

  @Delete('posts/:id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.forum.deletePost(user, id);
  }

  @Post('posts/:id/answers')
  answer(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: answerSchema }) b: { body: string }) {
    return this.forum.answer(user, id, b.body);
  }

  @Patch('answers/:id')
  editAnswer(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: answerSchema }) b: { body: string }) {
    return this.forum.editAnswer(user, id, b.body);
  }

  @Delete('answers/:id')
  @HttpCode(204)
  async removeAnswer(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.forum.deleteAnswer(user, id);
  }

  /** The asker marks the helpful answer (null clears it). */
  @Put('posts/:id/accepted')
  accept(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ answerId: z.uuid().nullable() }) }) b: { answerId: string | null }) {
    return this.forum.accept(user, id, b.answerId);
  }

  @Put(':type/:id/vote')
  vote(@CurrentUser() user: AuthUser, @Param('type', { schema: target }) type: ForumTarget, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) }) }) b: { value: -1 | 0 | 1 }) {
    return this.forum.vote(user, type, id, b.value);
  }

  @Post(':type/:id/report')
  @HttpCode(200)
  report(
    @CurrentUser() user: AuthUser,
    @Param('type', { schema: target }) type: ForumTarget,
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ reason: z.enum(REPORT_REASONS), note: z.string().trim().max(500).optional() }) }) b: { reason: ReportReason; note?: string },
  ) {
    return this.forum.report(user, type, id, b.reason, b.note);
  }
}

@ApiTags('admin:forum')
@ApiBearerAuth()
@Controller('admin/forum')
export class ForumAdminController {
  constructor(private readonly forum: ForumService) {}

  /** Moderator queue: items held by the filter or reported by users. */
  @Get('queue')
  @AdminAccess('forum', 'read')
  queue(@Query({ schema: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }) }) q: { limit: number }) {
    return this.forum.queue(q.limit);
  }

  @Get('reports')
  @AdminAccess('forum', 'read')
  reports(@Query({ schema: z.object({ status: z.enum(['open', 'actioned', 'dismissed']).optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }) }) q: { status?: 'open' | 'actioned' | 'dismissed'; limit: number }) {
    return this.forum.reports(q.status, q.limit);
  }

  @Post(':type/:id/moderate')
  @AdminAccess('forum', 'review')
  @HttpCode(200)
  moderate(
    @CurrentUser() user: AuthUser,
    @Param('type', { schema: target }) type: ForumTarget,
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ action: z.enum(['approve', 'hide', 'remove']), reason: z.string().trim().max(500).optional() }) }) b: { action: 'approve' | 'hide' | 'remove'; reason?: string },
  ) {
    return this.forum.moderate(user, type, id, b.action, b.reason);
  }

  @Patch('posts/:id')
  @AdminAccess('forum', 'write')
  flags(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: z.object({ pinned: z.boolean().optional(), locked: z.boolean().optional() }) }) b: { pinned?: boolean; locked?: boolean }) {
    return this.forum.setFlags(id, b);
  }

  @Get('bans')
  @AdminAccess('forum', 'read')
  bans() {
    return this.forum.bans();
  }

  @Put('bans/:userId')
  @AdminAccess('forum', 'write')
  ban(@CurrentUser() user: AuthUser, @Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: z.object({ until: z.coerce.date().nullable().default(null), reason: z.string().trim().min(2).max(500) }) }) b: { until: Date | null; reason: string }) {
    return this.forum.ban(user, userId, b);
  }

  @Delete('bans/:userId')
  @AdminAccess('forum', 'write')
  @HttpCode(204)
  async unban(@Param('userId', { schema: uuidParam }) userId: string) {
    await this.forum.unban(userId);
  }
}

@Module({ controllers: [ForumPublicController, ForumUserController, ForumAdminController, CategoriesAdmin, TermsAdmin], providers: [ForumService] })
export class ForumModule implements OnModuleInit {
  constructor(
    private readonly forum: ForumService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'forum', export: (userId) => this.forum.exportData(userId) });
  }
}
