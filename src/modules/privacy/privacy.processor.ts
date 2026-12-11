import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { QUEUES } from '../../common/queue/queue.module.js';
import { PrivacyService } from './privacy.service.js';

@Processor(QUEUES.privacy)
export class PrivacyProcessor extends WorkerHost {
  constructor(private readonly privacy: PrivacyService) {
    super();
  }
  async process(job: Job<{ exportId: string }>) {
    if (job.name === 'export') await this.privacy.buildExport(job.data.exportId);
  }
}
