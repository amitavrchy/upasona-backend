import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Database } from '../../db/database.js';
import { currentTenant } from './tenant-context.js';

/**
 * One connection pool for the main app and a small lazily-made pool per tenant schema whose
 * connections start with `search_path = <tenant schema>, public` (public only for the shared
 * extensions: vector, pg_trgm, earthdistance). `proxy` is what services get injected: every
 * call goes to the database of the context it runs in, so module code stays unchanged.
 */
export class DbRouter {
  readonly main: Database;
  readonly mainPool: pg.Pool;
  private readonly tenants = new Map<string, { db: Database; pool: pg.Pool }>();
  readonly proxy: Database;

  constructor(
    private readonly url: string,
    max: number,
    private readonly tenantMax: number,
  ) {
    this.mainPool = new pg.Pool({ connectionString: url, max });
    this.main = drizzle({ client: this.mainPool });
    this.proxy = new Proxy({} as Database, {
      get: (_target, prop) => {
        const db = this.current();
        const value: unknown = Reflect.get(db, prop, db);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(db) : value;
      },
      has: (_target, prop) => Reflect.has(this.current(), prop),
    });
  }

  current(): Database {
    const schema = currentTenant().schema;
    return schema ? this.forSchema(schema) : this.main;
  }

  forSchema(schema: string): Database {
    let hit = this.tenants.get(schema);
    if (!hit) {
      if (!/^t_[a-z0-9_]+$/.test(schema)) throw new Error(`Invalid tenant schema ${schema}`);
      const pool = new pg.Pool({ connectionString: this.url, max: this.tenantMax, idleTimeoutMillis: 60_000, options: `-c search_path=${schema},public` });
      pool.on('error', () => undefined);
      hit = { db: drizzle({ client: pool }), pool };
      this.tenants.set(schema, hit);
    }
    return hit.db;
  }

  async forget(schema: string) {
    const hit = this.tenants.get(schema);
    this.tenants.delete(schema);
    await hit?.pool.end().catch(() => undefined);
  }

  async close() {
    await Promise.all([...this.tenants.values()].map((t) => t.pool.end().catch(() => undefined)));
    this.tenants.clear();
    await this.mainPool.end().catch(() => undefined);
  }
}
