import { getColumnTable, getTableName, sql, type Column, type SQL } from 'drizzle-orm';

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * A table-qualified column for correlated subqueries. Drizzle renders a bare `"id"` in
 * single-table selects, which inside `(select … from other_table t where t.x = "id")` would
 * bind to the inner table's own id.
 */
export function ref(column: Column): SQL {
  return sql.raw(`"${getTableName(getColumnTable(column))}"."${snake(column.name)}"`);
}
