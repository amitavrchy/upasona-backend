// Release step: `pnpm db:migrate`. Applies drizzle/ migrations, then exits.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { createDatabase } from './database.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const { db, pool } = createDatabase(url, 2);
for (const ext of ['vector', 'pg_trgm', 'cube', 'earthdistance']) {
  await db.execute(sql.raw(`CREATE EXTENSION IF NOT EXISTS ${ext}`));
}
await migrate(db, { migrationsFolder: `${import.meta.dirname}/../../drizzle` });
await pool.end();
console.log('Migrations applied');
