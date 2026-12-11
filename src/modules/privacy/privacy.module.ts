import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUES } from '../../common/queue/queue.module.js';
import { PrivacyProcessor } from './privacy.processor.js';
import { PrivacyRegistry } from './privacy.registry.js';
import { PrivacyService } from './privacy.service.js';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QUEUES.privacy })],
  providers: [PrivacyRegistry, PrivacyService, PrivacyProcessor],
  exports: [PrivacyRegistry, PrivacyService],
})
export class PrivacyModule {}
