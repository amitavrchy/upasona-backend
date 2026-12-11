import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { syncBatches, syncTombstones } from '../../db/core.schema.js';
import { isUniqueViolation } from '../../db/errors.js';
import { SyncRegistry, type SyncPushResult } from './sync.registry.js';

/** Overlap re-read on every incremental pull. */
export const SYNC_OVERLAP_MS = 5000;

@Injectable()
export class SyncService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly registry: SyncRegistry,
  ) {}

  async pull(userId: string, domains: string[], cursor: Date | null) {
    // The cursor comes from the database clock (row timestamps use now()), and each pull re-reads a
    // short overlap so rows from transactions that committed late are not missed. Re-delivery is
    // harmless: clients apply records idempotently with last write wins.
    const { rows } = await this.db.execute<{ now: Date }>(sql`select now() as now`);
    const serverTime = new Date(rows[0].now);
    const since = cursor ? new Date(cursor.getTime() - SYNC_OVERLAP_MS) : null;
    const names = domains.length ? domains : this.registry.names();
    const changes: Record<string, { upserts: Record<string, unknown>[]; deletes: string[] }> = {};
    for (const name of names) {
      const domain = this.registry.get(name);
      if (!domain) throw new BadRequestException(`Unknown sync domain ${name}`);
      const deletes = await this.db
        .select({ entityId: syncTombstones.entityId })
        .from(syncTombstones)
        .where(and(eq(syncTombstones.userId, userId), eq(syncTombstones.domain, name), since ? gt(syncTombstones.deletedAt, since) : undefined));
      changes[name] = { upserts: await domain.pull(userId, since), deletes: deletes.map((d) => d.entityId) };
    }
    return { serverTime, changes };
  }

  /** Apply a batch once per Idempotency-Key: a retried request gets the first response back. */
  async push(userId: string, idempotencyKey: string, changes: Record<string, Record<string, unknown>[]>) {
    const [prior] = await this.db
      .select({ response: syncBatches.response })
      .from(syncBatches)
      .where(and(eq(syncBatches.userId, userId), eq(syncBatches.idempotencyKey, idempotencyKey)));
    if (prior) return prior.response as Record<string, SyncPushResult>;

    const results: Record<string, SyncPushResult> = {};
    for (const [name, records] of Object.entries(changes)) {
      const domain = this.registry.get(name);
      if (!domain) {
        results[name] = { applied: 0, stale: [], rejected: [{ reason: 'unknown_domain' }] };
        continue;
      }
      const batch = records.slice(0, 1000);
      const deletions = batch.filter((r) => r.deleted === true);
      const result = await domain.push(userId, batch.filter((r) => r.deleted !== true));
      for (const r of deletions) {
        const id = typeof r.id === 'string' ? r.id : undefined;
        if (!id || !domain.remove) {
          result.rejected.push({ id, reason: domain.remove ? 'missing_id' : 'delete_not_supported' });
          continue;
        }
        try {
          await domain.remove(userId, id);
          result.applied++; // a record already gone counts as applied: the outcome is the same
        } catch (error) {
          if (error instanceof NotFoundException) result.applied++;
          else result.rejected.push({ id, reason: (error as Error).message });
        }
      }
      results[name] = result;
    }
    try {
      await this.db.insert(syncBatches).values({ userId, idempotencyKey, response: results });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error; // a concurrent duplicate already recorded it
    }
    return results;
  }

  /** Record a deletion so other devices drop the row on their next pull. */
  async tombstone(userId: string, domain: string, entityId: string) {
    await this.db.insert(syncTombstones).values({ userId, domain, entityId });
  }
}
