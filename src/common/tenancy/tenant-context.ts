import { AsyncLocalStorage } from 'node:async_hooks';
import type { Tenant } from '../../modules/tenants/tenants.schema.js';

/**
 * Which organisation a piece of work runs for. The main app is `MAIN` (code null, the public
 * schema); a tenant has its own PostgreSQL schema holding every table, so its data never mixes
 * with the main app's or another tenant's. Requests, queued jobs and scheduled tasks each run
 * inside one context; the database and Redis handles follow it.
 */
export interface TenantContext {
  code: string | null;
  schema: string | null;
  tenant: Tenant | null;
}

export const MAIN: TenantContext = Object.freeze({ code: null, schema: null, tenant: null });

const storage = new AsyncLocalStorage<TenantContext>();

export const currentTenant = (): TenantContext => storage.getStore() ?? MAIN;

export const runInTenant = <T>(ctx: TenantContext, fn: () => T): T => storage.run(ctx, fn);

export const contextFor = (tenant: Tenant): TenantContext => ({ code: tenant.code, schema: tenant.schemaName, tenant });

/** Tenant codes: lowercase letters, digits and dashes, starting with a letter. */
export const TENANT_CODE = /^[a-z][a-z0-9-]{2,29}$/;

export const schemaFor = (code: string) => {
  if (!TENANT_CODE.test(code)) throw new Error(`Invalid tenant code ${code}`);
  return `t_${code.replaceAll('-', '_')}`;
};

/** Links back to the API (payment callbacks, receipts) carry ?tenant= so they land in the right tenant. */
export const withTenantQuery = (url: string) => {
  const code = currentTenant().code;
  return code ? `${url}${url.includes('?') ? '&' : '?'}tenant=${code}` : url;
};

/** Queue jobs remember the tenant they were added for, so the worker runs them in it. */
export const TENANT_JOB_KEY = '__tenant';
export const withTenant = <T extends object>(data: T): T & { [TENANT_JOB_KEY]?: string } => {
  const code = currentTenant().code;
  return code ? { ...data, [TENANT_JOB_KEY]: code } : data;
};
/** Job ids are global to a queue: prefix them so two tenants' jobs never collide. */
export const tenantJobId = (id: string) => {
  const code = currentTenant().code;
  return code ? `t-${code}-${id}` : id;
};
