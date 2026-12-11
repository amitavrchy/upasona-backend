import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthUser } from '../users/user.types.js';
import { SyncService } from './sync.service.js';

const pullSchema = z.object({
  domains: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])),
  since: z.coerce.date().optional(),
});
const pushSchema = z.object({ changes: z.record(z.string(), z.array(z.record(z.string(), z.unknown())).max(1000)) });

/** Offline-first sync for every per-user domain. Pull with ?since=<serverTime of last pull>. */
@ApiTags('sync')
@ApiBearerAuth()
@Can.Anyone()
@Controller('sync')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Get()
  pull(@Query({ schema: pullSchema }) q: z.infer<typeof pullSchema>, @CurrentUser() user: AuthUser) {
    return this.sync.pull(user.id, q.domains, q.since ?? null);
  }

  @Post()
  @HttpCode(200)
  push(
    @Body({ schema: pushSchema }) body: z.infer<typeof pushSchema>,
    @Headers('idempotency-key') key: string | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    if (!key || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw new BadRequestException('Idempotency-Key header required');
    return this.sync.push(user.id, key, body.changes);
  }
}
