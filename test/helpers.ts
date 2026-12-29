import { StandardSchemaValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDrizzleToken } from '@nestjs/drizzle';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { Database } from '../src/db/database.js';
import { REDIS } from '../src/common/redis/redis.module.js';
import type { Redis } from 'ioredis';
import { PermissionsService } from '../src/modules/rbac/permissions.service.js';

export interface TestContext {
  app: INestApplication<App>;
  db: Database;
  /** Every email the app sent. */
  mailbox: InMemoryMailTransport;
  http: () => ReturnType<typeof request>;
}

/**
 * The app on an empty test database. Premium gating is off unless `premium` is set (suites for a
 * feature test the feature, not who may open it; the premium suite turns it on).
 */
export async function createTestApp(opts: { premium?: boolean } = {}): Promise<TestContext> {
  const mailbox = new InMemoryMailTransport();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(MailTransport).useValue(mailbox).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({ rawBody: true });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  await app.init();
  const db = app.get<Database>(getDrizzleToken());
  await resetDb(db);
  await resetRedis(app.get<Redis>(REDIS));
  await app.get(PermissionsService).seedDefaults();
  if (!opts.premium) await db.execute(sql`insert into app_settings (key, value) values ('premium.features', '[]'::jsonb)`);
  await app.get<Redis>(REDIS).del('settings:all');
  return { app, db, mailbox, http: () => request(app.getHttpServer()) };
}

/** Empty every table except the migrations journal. */
export async function resetDb(db: Database) {
  const res = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public' and tablename not like '__drizzle%'`,
  );
  if (res.rows.length) {
    await db.execute(sql.raw(`TRUNCATE ${res.rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`));
  }
  // Standalone sequences (receipt and member numbers) are not owned by a table, so TRUNCATE leaves them.
  const seqs = await db.execute<{ sequencename: string }>(sql`select sequencename from pg_sequences where schemaname = 'public'`);
  for (const s of seqs.rows) await db.execute(sql.raw(`ALTER SEQUENCE "${s.sequencename}" RESTART`));
  // Organisations: their schemas go entirely, and the registry is emptied.
  const schemas = await db.execute<{ nspname: string }>(sql`select nspname from pg_namespace where nspname like 't\_%'`);
  for (const s of schemas.rows) await db.execute(sql.raw(`DROP SCHEMA "${s.nspname}" CASCADE`));
  await db.execute(sql`TRUNCATE platform.tenants`);
}

/** Drop app keys (caches, leaderboards, gate tokens, rate limits) from the test Redis; queue data stays. */
export async function resetRedis(redis: Redis) {
  for (const pattern of ['pub:*', 'lb:*', 'kids:*', 'chat:*', 'forum:*', 'an:*', 'throttle:*', 't:*']) {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      if (keys.length) await redis.del(...keys);
      cursor = next;
    } while (cursor !== '0');
  }
}

let counter = 0;
/** Sign up through the real OTP route (dev code 000000) and return tokens. */
export async function signUp(ctx: TestContext, overrides: { email?: string; role?: string } = {}) {
  const email = overrides.email ?? `user${++counter}-${Date.now()}@test.local`;
  await ctx.http().post('/auth/otp/request').send({ channel: 'email', destination: email }).expect(200);
  const res = await ctx.http().post('/auth/otp/verify').send({ channel: 'email', destination: email, code: '000000', name: 'Test User' }).expect(200);
  if (overrides.role) {
    await ctx.db.execute(sql`update users set role = ${overrides.role}::user_role where id = ${res.body.user.id}`);
  }
  return {
    id: res.body.user.id as string,
    email,
    accessToken: res.body.accessToken as string,
    refreshToken: res.body.refreshToken as string,
    auth: { Authorization: `Bearer ${res.body.accessToken}` },
  };
}

/** Create content through the admin API and walk it through review to published. Returns its id. */
export async function publish(ctx: TestContext, admin: { auth: Record<string, string> }, path: string, body: Record<string, unknown>) {
  const created = await ctx.http().post(path).set(admin.auth).send(body);
  if (created.status !== 201) throw new Error(`${path} create failed: ${created.status} ${JSON.stringify(created.body)}`);
  for (const to of ['review', 'approved', 'published']) {
    await ctx.http().post(`${path}/${created.body.id}/transition`).set(admin.auth).send({ to }).expect(200);
  }
  return created.body.id as string;
}
