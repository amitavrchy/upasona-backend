import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { DbRouter } from './db-router.js';
import { TenantDirectory, TenantJobs } from './tenant-directory.js';

class DbRouterCloser implements OnApplicationShutdown {
  constructor(@Inject(DbRouter) private readonly router: DbRouter) {}
  async onApplicationShutdown() {
    await this.router.close();
  }
}

/** The database router every module's injected database goes through (see DbRouter), and tenant lookups. */
@Global()
@Module({
  providers: [
    {
      provide: DbRouter,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => new DbRouter(config.get('DATABASE_URL'), config.get('DATABASE_POOL_MAX'), config.get('TENANT_POOL_MAX')),
    },
    DbRouterCloser,
    TenantDirectory,
    TenantJobs,
  ],
  exports: [DbRouter, TenantDirectory, TenantJobs],
})
export class TenancyCoreModule {}
