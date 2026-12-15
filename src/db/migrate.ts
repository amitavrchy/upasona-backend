// Release step: `pnpm db:migrate`. Applies drizzle/ migrations to the main database, then to
// every organisation (tenant) schema, then exits.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { createDatabase } from './database.js';
import { listMigrations, migrateTenantSchema } from '../common/tenancy/tenant-migrator.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const { db, pool } = createDatabase(url, 2);
for (const ext of ['vector', 'pg_trgm', 'cube', 'earthdistance']) {
  await db.execute(sql.raw(`CREATE EXTENSION IF NOT EXISTS ${ext}`));
}
await migrate(db, { migrationsFolder: `${import.meta.dirname}/../../drizzle` });
console.log('Migrations applied');

const latest = listMigrations().at(-1)?.name ?? null;
const { rows } = await pool.query<{ code: string; schema_name: string }>(`select code, schema_name from platform.tenants where status <> 'provisioning' order by code`);
for (const t of rows) {
  const applied = await migrateTenantSchema(pool, t.schema_name);
  await pool.query('update platform.tenants set last_migration = $1 where code = $2', [latest, t.code]);
  console.log(`Tenant ${t.code}: ${applied.length ? applied.join(', ') : 'up to date'}`);
}
await pool.end();
