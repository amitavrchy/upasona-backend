import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import type { AuthUser } from '../users/user.types.js';
import { ASHTANGA_LIMBS } from './ashtanga.schema.js';
import { daySchema, historyQuery, isoDate, journalQuery, journalSchema, radarQuery, timerSchema } from './ashtanga.schemas.js';
import { AshtangaService } from './ashtanga.service.js';

@ApiTags('ashtanga')
@Controller('ashtanga')
export class AshtangaPublicController {
  constructor(private readonly ashtanga: AshtangaService) {}

  /** The eight limbs: explanations, Yama/Niyama checklist items, prompts and daily targets. */
  @Public()
  @Get('limbs')
  limbs() {
    return this.ashtanga.limbs();
  }

  @Public()
  @Get('prompts/today')
  prompt(@Query({ schema: z.object({ limb: z.enum(ASHTANGA_LIMBS).optional() }) }) q: { limb?: (typeof ASHTANGA_LIMBS)[number] }) {
    return this.ashtanga.promptOfDay(q.limb);
  }
}

@ApiTags('ashtanga')
@ApiBearerAuth()
@Can.Anyone()
@Controller('ashtanga')
export class AshtangaUserController {
  constructor(private readonly ashtanga: AshtangaService) {}

  /** A day's practice; Pranayama minutes come from pranayam sessions automatically. */
  @Get('days/:date')
  day(@CurrentUser() user: AuthUser, @Param('date', { schema: isoDate }) date: string) {
    return this.ashtanga.day(user.id, date);
  }

  @Put('days/:date')
  async saveDay(@CurrentUser() user: AuthUser, @Param('date', { schema: isoDate }) date: string, @Body({ schema: daySchema }) body: z.infer<typeof daySchema>) {
    await this.ashtanga.saveDay(user.id, date, body);
    return this.ashtanga.day(user.id, date);
  }

  /** Add a finished Asana/Pratyahara/Dharana/Dhyana timer to the day. */
  @Post('timers')
  @HttpCode(200)
  timer(@CurrentUser() user: AuthUser, @Body({ schema: timerSchema }) body: z.infer<typeof timerSchema>) {
    return this.ashtanga.addTimer(user.id, body.limb, body.seconds, body.date);
  }

  /** Weekly or monthly radar of the eight limbs, with the previous period for comparison. */
  @Get('radar')
  radar(@CurrentUser() user: AuthUser, @Query({ schema: radarQuery }) q: z.infer<typeof radarQuery>) {
    return this.ashtanga.radar(user.id, q.period, q.date);
  }

  /** A colour per day for the practice calendar: green = a full day, yellow = some limbs, red = none. */
  @Get('history')
  history(@CurrentUser() user: AuthUser, @Query({ schema: historyQuery }) q: z.infer<typeof historyQuery>) {
    return this.ashtanga.history(user.id, q);
  }

  @Get('counters')
  counters(@CurrentUser() user: AuthUser) {
    return this.ashtanga.counters(user.id);
  }

  @Get('journal')
  journal(@CurrentUser() user: AuthUser, @Query({ schema: journalQuery }) q: z.infer<typeof journalQuery>) {
    return this.ashtanga.journal(user.id, q);
  }

  @Post('journal')
  async createEntry(@CurrentUser() user: AuthUser, @Body({ schema: journalSchema }) body: z.infer<typeof journalSchema>) {
    return (await this.ashtanga.saveEntry(user.id, body)).row;
  }

  @Patch('journal/:id')
  async updateEntry(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string, @Body({ schema: journalSchema }) body: z.infer<typeof journalSchema>) {
    return (await this.ashtanga.saveEntry(user.id, body, id)).row;
  }

  @Delete('journal/:id')
  @HttpCode(204)
  deleteEntry(@CurrentUser() user: AuthUser, @Param('id', { schema: uuidParam }) id: string) {
    return this.ashtanga.deleteEntry(user.id, id);
  }
}
