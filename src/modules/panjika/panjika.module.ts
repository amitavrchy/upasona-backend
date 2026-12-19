import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createAdminCrudController, uuidParam } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { rejectOutOfScope } from '../../common/scope/out-of-scope.js';
import { addDays, isoDate } from '../../common/time/dates.js';
import { tradition } from '../../db/columns.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { contentMeta, hhmm } from '../upasona/upasona.schemas.js';
import { PanjikaReminders } from './panjika.reminders.js';
import { FESTIVAL_KINDS, festivalDates, festivals } from './panjika.schema.js';
import { overrideSchema, PanjikaService, type Override } from './panjika.service.js';
import { PremiumFeature } from '../premium/premium.decorator.js';

const festivalBase = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,80}$/),
  name: localizedText,
  // About the festival only: dates and meaning, never puja procedures.
  description: optionalLocalizedText.nullable().optional(),
  kind: z.enum(FESTIVAL_KINDS).default('festival'),
  tradition: z.enum(tradition.enumValues).default('general'),
  imageKey: z.string().max(300).nullable().optional(),
  ...contentMeta,
});
const scopeGuard = rejectOutOfScope(['name', 'slug', 'description']);

const festivalDateBase = z.object({
  festivalId: z.uuid(),
  regionId: z.uuid().nullable().optional(),
  date: isoDate,
  endDate: isoDate.nullable().optional(),
  note: optionalLocalizedText.nullable().optional(),
});
const festivalDateSchema = festivalDateBase.refine((d) => !d.endDate || d.endDate >= d.date, { message: 'endDate is before date', path: ['endDate'] });

const FestivalsAdmin = createAdminCrudController({
  path: 'panjika/festivals',
  module: 'panjika',
  entityType: 'festival',
  table: festivals,
  create: festivalBase.superRefine(scopeGuard),
  update: festivalBase.partial().superRefine(scopeGuard),
  workflow: true,
  localizedFields: ['name', 'description'],
  labelField: 'name',
  searchColumns: () => [festivals.slug, festivals.name],
});
const FestivalDatesAdmin = createAdminCrudController({
  path: 'panjika/festival-dates',
  module: 'panjika',
  entityType: 'festival_date',
  table: festivalDates,
  create: festivalDateSchema,
  update: festivalDateBase.partial(),
  localizedFields: ['note'],
  orderColumn: () => festivalDates.date,
  filters: z.object({ festivalId: z.uuid().optional() }),
  where: (f) => (f.festivalId ? eq(festivalDates.festivalId, f.festivalId) : undefined),
});

/** region: code (e.g. "BD-DHK") or id. Without it: the user's region, else the default region. */
const where = z.object({ region: z.string().max(64).optional() });
const dayQuery = where.extend({ date: isoDate.optional() });
const rangeQuery = where.extend({ from: isoDate, to: isoDate });
const monthQuery = where.extend({ year: z.coerce.number().int().min(1900).max(2200), month: z.coerce.number().int().min(1).max(12) });
const locationQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  tz: z.string().min(1).max(64).refine((tz) => Intl.supportedValuesOf('timeZone').includes(tz) || tz === 'UTC', 'Unknown time zone'),
  from: isoDate,
  to: isoDate.optional(),
});
const upcomingQuery = where.extend({ from: isoDate.optional(), days: z.coerce.number().int().min(1).max(366).default(30) });
const settingsSchema = z.object({
  festivals: z.enum(['all', 'subscribed', 'none']).optional(),
  ekadashi: z.boolean().optional(),
  purnima: z.boolean().optional(),
  amavasya: z.boolean().optional(),
  daysBefore: z.number().int().min(0).max(7).optional(),
  reminderTime: hhmm.optional(),
});
const importBody = z.object({
  csv: z.string().max(5_000_000).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  dryRun: z.boolean().default(false),
});

