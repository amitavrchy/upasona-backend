import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { QUEUES } from '../../common/queue/queue.module.js';
import { PrivacyService } from './privacy.service.js';
import { TenantJobs } from '../../common/tenancy/tenant-directory.js';

@Processor(QUEUES.privacy)
export class PrivacyProcessor extends WorkerHost {
  constructor(
    private readonly privacy: PrivacyService,
    private readonly jobs: TenantJobs,
  ) {
    super();
  }
  async process(job: Job<{ exportId: string }>) {
    if (job.name === 'export') await this.jobs.run(job.data, () => this.privacy.buildExport(job.data.exportId));
  }
}
