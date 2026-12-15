import { ForbiddenException, Injectable, NotFoundException, type NestMiddleware } from '@nestjs/common';
import { contextFor, MAIN, runInTenant, TENANT_CODE } from '../../common/tenancy/tenant-context.js';
import { TenantDirectory } from '../../common/tenancy/tenant-directory.js';
import { featureOfPath } from '../../common/tenancy/tenant-routes.js';
import { featureOn } from './tenants.schema.js';

type Req = { headers: Record<string, string | string[] | undefined>; query?: Record<string, unknown>; originalUrl: string; url: string };

/** The tenant a request names: the X-Tenant header (apps), or ?tenant= (links, payment callbacks). */
export function tenantCodeOf(req: Req): string | null {
  const header = req.headers['x-tenant'];
  const fromHeader = Array.isArray(header) ? header[0] : header;
  const fromQuery = typeof req.query?.tenant === 'string' ? req.query.tenant : undefined;
  const code = (fromHeader ?? fromQuery ?? '').trim().toLowerCase();
  return code || null;
}

/**
 * Runs the rest of the request inside its tenant (or the main app). Unknown tenants answer 404,
 * suspended ones 403 (except GET /tenant, so the app can say why), and a feature the tenant has
 * turned off answers 404 on its public routes.
 */
@Injectable()
export class TenantMiddleware implements NestMiddleware {
  constructor(private readonly directory: TenantDirectory) {}

  async use(req: Req, _res: unknown, next: () => void) {
    const code = tenantCodeOf(req);
    if (!code) return runInTenant(MAIN, next);
    const tenant = TENANT_CODE.test(code) ? await this.directory.byCode(code) : null;
    if (!tenant || tenant.status === 'provisioning') throw new NotFoundException({ message: 'No organisation with this code', errorCode: 'tenant_unknown' });
    const path = (req.originalUrl || req.url).split('?')[0];
    if (tenant.status === 'suspended' && path !== '/tenant') {
      throw new ForbiddenException({ message: 'This organisation’s app is paused', errorCode: 'tenant_suspended' });
    }
    const feature = featureOfPath(path);
    if (feature && !featureOn(tenant, feature)) throw new NotFoundException({ message: 'This feature is turned off', errorCode: 'feature_off' });
    return runInTenant(contextFor(tenant), next);
  }
}
