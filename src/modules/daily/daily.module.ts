import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import { contentMeta } from '../upasona/upasona.schemas.js';
import { MANTRA_SLOTS, MOTIVATION_KINDS, dailyMantras, motivationalItems } from './daily.schema.js';
import { DailyService } from './daily.service.js';

const mantraSchema = z.object({
  /** Heading shown above the mantra, e.g. "Gayatri Mantra". */
  title: optionalLocalizedText.nullable().optional(),
  /** morning = the mantra of the day; night = the bedtime (shayan) mantra pushed at night. */
  slot: z.enum(MANTRA_SLOTS).default('morning'),
  sanskrit: z.string().trim().min(1).max(2000),
  transliteration: optionalLocalizedText.nullable().optional(),
  meaning: localizedText,
  audioKey: z.string().max(300).nullable().optional(),
  scheduledDate: isoDate.nullable().optional(),
  ...contentMeta,
});
const motivationSchema = z.object({
  kind: z.enum(MOTIVATION_KINDS).default('quote'),
  body: localizedText,
  author: z.string().max(200).nullable().optional(),
  imageKey: z.string().max(300).nullable().optional(),
  scheduledDate: isoDate.nullable().optional(),
  ...contentMeta,
});
const kind = z.enum(['mantra', 'night_mantra', 'motivation']);

const MantrasAdmin = createAdminCrudController({
  path: 'daily/mantras',
  module: 'daily_content',
  entityType: 'daily_mantra',
  table: dailyMantras,
  create: mantraSchema,
  update: mantraSchema.partial(),
  workflow: true,
  localizedFields: ['title', 'transliteration', 'meaning'],
  labelField: 'sanskrit',
  filters: z.object({ slot: z.enum(MANTRA_SLOTS).optional() }),
  where: (f) => (f.slot ? eq(dailyMantras.slot, f.slot) : undefined),
  searchColumns: () => [dailyMantras.sanskrit, dailyMantras.title, dailyMantras.meaning],
});
const MotivationAdmin = createAdminCrudController({
  path: 'daily/motivation',
  module: 'daily_content',
  entityType: 'motivational_item',
  table: motivationalItems,
  create: motivationSchema,
  update: motivationSchema.partial(),
  workflow: true,
  localizedFields: ['body'],
  labelField: 'body',
  searchColumns: () => [motivationalItems.body, motivationalItems.author],
});

@ApiTags('daily')
@Public()
@Controller('daily')
export class DailyController {
  constructor(private readonly daily: DailyService) {}

  /** The morning mantra, bedtime mantra and motivational item for a date (default: today in the default region). */
  @Get('today')
  async today(@Query({ schema: z.object({ date: isoDate.optional() }) }) q: { date?: string }) {
    return this.daily.forDate(q.date ?? (await this.daily.defaultToday()));
  }

  /** Compact feed for home-screen widgets: today plus the next days. */
  @Get('widget')
  async widget(@Query({ schema: z.object({ from: isoDate.optional(), days: z.coerce.number().int().min(1).max(14).default(7) }) }) q: { from?: string; days: number }) {
    return this.daily.widget(q.from ?? (await this.daily.defaultToday()), q.days);
  }
}

@ApiTags('admin:daily_content')
@ApiBearerAuth()
@Controller('admin/daily')
export class DailyAdminController {
  constructor(private readonly daily: DailyService) {}

  /** The publishing queue: per date, what shows (pinned, assigned, auto-filled) or a gap. */
  @Get('queue')
  @AdminAccess('daily_content', 'read')
  async queue(@Query({ schema: z.object({ from: isoDate.optional(), days: z.coerce.number().int().min(1).max(90).default(30) }) }) q: { from?: string; days: number }) {
    return this.daily.queue(q.from ?? (await this.daily.defaultToday()), q.days);
  }

  @Post('autofill')
  @AdminAccess('daily_content', 'publish')
  @HttpCode(200)
  async autofill(@Body({ schema: z.object({ from: isoDate.optional(), days: z.number().int().min(1).max(90).default(30) }) }) b: { from?: string; days: number }) {
    return this.daily.autofill(b.from ?? (await this.daily.defaultToday()), b.days);
  }

  @Put('assignments/:date/:kind')
  @AdminAccess('daily_content', 'publish')
  assign(
    @Param('date', { schema: isoDate }) date: string,
    @Param('kind', { schema: kind }) k: z.infer<typeof kind>,
    @Body({ schema: z.object({ itemId: z.uuid() }) }) b: { itemId: string },
  ) {
    return this.daily.assign(date, k, b.itemId);
  }

  @Delete('assignments/:date/:kind')
  @AdminAccess('daily_content', 'publish')
  @HttpCode(204)
  unassign(@Param('date', { schema: isoDate }) date: string, @Param('kind', { schema: kind }) k: z.infer<typeof kind>) {
    return this.daily.unassign(date, k);
  }
}

@Module({ controllers: [DailyController, DailyAdminController, MantrasAdmin, MotivationAdmin], providers: [DailyService] })
export class DailyModule {}
