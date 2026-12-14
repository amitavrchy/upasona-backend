import { Body, Controller, Get, HttpCode, Module, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@nestjs/authentication';
import { z } from 'zod';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { MembershipModule } from '../membership/membership.module.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { MESSAGE_CHANNELS, messageTemplates } from './messaging.schema.js';
import { AUDIENCES, MessagingService } from './messaging.service.js';

const templateBase = z.object({
  name: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  channel: z.enum(['any', ...MESSAGE_CHANNELS]).default('any'),
  active: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

const TemplatesAdmin = createAdminCrudController({
  path: 'messaging/templates',
  module: 'messaging',
  entityType: 'message_template',
  table: messageTemplates,
  create: templateBase,
  update: templateBase.partial(),
  labelField: 'name',
  searchColumns: () => [messageTemplates.name, messageTemplates.body],
  orderColumn: () => messageTemplates.sortOrder,
});

const recipientsQuery = z.object({
  audience: z.enum(AUDIENCES).default('all'),
  tierId: z.uuid().optional(),
  userId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

const logBody = z.object({
  channel: z.enum(MESSAGE_CHANNELS),
  templateId: z.uuid().optional(),
  entries: z
    .array(z.object({ userId: z.uuid().optional(), phone: z.string().trim().min(3).max(40), body: z.string().min(1).max(4000) }))
    .min(1)
    .max(1000),
});

const logsQuery = z.object({
  userId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Messaging people through the staff member's own phone: no SMS gateway or WhatsApp API. The
 * app opens `sms:` or `wa.me` with the number and text filled in and the person presses send.
 */
@ApiTags('admin: messaging')
@Controller('admin/messaging')
export class MessagingAdminController {
  constructor(private readonly messaging: MessagingService) {}

  @Get('settings')
  @AdminAccess('messaging', 'read')
  settings() {
    return this.messaging.settings();
  }

  @Get('templates/active')
  @AdminAccess('messaging', 'read')
  templates() {
    return this.messaging.templates();
  }

  @Get('recipients')
  @AdminAccess('messaging', 'read')
  recipients(@Query({ schema: recipientsQuery }) q: z.infer<typeof recipientsQuery>) {
    return this.messaging.recipients(q);
  }

  @Post('log')
  @HttpCode(201)
  @AdminAccess('messaging', 'write')
  log(@CurrentUser() user: AuthUser, @Body({ schema: logBody }) b: z.infer<typeof logBody>) {
    return this.messaging.log(user.id, b);
  }

  @Get('log')
  @AdminAccess('messaging', 'read')
  logs(@Query({ schema: logsQuery }) q: z.infer<typeof logsQuery>) {
    return this.messaging.logs(q);
  }
}

@Module({
  imports: [MembershipModule],
  controllers: [MessagingAdminController, TemplatesAdmin],
  providers: [MessagingService],
})
export class MessagingModule {}
