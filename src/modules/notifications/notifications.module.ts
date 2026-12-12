import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { createAdminCrudController } from '../../common/content/admin-crud.factory.js';
import { QUEUES } from '../../common/queue/queue.module.js';
import { notificationCampaigns } from '../../db/core.schema.js';
import { CampaignsService } from './campaigns.service.js';
import { FcmSender } from './fcm.sender.js';
import { CampaignActionsController, NotificationLogController, NotificationsController } from './notifications.controller.js';
import { NotificationsProcessor } from './notifications.processor.js';
import { NotificationsService } from './notifications.service.js';
import { campaignSchema } from './notifications.schemas.js';

const CampaignsAdmin = createAdminCrudController({
  path: 'notifications/campaigns',
  module: 'notifications',
  entityType: 'notification_campaign',
  table: notificationCampaigns,
  create: campaignSchema,
  update: campaignSchema.partial(),
  labelField: 'name',
  searchColumns: () => [notificationCampaigns.name],
});

// Global: every feature sends notifications through NotificationsService.
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.notifications })],
  controllers: [NotificationsController, CampaignActionsController, NotificationLogController, CampaignsAdmin],
  providers: [FcmSender, NotificationsService, CampaignsService, NotificationsProcessor],
  exports: [NotificationsService, BullModule],
})
export class NotificationsModule {}
