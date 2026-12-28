import { Body, Controller, Delete, Get, Header, HttpCode, Logger, Param, Post, Put, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import { sunTimesSchema } from '../settings/settings.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { UpasonaAdminService } from './upasona.admin.service.js';
import { UpasonaReminders } from './upasona.reminders.js';
import {
  analyticsQuery,
  calendarQuery,
  copyForwardSchema,
  historyQuery,
  logSchema,
  scheduleImportSchema,
  scheduleQuery,
  skipSchema,
  summaryQuery,
  userSettingsSchema,
  validateQuery,
} from './upasona.schemas.js';
import { UPASONA_SOUNDS } from './upasona.schema.js';
import { UpasonaService } from './upasona.service.js';

@ApiTags('upasona')
@Controller('upasona')
export class UpasonaPublicController {
  constructor(private readonly upasona: UpasonaService) {}

  /** Timetable for offline alarms: 35 days by default, with session lyrics and audio. */
  @Public()
  @Get('schedule')
  schedule(@Query({ schema: scheduleQuery }) q: z.infer<typeof scheduleQuery>) {
    return this.upasona.schedule(q);
  }

  @Public()
  @Get('sessions/:id')
  session(@Param('id', { schema: uuidParam }) id: string) {
    return this.upasona.session(id);
  }

  /** Every published benefit card, for the rotating carousel (cached offline by the apps). */
  @Public()
  @Get('benefit-cards')
  benefitCards() {
    return this.upasona.benefitCards();
  }

  @Public()
  @Get('sounds')
  sounds() {
    return UPASONA_SOUNDS;
  }

  /** Tones the organisation uploaded for alarms; a person's `sound` is then `tone:<id>`. */
  @Public()
  @Get('alarm-tones')
  alarmTones() {
    return this.upasona.alarmTones();
  }
}

@ApiTags('upasona')
@ApiBearerAuth()
@Can.Anyone()
@Controller('upasona')
export class UpasonaUserController {
  constructor(
    private readonly upasona: UpasonaService,
    private readonly reminders: UpasonaReminders,
  ) {}

  /** Today's two sessions for the user's region with their state and, after a miss, a benefit card. */
  @Get('today')
  today(@CurrentUser() user: AuthUser) {
    return this.upasona.today(user.id);
  }

  /** The user's own schedule (their region) for alarm sync. */
  @Get('my-schedule')
  mySchedule(@CurrentUser() user: AuthUser, @Query({ schema: scheduleQuery }) q: z.infer<typeof scheduleQuery>) {
    return this.upasona.schedule({ ...q, userId: user.id });
  }

  /** Complete (or skip) a session. Called by the Complete button and by the timer's auto-mark. */
  @Post('logs')
  @HttpCode(200)
  async log(@CurrentUser() user: AuthUser, @Body({ schema: logSchema }) body: z.infer<typeof logSchema>) {
    const res = await this.upasona.log(user.id, body);
    return { ...res.row, applied: res.applied };
  }

  @Delete('logs/:id')
  @HttpCode(204)
  async deleteLog(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    await this.upasona.deleteLog(user.id, id);
    await this.reminders.planUser(user.id);
  }

  /** "Skip today": no alarm, push or nudge for the skipped session(s). */
  @Post('skip')
  @HttpCode(200)
  skip(@CurrentUser() user: AuthUser, @Body({ schema: skipSchema }) body: z.infer<typeof skipSchema>) {
    return this.upasona.skip(user.id, body);
  }

  /** Calendar colours: green (all done), yellow (some), red (missed), skipped, pending, none. */
  @Get('history')
  history(@CurrentUser() user: AuthUser, @Query({ schema: historyQuery }) q: z.infer<typeof historyQuery>) {
    return this.upasona.history(user.id, q);
  }

  /** Current and longest streak, totals, this month and this year. */
  @Get('stats')
  stats(@CurrentUser() user: AuthUser) {
    return this.upasona.stats(user.id);
  }

  @Get('summary')
  summary(@CurrentUser() user: AuthUser, @Query({ schema: summaryQuery }) q: z.infer<typeof summaryQuery>) {
    return this.upasona.summary(user.id, q.year);
  }

  @Get('benefit-cards/today')
  benefitCard(@CurrentUser() user: AuthUser) {
    return this.upasona.benefitCard(user.id);
  }

  @Get('settings')
  settings(@CurrentUser() user: AuthUser) {
    return this.upasona.getSettings(user.id);
  }

  /** Per-slot enable, offset, time window, sound, pre-reminder; snooze length; missed nudge on/off. */
  @Put('settings')
  async updateSettings(@CurrentUser() user: AuthUser, @Body({ schema: userSettingsSchema }) body: z.infer<typeof userSettingsSchema>) {
    const res = await this.upasona.updateSettings(user.id, body);
    await this.reminders.planUser(user.id);
    return res.settings;
  }
}

@ApiTags('admin:upasona')
@ApiBearerAuth()
@Controller('admin/upasona')
export class UpasonaAdminController {
  private readonly logger = new Logger(UpasonaAdminController.name);

  constructor(
    private readonly admin: UpasonaAdminService,
    private readonly reminders: UpasonaReminders,
  ) {}

  /** Calendar preview of a region's timetable with per-day issues. */
  @Get('schedule-tools/calendar')
  @AdminAccess('upasona', 'read')
  calendar(@Query({ schema: calendarQuery }) q: z.infer<typeof calendarQuery>) {
    return this.admin.calendar(q.regionId, q.from, q.days);
  }

  @Get('schedule-tools/validate')
  @AdminAccess('upasona', 'read')
  validate(@Query({ schema: validateQuery }) q: z.infer<typeof validateQuery>) {
    return this.admin.validate(q);
  }

  /** Whether times follow sunrise and sunset, and how many minutes before or after. */
  @Get('sun-times')
  @AdminAccess('upasona', 'read')
  sunTimes() {
    return this.admin.sunTimes();
  }

  @Put('sun-times')
  @AdminAccess('upasona', 'write')
  async setSunTimes(@Body({ schema: sunTimesSchema }) body: z.infer<typeof sunTimesSchema>, @CurrentUser() user: AuthUser) {
    const saved = await this.admin.setSunTimes(body, user.id);
    // Pushes planned at the old times send nothing; plan the new ones without holding up the answer.
    void this.reminders.planAll().catch((error: Error) => this.logger.error(`Replanning after a time change failed: ${error.message}`));
    return saved;
  }

  @Post('schedule-tools/copy-forward')
  @AdminAccess('upasona', 'write')
  @HttpCode(200)
  copyForward(@Body({ schema: copyForwardSchema }) body: z.infer<typeof copyForwardSchema>, @CurrentUser() user: AuthUser) {
    return this.admin.copyForward(body, user.id);
  }

  @Post('schedule-tools/import')
  @AdminAccess('upasona', 'write')
  @HttpCode(200)
  import(@Body({ schema: scheduleImportSchema }) body: z.infer<typeof scheduleImportSchema>, @CurrentUser() user: AuthUser) {
    return this.admin.importCsv(body, user.id);
  }

  @Get('schedule-tools/template.csv')
  @AdminAccess('upasona', 'read')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="upasona-schedule-template.csv"')
  template() {
    return this.admin.csvTemplate();
  }

  @Get('analytics')
  @AdminAccess('upasona', 'read')
  analytics(@Query({ schema: analyticsQuery }) q: z.infer<typeof analyticsQuery>) {
    return this.admin.analytics(q);
  }
}
