import { Global, Module, type OnModuleInit } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ContentService } from '../content/content.service.js';
import { QUEUES } from './queue.module.js';
import { RemindersProcessor, RemindersService } from './reminders.service.js';
import { SchedulerProcessor, SchedulerService } from './scheduler.service.js';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.scheduler }, { name: QUEUES.reminders })],
  providers: [SchedulerService, SchedulerProcessor, RemindersService, RemindersProcessor],
  exports: [SchedulerService, RemindersService],
})
export class SchedulerModule implements OnModuleInit {
  constructor(
    private readonly scheduler: SchedulerService,
    private readonly content: ContentService,
  ) {}

  onModuleInit() {
    // Scheduled publishing for every workflow table.
    this.scheduler.register({ name: 'content.publish-due', every: 60_000, handler: () => this.content.publishDue() });
  }
}
