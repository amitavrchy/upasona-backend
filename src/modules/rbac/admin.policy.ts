import { Policy } from '@nestjs/authorization';
import type { AdminAction, AdminModule } from '../../db/core.schema.js';
import type { AuthUser } from '../users/user.types.js';
import { PermissionsService } from './permissions.service.js';

@Policy()
export class AdminPolicy {
  constructor(private readonly permissions: PermissionsService) {}

  /** Route ability: may this staff member perform `action` in `module`? */
  async access(user: AuthUser | null, module: AdminModule, action: AdminAction) {
    if (!user) return false;
    return this.permissions.can(user.role, module, action);
  }

  /** Any staff role at all (admin panel shell, own permissions). */
  staff(user: AuthUser | null) {
    return !!user && user.role !== 'user';
  }
}
