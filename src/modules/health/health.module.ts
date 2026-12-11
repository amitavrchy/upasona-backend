import { Controller, Get, Inject, Injectable, Module } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { SkipThrottle } from '@nestjs/throttler';
import { HealthCheck, HealthCheckService, HealthIndicatorService, TerminusModule } from '@nestjs/terminus';
import { ApiExcludeController } from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../db/database.js';
import { REDIS } from '../../common/redis/redis.module.js';

@Injectable()
class DependencyHealth {
  constructor(
    private readonly indicators: HealthIndicatorService,
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  database() {
    return this.indicators.check('database').attempt(async () => {
      await this.db.execute(sql`select 1`);
    }).withTimeout('2s');
  }
  cache() {
    return this.indicators.check('redis').attempt(async () => {
      await this.redis.ping();
    }).withTimeout('2s');
  }
}

@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller()
class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly deps: DependencyHealth,
  ) {}

  @Get('health')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([() => this.deps.database(), () => this.deps.cache()]);
  }
}

@Module({
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 2000 })],
  controllers: [HealthController],
  providers: [DependencyHealth],
})
export class HealthModule {}
