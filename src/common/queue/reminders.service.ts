import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { QUEUES } from './queue.module.js';
import { TenantJobs } from '../tenancy/tenant-directory.js';
import { tenantJobId, withTenant } from '../tenancy/tenant-context.js';

type Handler = (data: Record<string, unknown> & { fireAt: string }) => Promise<unknown>;

/**
 * Per-user reminders at an exact time (upasona backup push, pre-reminder, missed nudge,
 * daily mantra, study and event reminders) as delayed BullMQ jobs. The job id includes the
 * fire time, so planning twice is harmless; a handler re-checks the current state before
 * sending, so a changed setting simply makes the stale job a no-op.
 */
@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);
  private readonly handlers = new Map<string, Handler>();

  constructor(
    @InjectQueue(QUEUES.reminders) private readonly queue: Queue,
    private readonly jobs: TenantJobs,
  ) {}

  register<T extends Record<string, unknown>>(kind: string, handler: (data: T & { fireAt: string }) => Promise<unknown>) {
    this.handlers.set(kind, handler as Handler);
  }

  /** Queue a reminder unless its time has passed. Returns whether it was queued. */
  async schedule(kind: string, key: string, fireAt: Date, data: Record<string, unknown>): Promise<boolean> {
    const delay = fireAt.getTime() - Date.now();
    if (delay < -60_000) return false;
    const jobId = tenantJobId(`${kind}-${key}-${fireAt.getTime()}`).replaceAll(':', '_');
    await this.queue.add(kind, withTenant({ ...data, fireAt: fireAt.toISOString() }), { jobId, delay: Math.max(0, delay) });
    return true;
  }

  async dispatch(kind: string, data: Record<string, unknown>) {
    const handler = this.handlers.get(kind);
    if (!handler) return this.logger.warn(`No reminder handler for ${kind}`);
    return this.jobs.run(data, () => handler(data as Record<string, unknown> & { fireAt: string }));
  }
}

@Processor(QUEUES.reminders, { concurrency: 10 })
export class RemindersProcessor extends WorkerHost {
  constructor(private readonly reminders: RemindersService) {
    super();
  }
  process(job: Job) {
    return this.reminders.dispatch(job.name, job.data as Record<string, unknown>);
  }
}
