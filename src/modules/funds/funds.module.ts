import { Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { divisionOf } from '../../common/scope/division.js';
import { isoDate } from '../../common/time/dates.js';
import { PAYMENT_METHODS } from '../membership/membership.schema.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { EXPENSE_CATEGORIES, FUND_KINDS, INCOME_CATEGORIES } from './funds.schema.js';
import { FundsService, type FundEntryInput, type FundEntryQuery } from './funds.service.js';

const currency = z.enum(['BDT', 'INR', 'USD', 'EUR', 'GBP']);
const category = z.enum([...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES]);
const entryFields = {
  kind: z.enum(FUND_KINDS),
  category,
  /** In paisa. */
  amount: z.number().int().positive().max(100_000_000_000),
  occurredOn: isoDate,
  description: z.string().trim().min(2).max(500),
  /** Who was paid, or who paid. */
  party: z.string().trim().max(200).nullable().optional(),
  method: z.enum(PAYMENT_METHODS).nullable().optional(),
  /** Voucher, bill or transaction number. */
  reference: z.string().trim().max(100).nullable().optional(),
  /** Whose account; null = central. Left out, it follows the programme or campaign. */
  regionId: z.uuid().nullable().optional(),
  eventId: z.uuid().nullable().optional(),
  campaignId: z.uuid().nullable().optional(),
};
const entrySchema = z.object({ ...entryFields, currency: currency.default('BDT') });
const updateSchema = z.object({ ...entryFields, currency }).partial();
const divisionQuery = z.object({ regionId: z.uuid().optional() });
const entryQuery = divisionQuery.extend({
  kind: z.enum(FUND_KINDS).optional(),
  category: category.optional(),
  eventId: z.uuid().optional(),
  campaignId: z.uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const summaryQuery = divisionQuery.extend({ from: isoDate.optional(), to: isoDate.optional(), currency: currency.default('BDT') });

@ApiTags('admin:funds')
@ApiBearerAuth()
@Controller('admin/funds')
export class FundsController {
  constructor(private readonly funds: FundsService) {}

  /** Income, expense and balance by month, source and division (last 12 months unless given). */
  @Get('summary')
  @AdminAccess('funds', 'read')
  async summary(@CurrentUser() user: AuthUser, @Query({ schema: summaryQuery }) q: z.infer<typeof summaryQuery>) {
    const period = await this.funds.defaultPeriod();
    return this.funds.summary({ from: q.from ?? period.from, to: q.to ?? period.to, currency: q.currency, regionId: divisionOf(user, q.regionId) });
  }

  @Get('options')
  @AdminAccess('funds', 'read')
  options(@CurrentUser() user: AuthUser) {
    return this.funds.options(divisionOf(user));
  }

  /** Programmes: what each raised, spent and has left. */
  @Get('programs')
  @AdminAccess('funds', 'read')
  programs(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery }) q: { regionId?: string }) {
    return this.funds.programs(divisionOf(user, q.regionId));
  }

  @Get('programs/:id')
  @AdminAccess('funds', 'read')
  program(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.funds.program(user, id);
  }

  /** Charity campaigns: collected, spent and left. */
  @Get('campaigns')
  @AdminAccess('funds', 'read')
  campaigns(@CurrentUser() user: AuthUser, @Query({ schema: divisionQuery }) q: { regionId?: string }) {
    return this.funds.campaigns(divisionOf(user, q.regionId));
  }

  @Get('entries')
  @AdminAccess('funds', 'read')
  entries(@CurrentUser() user: AuthUser, @Query({ schema: entryQuery }) q: FundEntryQuery) {
    return this.funds.entries({ ...q, regionId: divisionOf(user, q.regionId) });
  }

  /** The cash book as CSV (up to 20,000 lines, same filters). */
  @Get('entries/export')
  @AdminAccess('funds', 'read')
  async export(@CurrentUser() user: AuthUser, @Query({ schema: entryQuery }) q: FundEntryQuery, @Res({ passthrough: true }) res: Response) {
    const rows = await this.funds.entries({ ...q, regionId: divisionOf(user, q.regionId), limit: 20_000, offset: 0 });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="cash-book.csv"' });
    return this.funds.entriesCsv(rows);
  }

  @Post('entries')
  @AdminAccess('funds', 'write')
  add(@CurrentUser() user: AuthUser, @Body({ schema: entrySchema }) b: FundEntryInput) {
    return this.funds.add(user, b);
  }

  @Patch('entries/:id')
  @AdminAccess('funds', 'write')
  update(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: updateSchema }) b: Partial<FundEntryInput>) {
    return this.funds.update(user, id, b);
  }

  @Delete('entries/:id')
  @AdminAccess('funds', 'delete')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.funds.remove(user, id);
  }
}

@Module({ controllers: [FundsController], providers: [FundsService] })
export class FundsModule {}
