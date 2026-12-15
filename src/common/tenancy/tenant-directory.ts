import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { tenants, type Tenant } from '../../modules/tenants/tenants.schema.js';
import { DbRouter } from './db-router.js';
import { contextFor, MAIN, runInTenant, TENANT_JOB_KEY } from './tenant-context.js';

/**
 * Looks tenants up in the main database (always the public/platform schemas, whatever context
 * the caller is in), with a short in-process cache: every tenant request needs its row.
 */
@Injectable()
export class TenantDirectory {
  private readonly cache = new Map<string, { tenant: Tenant | null; at: number }>();
  private static readonly TTL_MS = 15_000;

  constructor(private readonly router: DbRouter) {}

  async byCode(code: string): Promise<Tenant | null> {
    const hit = this.cache.get(code);
    if (hit && Date.now() - hit.at < TenantDirectory.TTL_MS) return hit.tenant;
    const [tenant] = await this.router.main.select().from(tenants).where(eq(tenants.code, code));
    this.cache.set(code, { tenant: tenant ?? null, at: Date.now() });
    return tenant ?? null;
  }

  active(): Promise<Tenant[]> {
    return this.router.main.select().from(tenants).where(eq(tenants.status, 'active')).orderBy(tenants.code);
  }

  /** Drop a cached row after the tenant changed. */
  forget(code: string) {
    this.cache.delete(code);
  }
}

/** Runs queued jobs and scheduled tasks inside the right tenant. */
@Injectable()
export class TenantJobs {
  private readonly logger = new Logger(TenantJobs.name);

  constructor(private readonly directory: TenantDirectory) {}

  /** A queued job: in the tenant it was added for (or the main app). A job of a removed or suspended tenant is dropped. */
  async run<T>(data: Record<string, unknown> | undefined, fn: () => Promise<T> | T): Promise<T | null> {
    const code = data?.[TENANT_JOB_KEY];
    if (typeof code !== 'string') return runInTenant(MAIN, fn);
    const tenant = await this.directory.byCode(code);
    if (tenant?.status !== 'active') {
      this.logger.warn(`Dropping a job for tenant ${code} (${tenant?.status ?? 'missing'})`);
      return null;
    }
    return runInTenant(contextFor(tenant), fn);
  }

  /** A recurring task: once for the main app, then once per active tenant; one tenant failing doesn't stop the rest. */
  async everywhere(name: string, fn: () => Promise<unknown>) {
    const mainResult = await runInTenant(MAIN, fn);
    let tenantsList: Tenant[] = [];
    try {
      tenantsList = await this.directory.active();
    } catch (error) {
      // Before the platform migration has run there are no tenants to visit.
      this.logger.warn(`Could not list tenants for ${name}: ${(error as Error).message}`);
    }
    for (const t of tenantsList) {
      try {
        await runInTenant(contextFor(t), fn);
      } catch (error) {
        this.logger.error(`${name} failed for tenant ${t.code}`, (error as Error).stack);
      }
    }
    return mainResult;
  }
}
