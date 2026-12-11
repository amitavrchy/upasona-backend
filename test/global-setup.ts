import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from '../src/db/database.js';

/** Applies migrations to the test database once per run. */
export default async function setup() {
  const url = process.env.DATABASE_URL ?? 'postgres://upasona:upasona@localhost:5433/upasona_test';
  const { db, pool } = createDatabase(url, 2);
  for (const ext of ['vector', 'pg_trgm', 'cube', 'earthdistance']) {
    await db.execute(sql.raw(`CREATE EXTENSION IF NOT EXISTS ${ext}`));
  }
  await migrate(db, { migrationsFolder: './drizzle' });
  await pool.end();
}
