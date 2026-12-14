import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.js';
import { currentTenant } from '../tenancy/tenant-context.js';

export const REDIS = Symbol('REDIS');

/** Small JSON cache over Redis, with get-or-load. */
@Injectable()
export class RedisCache {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async get<T>(key: string): Promise<T | undefined> {
    const raw = await this.redis.get(key);
    return raw === null ? undefined : (JSON.parse(raw) as T);
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async wrap<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
    const hit = await this.get<T>(key);
    if (hit !== undefined) return hit;
    const value = await load();
    await this.set(key, value, ttlSeconds);
    return value;
  }

  async del(...keys: string[]): Promise<void> {
    if (keys.length) await this.redis.del(...keys);
  }

  /** Delete every key with this prefix (SCAN, never KEYS). */
  async delPrefix(prefix: string): Promise<void> {
    // A tenant connection prefixes keys it's given, but SCAN neither applies nor strips the prefix.
    const own = this.redis.options.keyPrefix ?? '';
    let cursor = '0';
    do {
      const [next, keys] = await this.redis.scan(cursor, 'MATCH', `${own}${prefix}*`, 'COUNT', 200);
      cursor = next;
      if (keys.length) await this.redis.del(...keys.map((k) => k.slice(own.length)));
    } while (cursor !== '0');
  }
}

/**
 * The main connection, plus one per tenant whose keys all start with `t:<code>:` (made on first
 * use). `proxy` is what REDIS injects: caches, leaderboards, DAU counts and rate limits of a
 * tenant never mix with another's.
 */
export class RedisRouter {
  private readonly tenants = new Map<string, Redis>();
  readonly proxy: Redis;

  constructor(
    private readonly url: string,
    readonly main: Redis,
  ) {
    this.proxy = new Proxy({} as Redis, {
      get: (_target, prop) => {
        const r = this.current();
        const value: unknown = Reflect.get(r, prop, r);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(r) : value;
      },
    });
  }

  current(): Redis {
    const code = currentTenant().code;
    if (!code) return this.main;
    let r = this.tenants.get(code);
    if (!r) {
      r = new Redis(this.url, { maxRetriesPerRequest: null, keyPrefix: `t:${code}:` });
      r.on('error', () => undefined);
      this.tenants.set(code, r);
    }
    return r;
  }

  async close() {
    await Promise.all([this.main, ...this.tenants.values()].map((r) => r.quit().catch(() => undefined)));
  }
}

@Injectable()
class RedisCloser implements OnApplicationShutdown {
  constructor(private readonly router: RedisRouter) {}
  async onApplicationShutdown() {
    await this.router.close();
  }
}

// Global on purpose: one connection pool shared by cache, throttler, leaderboards and rate limits.
@Global()
@Module({
  providers: [
    {
      provide: RedisRouter,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        new RedisRouter(config.get('REDIS_URL'), new Redis(config.get('REDIS_URL'), { maxRetriesPerRequest: null, lazyConnect: false })),
    },
    { provide: REDIS, inject: [RedisRouter], useFactory: (router: RedisRouter) => router.proxy },
    RedisCache,
    RedisCloser,
  ],
  exports: [REDIS, RedisCache, RedisRouter],
})
export class RedisModule {}