const monthBounds = (year: number, month: number) => {
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  return { from, to: addDays(month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`, -1) };
};

@ApiTags('panjika')
// Guests welcome; a signed-in user gets their own region by default.
@Authenticate({ optional: true })
@Can.Anyone()
@PremiumFeature('panjika')
@Controller('panjika')
export class PanjikaController {
  constructor(private readonly panjika: PanjikaService) {}

  /** One day: tithi, nakshatra, sunrise/sunset, Rahu kaal, special days and festivals. */
  @Get('day')
  async day(@Query({ schema: dayQuery }) q: z.infer<typeof dayQuery>, @CurrentUser() user: AuthUser | null) {
    const region = await this.panjika.region(q.region, user?.id);
    return this.panjika.day(region, q.date ?? this.panjika.today(region));
  }

  @Get('range')
  async range(@Query({ schema: rangeQuery }) q: z.infer<typeof rangeQuery>, @CurrentUser() user: AuthUser | null) {
    return this.panjika.range(await this.panjika.region(q.region, user?.id), q.from, q.to);
  }

  @Get('month')
  async month(@Query({ schema: monthQuery }) q: z.infer<typeof monthQuery>, @CurrentUser() user: AuthUser | null) {
    const { from, to } = monthBounds(q.year, q.month);
    return this.panjika.range(await this.panjika.region(q.region, user?.id), from, to);
  }

  /** Any place by coordinates and time zone (diaspora); festivals are the region-independent dates. */
  @Get('location')
  location(@Query({ schema: locationQuery }) q: z.infer<typeof locationQuery>) {
    return this.panjika.at({ latitude: q.lat, longitude: q.lng, timezone: q.tz }, q.from, q.to ?? q.from);
  }

  @Get('upcoming')
  async upcoming(@Query({ schema: upcomingQuery }) q: z.infer<typeof upcomingQuery>, @CurrentUser() user: AuthUser | null) {
    const region = await this.panjika.region(q.region, user?.id);
    return this.panjika.upcoming(region, q.from ?? this.panjika.today(region), q.days);
  }

  @Get('festivals')
  async festivals(@Query({ schema: where }) q: z.infer<typeof where>, @CurrentUser() user: AuthUser | null) {
    const region = await this.panjika.region(q.region, user?.id);
    return this.panjika.festivalList(region, this.panjika.today(region));
  }
}

@ApiTags('panjika')
@ApiBearerAuth()
@Can.Anyone()
@PremiumFeature('panjika')
@Controller()
export class PanjikaUserController {
  constructor(
    private readonly panjika: PanjikaService,
    private readonly reminders: PanjikaReminders,
  ) {}

  @Get('me/panjika/settings')
  settings(@CurrentUser() user: AuthUser) {
    return this.panjika.settings(user.id);
  }

  @Put('me/panjika/settings')
  async saveSettings(@CurrentUser() user: AuthUser, @Body({ schema: settingsSchema }) b: z.infer<typeof settingsSchema>) {
    const row = await this.panjika.saveSettings(user.id, b);
    await this.reminders.planUser(user.id);
    return row;
  }

  @Get('me/panjika/subscriptions')
  subscriptions(@CurrentUser() user: AuthUser) {
    return this.panjika.subscriptions(user.id);
  }

  @Put('panjika/festivals/:id/subscription')
  async subscribe(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    const res = await this.panjika.subscribe(user.id, id);
    await this.reminders.planUser(user.id);
    return res;
  }

  @Delete('panjika/festivals/:id/subscription')
  @HttpCode(204)
  unsubscribe(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.panjika.unsubscribe(user.id, id);
  }
}

@ApiTags('admin:panjika')
@ApiBearerAuth()
@Controller('admin/panjika')
export class PanjikaAdminController {
  constructor(private readonly panjika: PanjikaService) {}

  /** Days with their source (computed / verified) for review and correction. */
  @Get('days')
  @AdminAccess('panjika', 'read')
  async days(@Query({ schema: rangeQuery }) q: z.infer<typeof rangeQuery>) {
    return this.panjika.adminDays(await this.panjika.region(q.region), q.from, q.to);
  }

  @Put('days/:region/:date')
  @AdminAccess('panjika', 'write')
  async override(
    @Param('region', { schema: z.string().max(64) }) region: string,
    @Param('date', { schema: isoDate }) date: string,
    @Body({ schema: overrideSchema }) b: Override,
    @CurrentUser() user: AuthUser,
  ) {
    return this.panjika.override(await this.panjika.region(region), date, b, user.id);
  }

  @Delete('days/:region/:date')
  @AdminAccess('panjika', 'write')
  async revert(@Param('region', { schema: z.string().max(64) }) region: string, @Param('date', { schema: isoDate }) date: string) {
    return this.panjika.revert(await this.panjika.region(region), date);
  }

  @Post('recompute')
  @AdminAccess('panjika', 'write')
  @HttpCode(200)
  async recompute(@Body({ schema: z.object({ region: z.string().max(64), from: isoDate, days: z.number().int().min(1).max(400).default(90) }) }) b: { region: string; from: string; days: number }) {
    return this.panjika.recompute(await this.panjika.region(b.region), b.from, b.days);
  }

  /** CSV (region,date,tithi,nakshatra,sunrise,sunset,rahu_kaal_start,rahu_kaal_end,special,note.bn…) or JSON rows. */
  @Post('days/import')
  @AdminAccess('panjika', 'write')
  @HttpCode(200)
  importDays(@Body({ schema: importBody }) b: z.infer<typeof importBody>, @CurrentUser() user: AuthUser) {
    return this.panjika.importDays(b, user.id);
  }

  /** CSV (festival,region,date,end_date,note.bn…) or JSON rows; upserts by festival/region/date. */
  @Post('festival-dates/import')
  @AdminAccess('panjika', 'write')
  @HttpCode(200)
  importFestivalDates(@Body({ schema: importBody }) b: z.infer<typeof importBody>) {
    return this.panjika.importFestivalDates(b);
  }

  @Get('templates/:kind')
  @AdminAccess('panjika', 'read')
  template(@Param('kind', { schema: z.enum(['days', 'festival-dates']) }) kind: 'days' | 'festival-dates') {
    return kind === 'days'
      ? { csv: 'region,date,tithi,nakshatra,sunrise,sunset,rahu_kaal_start,rahu_kaal_end,special,note.bn,note.en\nBD-DHK,2026-12-20,11,,06:35,17:20,,,ekadashi,,\n' }
      : { csv: 'festival,region,date,end_date,note.bn,note.en\ndurga-puja,,2026-10-17,2026-10-21,,\n' };
  }
}

@Module({
  controllers: [PanjikaController, PanjikaUserController, PanjikaAdminController, FestivalsAdmin, FestivalDatesAdmin],
  providers: [PanjikaService, PanjikaReminders],
  exports: [PanjikaService],
})
export class PanjikaModule implements OnModuleInit {
  constructor(
    private readonly panjika: PanjikaService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'panjika', export: (userId) => this.panjika.exportData(userId) });
  }
}
