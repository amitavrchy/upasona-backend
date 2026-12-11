import { Global, Module } from '@nestjs/common';
import { SyncController } from './sync.controller.js';
import { SyncRegistry } from './sync.registry.js';
import { SyncService } from './sync.service.js';

@Global()
@Module({ controllers: [SyncController], providers: [SyncRegistry, SyncService], exports: [SyncRegistry, SyncService] })
export class SyncModule {}
