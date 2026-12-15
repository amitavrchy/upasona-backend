import { Policy } from '@nestjs/authorization';
import type { AdminAction, AdminModule } from '../../db/core.schema.js';
import type { AuthUser } from '../users/user.types.js';
import { PermissionsService } from './permissions.service.js';
import { currentTenant } from '../../common/tenancy/tenant-context.js';

@Policy()
export class AdminPolicy {
  constructor(private readonly permissions: PermissionsService) {}

  /** Route ability: may this staff member perform `action` in `module`? */
  async access(user: AuthUser | null, module: AdminModule, action: AdminAction) {
    if (!user) return false;
    const { tenant } = currentTenant();
    if (tenant) {
      // Organisations are managed from the main app only.
      if (module === 'tenants') return false;
      if (module === 'messaging' && user.role === 'moderator' && tenant.messaging.moderators === false) return false;
    }
    return this.permissions.can(user.role, module, action);
  }

  /** Any staff role at all (admin panel shell, own permissions). */
  staff(user: AuthUser | null) {
    return !!user && user.role !== 'user';
  }
}
