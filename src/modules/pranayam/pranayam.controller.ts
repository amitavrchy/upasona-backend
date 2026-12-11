import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { addDays } from '../../common/time/dates.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { ackSchema, logSchema, rangeQuery } from './pranayam.schemas.js';
import { PranayamService } from './pranayam.service.js';

@ApiTags('pranayam')
@Controller('pranayam')
export class PranayamPublicController {
  constructor(private readonly pranayam: PranayamService) {}

  /** Types with levels (ratios, rounds), instructions, benefits, safety notes and the general disclaimer. */
  @Public()
  @Get('types')
  types() {
    return this.pranayam.types();
  }

  @Public()
  @Get('types/:idOrSlug')
  type(@Param('idOrSlug', { schema: z.string().max(80) }) idOrSlug: string) {
    return this.pranayam.type(idOrSlug);
  }
}

@ApiTags('pranayam')
@ApiBearerAuth()
@Can.Anyone()
@Controller('pranayam')
export class PranayamUserController {
  constructor(private readonly pranayam: PranayamService) {}

  @Get('acknowledgements')
  acknowledgements(@CurrentUser() user: AuthUser) {
    return this.pranayam.acknowledgements(user.id);
  }

  /** Accept the general disclaimer ('general') or a strong-warning type's warning (its id). */
  @Post('acknowledgements')
  @HttpCode(200)
  acknowledge(@CurrentUser() user: AuthUser, @Body({ schema: ackSchema }) body: z.infer<typeof ackSchema>) {
    return this.pranayam.acknowledge(user.id, body.subject);
  }

  /** Save a finished guided session. 428 if a required safety warning wasn't accepted. */
  @Post('sessions')
  @HttpCode(200)
  async log(@CurrentUser() user: AuthUser, @Body({ schema: logSchema }) body: z.infer<typeof logSchema>) {
    const res = await this.pranayam.log(user.id, body);
    return { ...res.row, applied: res.applied };
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.pranayam.deleteLog(user.id, id);
  }

  @Get('history')
  history(@CurrentUser() user: AuthUser, @Query({ schema: rangeQuery }) q: z.infer<typeof rangeQuery>) {
    return this.pranayam.history(user.id, q);
  }

  @Get('stats')
  stats(@CurrentUser() user: AuthUser) {
    return this.pranayam.stats(user.id);
  }
}

@ApiTags('admin:pranayam')
@ApiBearerAuth()
@Controller('admin/pranayam')
export class PranayamAdminController {
  constructor(private readonly pranayam: PranayamService) {}

  @Get('analytics')
  @AdminAccess('pranayam', 'read')
  analytics(@Query({ schema: rangeQuery }) q: z.infer<typeof rangeQuery>) {
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    return this.pranayam.analytics(q.from ?? addDays(to, -29), to);
  }
}
