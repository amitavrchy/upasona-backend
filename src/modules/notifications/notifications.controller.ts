import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { and, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { devices, notificationLog, notificationPrefs } from '../../db/core.schema.js';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { CampaignsService } from './campaigns.service.js';
import { NotificationsService } from './notifications.service.js';
import { deviceSchema, prefsSchema, segmentSchema } from './notifications.schemas.js';

@ApiTags('notifications')
@ApiBearerAuth()
@Can.Anyone()
@Controller('notifications')
export class NotificationsController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly notifications: NotificationsService,
    private readonly events: EventEmitter2,
  ) {}

  /** Register or refresh this device's FCM token. A token moves to the signed-in user. */
  @Post('devices')
  @HttpCode(200)
  async registerDevice(@Body({ schema: deviceSchema }) body: z.infer<typeof deviceSchema>, @CurrentUser() user: AuthUser) {
    const [row] = await this.db
      .insert(devices)
      .values({ ...body, userId: user.id })
      .onConflictDoUpdate({
        target: devices.fcmToken,
        set: { userId: user.id, platform: body.platform, appVersion: body.appVersion, locale: body.locale, timezone: body.timezone, lastSeenAt: new Date() },
      })
      .returning({ id: devices.id });
    return row;
  }

  @Delete('devices/:token')
  @HttpCode(204)
  async removeDevice(@Param('token', { schema: z.string().max(4096) }) token: string, @CurrentUser() user: AuthUser) {
    await this.db.delete(devices).where(and(eq(devices.fcmToken, token), eq(devices.userId, user.id)));
  }

  /** Notification preferences center. */
  @Get('prefs')
  prefs(@CurrentUser() user: AuthUser) {
    return this.notifications.prefs(user.id);
  }

  @Put('prefs')
  async setPrefs(@Body({ schema: prefsSchema }) body: z.infer<typeof prefsSchema>, @CurrentUser() user: AuthUser) {
    const current = await this.notifications.prefs(user.id);
    const [row] = await this.db
      .update(notificationPrefs)
      .set({ ...body, categories: { ...current.categories, ...body.categories }, updatedAt: new Date() })
      .where(eq(notificationPrefs.userId, user.id))
      .returning();
    // Features with user-timed pushes (daily mantra) re-plan on this.
    this.events.emit('notification-prefs.updated', { userId: user.id });
    return row;
  }

  /** Recent notifications (in-app inbox). */
  @Get('inbox')
  inbox(@CurrentUser() user: AuthUser, @Query({ schema: z.object({ before: z.coerce.date().optional() }) }) q: { before?: Date }) {
    return this.db
      .select({
        id: notificationLog.id,
        category: notificationLog.category,
        title: notificationLog.title,
        body: notificationLog.body,
        openedAt: notificationLog.openedAt,
        createdAt: notificationLog.createdAt,
      })
      .from(notificationLog)
      .where(and(eq(notificationLog.userId, user.id), eq(notificationLog.status, 'sent'), q.before ? lt(notificationLog.createdAt, q.before) : undefined))
      .orderBy(desc(notificationLog.createdAt))
      .limit(50);
  }

  @Post(':id/opened')
  @HttpCode(204)
  async opened(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser) {
    await this.notifications.markOpened(user.id, id);
  }
}

@ApiTags('admin:notifications')
@Controller('admin/notifications/campaigns')
export class CampaignActionsController {
  constructor(private readonly campaigns: CampaignsService) {}

  @Post('estimate')
  @AdminAccess('notifications', 'read')
  @HttpCode(200)
  estimate(@Body({ schema: segmentSchema }) segment: z.infer<typeof segmentSchema>) {
    return this.campaigns.estimate(segment);
  }

  @Post(':id/schedule')
  @AdminAccess('notifications', 'publish')
  @HttpCode(200)
  schedule(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: z.object({ scheduledAt: z.coerce.date().nullable().optional() }) }) body: { scheduledAt?: Date | null },
  ) {
    return this.campaigns.schedule(id, body.scheduledAt ?? null);
  }

  @Post(':id/cancel')
  @AdminAccess('notifications', 'publish')
  @HttpCode(200)
  cancel(@Param('id', { schema: uuidParam }) id: string) {
    return this.campaigns.cancel(id);
  }

  @Get(':id/stats')
  @AdminAccess('notifications', 'read')
  stats(@Param('id', { schema: uuidParam }) id: string) {
    return this.campaigns.stats(id);
  }
}

const logQuery = z.object({
  campaignId: z.uuid().optional(),
  status: z.enum(['sent', 'failed', 'skipped', 'logged']).optional(),
  category: z.string().max(40).optional(),
  userId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

@ApiTags('admin:notifications')
@Controller('admin/notifications/log')
export class NotificationLogController {
  constructor(private readonly campaigns: CampaignsService) {}

  /** Delivery log across campaigns and system notifications (newest first, cursor paginated). */
  @Get()
  @AdminAccess('notifications', 'read')
  list(@Query({ schema: logQuery }) q: z.infer<typeof logQuery>) {
    return this.campaigns.deliveries(q);
  }
}
