import { applyDecorators } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { ApiBearerAuth } from '@nestjs/swagger';
import type { AdminAction, AdminModule } from '../../db/core.schema.js';
import { AdminPolicy } from './admin.policy.js';

/** Route guard for the admin API: the caller's role must hold `action` on `module`. */
export const AdminAccess = (module: AdminModule, action: AdminAction) =>
  applyDecorators(ApiBearerAuth(), Can(AdminPolicy, 'access', () => [module, action]));
