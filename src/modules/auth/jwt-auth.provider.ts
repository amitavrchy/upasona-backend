import { Injectable } from '@nestjs/common';
import { AuthenticationRegistry, JwtBearerProvider, type JwtClaims } from '@nestjs/authentication';
import { UsersRepository } from '../users/users.repository.js';
import type { AuthUser } from '../users/user.types.js';
import { currentTenant } from '../../common/tenancy/tenant-context.js';
import { roleOn } from '../tenants/tenants.schema.js';

@Injectable()
export class JwtAuth extends JwtBearerProvider<AuthUser> {
  constructor(
    private readonly users: UsersRepository,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerProvider(this);
  }

  protected async validate(claims: JwtClaims) {
    if (!claims.sub) return null;
    const { code, tenant } = currentTenant();
    const tokenTenant = typeof claims.tn === 'string' ? claims.tn : null;
    if (tokenTenant === code) {
      const user = await this.users.findAuthUser(claims.sub);
      // A staff role the tenant has switched off makes its holder a plain user there.
      if (user && tenant && user.role !== 'user' && !roleOn(tenant, user.role)) return { ...user, role: 'user' as const };
      return user;
    }
    // Main-app staff may work inside a tenant (the admin panel's organisation switcher).
    if (tokenTenant === null && tenant) return this.users.bridgePlatformStaff(claims.sub);
    return null;
  }
}
