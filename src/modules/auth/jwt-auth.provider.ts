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
    // A token works only where it was issued: no main-app account, staff or not, reaches a
    // tenant's data, and no tenant's account reaches another's or the main app's.
    return null;
  }
}
