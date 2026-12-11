import { Global, Module } from '@nestjs/common';
import { ContentRegistry } from './content.registry.js';
import { ContentService } from './content.service.js';

// Global: every feature's admin controllers build on it (like a database module).
@Global()
@Module({ providers: [ContentService, ContentRegistry], exports: [ContentService, ContentRegistry] })
export class ContentModule {}
