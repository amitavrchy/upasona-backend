import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type pg from 'pg';

/** The drizzle-kit migrations folder (MIGRATIONS_DIR overrides, e.g. in a container). */
export const migrationsDir = () => process.env.MIGRATIONS_DIR ?? resolve(import.meta.dirname, '../../../drizzle');

/** Migrations in order: each `drizzle/<timestamp>_<name>/migration.sql`. */
export function listMigrations(dir = migrationsDir()) {
  return readdirSync(dir)
    .filter((d) => statSync(join(dir, d)).isDirectory() && existsSync(join(dir, d, 'migration.sql')))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(dir, name, 'migration.sql'), 'utf8') }));
}

/**
 * The statements of one migration rewritten for a tenant schema. drizzle-kit writes tables
 * unqualified (they land in the first search_path schema) and a few objects as "public".x;
 * those move to the tenant schema. Platform objects (the tenants registry) stay in the main
 * database only.
 */
export function tenantStatements(migrationSql: string, schema: string) {
  return migrationSql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s && !s.includes('"platform".') && !/^CREATE SCHEMA/i.test(s))
    .map((s) => s.replaceAll('"public".', `"${schema}".`));
}

/**
 * Main-app staff used to be copied into tenants (same id as their main-app account; tenant users
 * never share an id with one otherwise). Main-app accounts no longer reach tenant data, so any such
 * copy is switched off for good: no email or phone, no role, disabled. The row stays so audit
 * entries and reviews keep pointing at a real user.
 */
export function platformCopiesSql(schema: string) {
  if (!/^t_[a-z0-9_]+$/.test(schema)) throw new Error(`Invalid tenant schema ${schema}`);
  return `UPDATE "${schema}"."users" AS u
    SET platform_staff = true, email = NULL, phone = NULL, role = 'user', disabled = true
    FROM "public"."users" AS m
    WHERE m.id = u.id
      AND (NOT u.platform_staff OR u.email IS NOT NULL OR u.phone IS NOT NULL OR u.role <> 'user' OR NOT u.disabled)`;
}

/**
 * Creates the schema if needed and applies every migration it hasn't had yet, each in its own
 * transaction, recording them in `<schema>.__tenant_migrations`. Then brings platform copies in line (above). Returns the names applied.
 */
export async function migrateTenantSchema(pool: pg.Pool, schema: string, dir = migrationsDir()): Promise<string[]> {
  if (!/^t_[a-z0-9_]+$/.test(schema)) throw new Error(`Invalid tenant schema ${schema}`);
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(`CREATE TABLE IF NOT EXISTS "${schema}"."__tenant_migrations" (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ name: string }>(`SELECT name FROM "${schema}"."__tenant_migrations"`)).rows.map((r) => r.name));
    for (const m of listMigrations(dir)) {
      if (done.has(m.name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL search_path TO "${schema}", public`);
        for (const statement of tenantStatements(m.sql, schema)) await client.query(statement);
        await client.query(`INSERT INTO "${schema}"."__tenant_migrations" (name) VALUES ($1)`, [m.name]);
        await client.query('COMMIT');
        applied.push(m.name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Tenant migration ${m.name} failed for ${schema}: ${(error as Error).message}`, { cause: error });
      }
    }
    await client.query(platformCopiesSql(schema));
  } finally {
    client.release();
  }
  return applied;
}
