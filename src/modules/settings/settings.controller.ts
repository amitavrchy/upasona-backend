import { Body, Controller, Get, HttpCode, Param, Put } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { SettingsService } from './settings.service.js';

@ApiTags('settings')
@Controller()
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Public()
  @Get('settings')
  publicSettings() {
    return this.settings.all(true);
  }

  @Get('admin/settings')
  @AdminAccess('settings', 'read')
  all() {
    return this.settings.all(false);
  }

  @Put('admin/settings/:key')
  @AdminAccess('settings', 'write')
  @HttpCode(200)
  set(
    @Param('key', { schema: z.string().max(100) }) key: string,
    @Body({ schema: z.object({ value: z.unknown() }) }) body: { value: unknown },
    @CurrentUser() user: AuthUser,
  ) {
    return this.settings.set(key, body.value, user.id);
  }
}
