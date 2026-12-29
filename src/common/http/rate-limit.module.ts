import { Inject, Injectable, Module, type MiddlewareConsumer, type NestMiddleware, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule, type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import { REDIS } from '../redis/redis.module.js';
import { createClientIpResolver, type ClientIpResolver, type IpRequest } from './client-ip.js';

export const CLIENT_IP_RESOLVER = Symbol('CLIENT_IP_RESOLVER');

const SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
local blocked = redis.call('PTTL', KEYS[2])
if blocked <= 0 and hits > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], 1, 'PX', ARGV[3])
  blocked = tonumber(ARGV[3])
end
return {hits, ttl, blocked}`;

/** Shared counters so the limit holds across every API instance. */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string) {
    const base = `throttle:${throttlerName}:${key}`;
    const [hits, ttlMs, blockedMs] = (await this.redis.eval(SCRIPT, 2, `${base}:hits`, `${base}:block`, ttl, limit, blockDuration || ttl)) as [
      number,
      number,
      number,
    ];
    return {
      totalHits: hits,
      timeToExpire: Math.max(0, Math.ceil(ttlMs / 1000)),
      isBlocked: blockedMs > 0,
      timeToBlockExpire: Math.max(0, Math.ceil(blockedMs / 1000)),
    };
  }
}

/** Sets `req.clientIp` once per request so the throttler and the audit log agree on the visitor. */
@Injectable()
export class ClientIpMiddleware implements NestMiddleware {
  constructor(@Inject(CLIENT_IP_RESOLVER) private readonly resolver: ClientIpResolver) {}

  use(req: IpRequest, _res: unknown, next: () => void) {
    req.clientIp = this.resolver.resolve(req);
    next();
  }
}

type TrackedRequest = IpRequest & { user?: { id: string } };

/** Limits count per signed-in user, else per real client IP (see client-ip.ts). */
export function rateLimitOptions(opts: {
  limit: number;
  storage?: ThrottlerStorage;
  resolver: ClientIpResolver;
  skip?: boolean;
}): Extract<ThrottlerModuleOptions, { throttlers: unknown }> {
  return {
    throttlers: [{ ttl: 60_000, limit: opts.limit }],
    storage: opts.storage,
    getTracker: (r: Record<string, unknown>) => {
      const req = r as unknown as TrackedRequest;
      return req.user ? `user:${req.user.id}` : `ip:${req.clientIp ?? opts.resolver.resolve(req)}`;
    },
    skipIf: () => !!opts.skip,
  };
}

const clientIpProvider = {
  provide: CLIENT_IP_RESOLVER,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>) => createClientIpResolver(config.get('TRUSTED_PROXIES')),
};

// Imported after AuthenticationModule so request.user is set: limits count per user, else per IP.
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, REDIS],
      useFactory: (config: ConfigService<Env, true>, redis: Redis) =>
        rateLimitOptions({
          limit: config.get('THROTTLE_LIMIT'),
          storage: new RedisThrottlerStorage(redis),
          resolver: createClientIpResolver(config.get('TRUSTED_PROXIES')),
          skip: config.get('NODE_ENV') === 'test',
        }),
    }),
  ],
  providers: [clientIpProvider, ClientIpMiddleware, { provide: APP_GUARD, useClass: ThrottlerGuard }],
  exports: [CLIENT_IP_RESOLVER],
})
export class RateLimitModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ClientIpMiddleware).forRoutes('*');
  }
}
