import { Body, Controller, Get, Module, Param, Put, Query, type OnModuleInit } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { localizedText, optionalLocalizedText } from '../../common/localized.js';
import { isoDate } from '../../common/time/dates.js';
import { PrivacyRegistry } from '../privacy/privacy.registry.js';
import type { AuthUser } from '../users/user.types.js';
import { period } from '../membership/periods.js';
import { conductItems } from './conduct.schema.js';
import { ConductService } from './conduct.service.js';

const itemSchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{2,40}$/, 'Lowercase letters, digits and _'),
  name: localizedText,
  groupName: optionalLocalizedText.nullable().optional(),
  description: optionalLocalizedText.nullable().optional(),
  icon: z.string().max(60).nullable().optional(),
  timeOfDay: z.enum(['morning', 'day', 'evening', 'any']).default('any'),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  active: z.boolean().default(true),
});

const ItemsAdmin = createAdminCrudController({
  path: 'conduct/items',
  module: 'daily_content',
  entityType: 'conduct_item',
  table: conductItems,
  create: itemSchema,
  update: itemSchema.omit({ key: true }).partial(),
  localizedFields: ['name', 'groupName', 'description'],
  labelField: 'name',
  searchColumns: () => [conductItems.key, conductItems.name],
  orderColumn: () => conductItems.sortOrder,
});

@ApiTags('conduct')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/conduct')
export class MyConductController {
  constructor(private readonly conduct: ConductService) {}

  /** Today's progress, this month's outcome, the last 7 days and the streak (the home-screen card). */
  @Get('summary')
  summary(@CurrentUser() user: AuthUser) {
    return this.conduct.summary(user.id, user.timezone);
  }

  /** A month of the tracker (default: this month). */
  @Get()
  month(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ month: period.optional() }) }) q: { month?: string }) {
    return this.conduct.month(user.id, user.timezone, q.month);
  }

  /** Set what was done on a day (today or the past two months). */
  @Put(':date')
  setDay(@CurrentUser() user: AuthUser, @Param('date', { schema: isoDate }) date: string, @Body({ schema: z.object({ done: z.array(z.string().max(40)).max(60) }) }) b: { done: string[] }) {
    return this.conduct.setDay(user.id, user.timezone, date, b.done);
  }
}

@Module({ controllers: [MyConductController, ItemsAdmin], providers: [ConductService] })
export class ConductModule implements OnModuleInit {
  constructor(
    private readonly conduct: ConductService,
    private readonly privacy: PrivacyRegistry,
  ) {}

  onModuleInit() {
    this.privacy.register({ name: 'conduct', export: (userId) => this.conduct.exportData(userId) });
  }
}
