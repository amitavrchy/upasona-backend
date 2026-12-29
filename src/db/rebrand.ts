// One-off, after the rename: `pnpm db:rebrand` lists the credits the seed script stored under the
// old product name, `pnpm db:rebrand --apply` changes them to APP_NAME. Only the seed's exact
// texts match, so anything staff wrote (and the upasona feature's own content) stays as it is.
import { PRODUCT_NAME } from '../config/env.js';
import { createDatabase } from './database.js';

const OLD = [
  'Upasona',
  'Upasona Editorial',
  'Upasona editorial',
  'Upasona editorial team',
  'Upasona editorial note',
  'Upasona original',
  'Upasona learner',
  'Sanskrit text: public domain; translation: Upasona editorial (CC BY-SA 4.0)',
];
const COLUMNS = ['attribution', 'author', 'artist', 'license', 'recipient_name'];

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const app = process.env.APP_NAME || PRODUCT_NAME;
const apply = process.argv.includes('--apply');

const { pool } = createDatabase(url, 1);
const client = await pool.connect();
let total = 0;
try {
  await client.query('BEGIN');
  const { rows: columns } = await client.query<{ schema: string; tbl: string; col: string }>(
    `SELECT c.table_schema AS schema, c.table_name AS tbl, c.column_name AS col
       FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE t.table_type = 'BASE TABLE' AND c.data_type = 'text'
        AND (c.table_schema = 'public' OR c.table_schema IN (SELECT schema_name FROM platform.tenants))
        AND (c.column_name = ANY($1) OR (c.table_name = 'sources' AND c.column_name = 'name'))
      ORDER BY 1, 2, 3`,
    [COLUMNS],
  );
  for (const { schema, tbl, col } of columns) {
    const target = `${client.escapeIdentifier(schema)}.${client.escapeIdentifier(tbl)}`;
    const column = client.escapeIdentifier(col);
    const { rowCount } = await client.query(`UPDATE ${target} SET ${column} = replace(${column}, 'Upasona', $1) WHERE ${column} = ANY($2)`, [app, OLD]);
    if (!rowCount) continue;
    total += rowCount;
    console.log(`${schema}.${tbl}.${col}: ${rowCount}`);
  }
  await client.query(apply ? 'COMMIT' : 'ROLLBACK');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
if (!total) console.log('Nothing to rename.');
else console.log(apply ? `Renamed ${total} values to "${app}".` : `${total} values would become "${app}". Run again with --apply to change them.`);
