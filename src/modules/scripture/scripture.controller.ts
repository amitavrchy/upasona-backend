import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { ScriptureImportService } from './scripture.import.js';
import { ScriptureReminders } from './scripture.reminders.js';
import { catchUpSchema, customPlanDaysSchema, enrollmentPatch, enrollSchema, generatePlanSchema, noteSchema, searchQuery, verseImportSchema } from './scripture.schemas.js';
import { ScriptureService } from './scripture.service.js';

const slugOrId = z.string().min(1).max(80);
const dayParam = z.coerce.number().int().min(1).max(1000);

@ApiTags('scripture')
@Public()
@Controller('scripture')
export class ScripturePublicController {
  constructor(private readonly scripture: ScriptureService) {}

  /** Gita and the Upanishads with verse counts and source/license. */
  @Get('texts')
  texts() {
    return this.scripture.texts();
  }

  @Get('texts/:slug')
  text(@Param('slug', { schema: slugOrId }) slug: string) {
    return this.scripture.text(slug);
  }

  /** A chapter's verses: Devanagari, transliterations, word meanings, translations, audio, commentaries. */
  @Get('texts/:slug/chapters/:number')
  chapter(@Param('slug', { schema: slugOrId }) slug: string, @Param('number', { schema: z.coerce.number().int().min(1) }) n: number) {
    return this.scripture.chapter(slug, n);
  }

  /** The whole text (chapters, verses, commentaries, audio URLs) in one response, for offline reading. */
  @Get('texts/:slug/offline')
  offline(@Param('slug', { schema: slugOrId }) slug: string) {
    return this.scripture.offlineText(slug);
  }

  @Get('verses/:id')
  verse(@Param('id', { schema: uuidParam }) id: string) {
    return this.scripture.verse(id);
  }

  @Get('search')
  search(@Query({ schema: searchQuery }) q: z.infer<typeof searchQuery>) {
    return this.scripture.search(q.q, q.textId, q.limit);
  }

  @Get('plans')
  plans(@Query({ schema: z.object({ textId: z.uuid().optional() }) }) q: { textId?: string }) {
    return this.scripture.plans(q.textId);
  }

  @Get('plans/:id')
  plan(@Param('id', { schema: uuidParam }) id: string) {
    return this.scripture.plan(id);
  }

  @Get('plans/:id/days/:day')
  planDay(@Param('id', { schema: uuidParam }) id: string, @Param('day', { schema: dayParam }) day: number) {
    return this.scripture.planDayReading(id, day);
  }
}

@ApiTags('scripture')
@ApiBearerAuth()
@Can.Anyone()
@Controller('scripture')
export class ScriptureUserController {
  constructor(
    private readonly scripture: ScriptureService,
    private readonly reminders: ScriptureReminders,
  ) {}

  @Get('enrollments')
  enrollments(@CurrentUser() user: AuthUser) {
    return this.scripture.enrollments(user.id);
  }

  @Post('enrollments')
  async enroll(@CurrentUser() user: AuthUser, @Body({ schema: enrollSchema }) body: z.infer<typeof enrollSchema>) {
    const e = await this.scripture.enroll(user.id, body);
    await this.reminders.planOne(e.id);
    return e;
  }

  /** Today's reading (or a given day's) for a plan. */
  @Get('enrollments/:id/reading')
  reading(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Query({ schema: z.object({ day: dayParam.optional() }) }) q: { day?: number }) {
    return this.scripture.reading(user.id, id, q.day);
  }

  @Post('enrollments/:id/days/:day/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Param('day', { schema: dayParam }) day: number) {
    return this.scripture.completeDay(user.id, id, day);
  }

  @Post('enrollments/:id/pause')
  @HttpCode(200)
  pause(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.scripture.pause(user.id, id);
  }

  @Post('enrollments/:id/resume')
  @HttpCode(200)
  async resume(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    const e = await this.scripture.resume(user.id, id);
    await this.reminders.planOne(id);
    return e;
  }

  @Post('enrollments/:id/catch-up')
  @HttpCode(200)
  catchUp(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: catchUpSchema }) body: z.infer<typeof catchUpSchema>) {
    return this.scripture.catchUp(user.id, id, body.strategy);
  }

  /** Daily reminder time for this plan (null turns it off). */
  @Patch('enrollments/:id')
  async update(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: enrollmentPatch }) body: z.infer<typeof enrollmentPatch>) {
    const e = await this.scripture.updateEnrollment(user.id, id, body.reminderTime);
    await this.reminders.planOne(id);
    return e;
  }

  @Delete('enrollments/:id')
  @HttpCode(204)
  unenroll(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.scripture.unenroll(user.id, id);
  }

  @Get('bookmarks')
  bookmarks(@CurrentUser() user: AuthUser) {
    return this.scripture.bookmarks(user.id);
  }

  @Put('verses/:id/bookmark')
  async bookmark(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return (await this.scripture.bookmark(user.id, id)).row;
  }

  @Delete('verses/:id/bookmark')
  @HttpCode(204)
  async unbookmark(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.scripture.removeBookmark(user.id, id);
  }

  @Get('notes')
  notes(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ verseId: z.uuid().optional() }) }) q: { verseId?: string }) {
    return this.scripture.notes(user.id, q.verseId);
  }

  @Put('verses/:id/note')
  async note(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: noteSchema }) body: z.infer<typeof noteSchema>) {
    return (await this.scripture.saveNote(user.id, id, body.body, body.clientUpdatedAt)).row;
  }

  @Delete('verses/:id/note')
  @HttpCode(204)
  async deleteNote(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.scripture.deleteNote(user.id, id);
  }

  @Post('reads')
  @HttpCode(200)
  read(@CurrentUser() user: AuthUser, @Body({ schema: z.object({ verseIds: z.array(z.uuid()).min(1).max(500) }) }) body: { verseIds: string[] }) {
    return this.scripture.markRead(user.id, body.verseIds);
  }

  @Get('progress')
  progress(@CurrentUser() user: AuthUser) {
    return this.scripture.progress(user.id);
  }
}

@ApiTags('admin:scripture')
@ApiBearerAuth()
@Controller('admin/scripture')
export class ScriptureAdminController {
  constructor(
    private readonly scripture: ScriptureService,
    private readonly importer: ScriptureImportService,
  ) {}

  /** CSV/JSON verse import with a validation report (dryRun to preview). */
  @Post('import')
  @AdminAccess('scripture', 'write')
  @HttpCode(200)
  import(@Body({ schema: verseImportSchema }) body: z.infer<typeof verseImportSchema>, @CurrentUser() user: AuthUser) {
    return this.importer.run(body, user);
  }

  /** Spread the text(s) evenly over the plan's days (standard 30/90/365-day plans). */
  @Post('plans/:id/generate')
  @AdminAccess('scripture', 'write')
  @HttpCode(200)
  generate(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: generatePlanSchema }) body: z.infer<typeof generatePlanSchema>) {
    return this.scripture.generatePlan(id, body.textIds);
  }

  /** Custom plan: set each day's verse range explicitly. */
  @Put('plans/:id/days')
  @AdminAccess('scripture', 'write')
  setDays(@Param('id', { schema: uuidParam }) id: string, @Body({ schema: customPlanDaysSchema }) body: z.infer<typeof customPlanDaysSchema>) {
    return this.scripture.setPlanDays(id, body.days);
  }

  @Get('plans/:id/days')
  @AdminAccess('scripture', 'read')
  days(@Param('id', { schema: uuidParam }) id: string) {
    return this.scripture.plan(id, false);
  }
}
