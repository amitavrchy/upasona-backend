import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { QUEUES } from '../../common/queue/queue.module.js';
import type { NotificationCategory } from '../../db/core.schema.js';
import { CampaignsService } from './campaigns.service.js';
import { NotificationsService } from './notifications.service.js';

export type PushJob = {
  userId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  data?: Record<string, string>;
  urgent?: boolean;
  sound?: string;
};

@Processor(QUEUES.notifications, { concurrency: 5 })
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(
    private readonly campaigns: CampaignsService,
    private readonly notifications: NotificationsService,
  ) {
    super();
  }

  async process(job: Job) {
    switch (job.name) {
      case 'campaign':
        return this.campaigns.run((job.data as { campaignId: string }).campaignId);
      case 'push': {
        const d = job.data as PushJob;
        return this.notifications.sendToUser(d.userId, d);
      }
      default:
        this.logger.warn(`Unknown job ${job.name}`);
    }
  }
}
