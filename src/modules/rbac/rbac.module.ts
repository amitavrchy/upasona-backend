import { Global, Module } from '@nestjs/common';
import { AdminPolicy } from './admin.policy.js';
import { PermissionsService } from './permissions.service.js';
import { RbacController } from './rbac.controller.js';

// Global: AdminPolicy guards admin routes in every feature module.
@Global()
@Module({
  controllers: [RbacController],
  providers: [PermissionsService, AdminPolicy],
  exports: [PermissionsService, AdminPolicy],
})
export class RbacModule {}
