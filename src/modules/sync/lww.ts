import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

/**
 * ON CONFLICT … DO UPDATE … WHERE excluded.client_updated_at > table.client_updated_at:
 * the newer client write wins, an older one is ignored (last-write-wins by timestamp).
 */
export const newerThanStored = (column: PgColumn): SQL => sql`excluded.client_updated_at > ${column}`;
