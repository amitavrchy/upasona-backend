import { Module } from '@nestjs/common';
import { DrizzleModule } from '@nestjs/drizzle';
import { DbRouter } from '../common/tenancy/db-router.js';
import { TenancyCoreModule } from '../common/tenancy/tenancy-core.module.js';

/**
 * The injected database is DbRouter's proxy: the main app's database outside a tenant, the
 * tenant's schema inside one. DbRouter owns and closes the pools.
 */
@Module({
  imports: [
    TenancyCoreModule,
    DrizzleModule.forRootAsync({
      imports: [TenancyCoreModule],
      inject: [DbRouter],
      useFactory: (router: DbRouter) => ({ db: router.proxy, autoCloseConnection: false }),
    }),
  ],
})
export class DbModule {}
