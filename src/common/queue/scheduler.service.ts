import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { QUEUES } from './queue.module.js';
import { TenantJobs } from '../tenancy/tenant-directory.js';

type Handler = () => Promise<unknown>;
interface Task {
  name: string;
  /** Cron pattern (UTC) or a fixed interval in ms. */
  pattern?: string;
  every?: number;
  handler: Handler;
}

/**
 * Recurring jobs on BullMQ job schedulers: each runs once per tick across all instances
 * (no per-instance cron), survives restarts, and retries with the queue's backoff.
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SchedulerService.name);
  private readonly tasks = new Map<string, Task>();

  constructor(
    @InjectQueue(QUEUES.scheduler) private readonly queue: Queue,
    private readonly jobs: TenantJobs,
  ) {}

  register(task: Task) {
    this.tasks.set(task.name, task);
  }

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    for (const t of this.tasks.values()) {
      await this.queue.upsertJobScheduler(t.name, t.pattern ? { pattern: t.pattern, tz: 'UTC' } : { every: t.every! }, {
        name: t.name,
        opts: { attempts: 3, removeOnComplete: 100, removeOnFail: 500 },
      });
    }
    this.logger.log(`Scheduled ${this.tasks.size} recurring jobs`);
  }

  async run(name: string) {
    const task = this.tasks.get(name);
    if (!task) return this.logger.warn(`No task ${name}`);
    // Once for the main app, then once inside every active tenant.
    return this.jobs.everywhere(name, task.handler);
  }
}

@Processor(QUEUES.scheduler)
export class SchedulerProcessor extends WorkerHost {
  constructor(private readonly scheduler: SchedulerService) {
    super();
  }
  process(job: Job) {
    return this.scheduler.run(job.name);
  }
}
