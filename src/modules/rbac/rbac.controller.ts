import { currentTenant } from '../../common/tenancy/tenant-context.js';
import { Body, Controller, Get, HttpCode, Param, Put } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ADMIN_ACTIONS, ADMIN_MODULES, userRole } from '../../db/core.schema.js';
import type { AuthUser } from '../users/user.types.js';
import { AdminAccess } from './admin-access.decorator.js';
import { AdminPolicy } from './admin.policy.js';
import { PermissionsService } from './permissions.service.js';

const roleParam = z.enum(userRole.enumValues).exclude(['user', 'super_admin']);
const roleModuleBody = z.object({ actions: z.array(z.enum(ADMIN_ACTIONS)) });

@ApiTags('admin:roles')
@ApiBearerAuth()
@Controller('admin/rbac')
export class RbacController {
  constructor(private readonly permissions: PermissionsService) {}

  /** The signed-in staff member's own permissions (drives the admin panel menu). */
  @Get('me')
  @Can(AdminPolicy, 'staff')
  async me(@CurrentUser() user: AuthUser) {
    const permissions = { ...(await this.permissions.forUser(user)) };
    const { tenant } = currentTenant();
    if (tenant) {
      // Same rules as AdminPolicy, so the console only shows what will work here.
      delete permissions.tenants;
      if (tenant.features.messaging === false || (user.role === 'moderator' && tenant.messaging.moderators === false)) delete permissions.messaging;
    }
    return {
      role: user.role,
      /** The one division this staff member works in; null = central. */
      division: user.scopeRegionId ? await this.permissions.division(user.scopeRegionId) : null,
      permissions,
      tenant: tenant ? { code: tenant.code, name: tenant.name, appName: tenant.branding.appName, primaryColor: tenant.branding.primaryColor ?? null, status: tenant.status } : null,
    };
  }

  @Get('matrix')
  @AdminAccess('roles', 'read')
  async matrix() {
    return { modules: ADMIN_MODULES, actions: ADMIN_ACTIONS, matrix: await this.permissions.matrix() };
  }

  @Put('matrix/:role/:module')
  @AdminAccess('roles', 'write')
  @HttpCode(200)
  async set(
    @Param('role', { schema: roleParam }) role: z.infer<typeof roleParam>,
    @Param('module', { schema: z.enum(ADMIN_MODULES) }) module: (typeof ADMIN_MODULES)[number],
    @Body({ schema: roleModuleBody }) body: z.infer<typeof roleModuleBody>,
  ) {
    await this.permissions.setRoleModule(role, module, body.actions);
    return { role, module, actions: body.actions };
  }
}
