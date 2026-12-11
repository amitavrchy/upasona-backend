import { Global, Module } from '@nestjs/common';
import { ContentAdminController } from './content-admin.controller.js';
import { ContentRegistry } from './content.registry.js';
import { ContentService } from './content.service.js';

// Global: every feature's admin controllers build on it (like a database module).
@Global()
@Module({ controllers: [ContentAdminController], providers: [ContentService, ContentRegistry], exports: [ContentService, ContentRegistry] })
export class ContentModule {}
