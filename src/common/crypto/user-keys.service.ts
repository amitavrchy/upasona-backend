import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { users } from '../../db/core.schema.js';
import { CryptoService } from './crypto.service.js';
import { currentTenant } from '../tenancy/tenant-context.js';

/** A platform admin working in a tenant has the same id there but a different key. */
const cacheKey = (userId: string) => `${currentTenant().schema ?? 'public'}:${userId}`;

/** Encrypts and decrypts a user's private data with that user's data key. */
@Injectable()
export class UserKeysService {
  private readonly cache = new Map<string, { key: Buffer; at: number }>();
  private static readonly TTL_MS = 5 * 60_000;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly crypto: CryptoService,
  ) {}

  async encryptFor(userId: string, plaintext: string): Promise<string> {
    return this.crypto.encrypt(plaintext, await this.dataKey(userId));
  }

  async decryptFor(userId: string, ciphertext: string): Promise<string> {
    return this.crypto.decrypt(ciphertext, await this.dataKey(userId));
  }

  forget(userId: string) {
    this.cache.delete(cacheKey(userId));
  }

  private async dataKey(userId: string): Promise<Buffer> {
    const hit = this.cache.get(cacheKey(userId));
    if (hit && Date.now() - hit.at < UserKeysService.TTL_MS) return hit.key;

    let [row] = await this.db.select({ wrapped: users.dataKeyWrapped }).from(users).where(eq(users.id, userId));
    if (!row) throw new Error('User not found');
    if (!row.wrapped) {
      // First use: set the key only if still unset, so concurrent requests agree on one key.
      await this.db
        .update(users)
        .set({ dataKeyWrapped: this.crypto.newWrappedDataKey() })
        .where(and(eq(users.id, userId), isNull(users.dataKeyWrapped)));
      [row] = await this.db.select({ wrapped: users.dataKeyWrapped }).from(users).where(eq(users.id, userId));
    }
    const key = this.crypto.unwrapDataKey(row.wrapped!);
    this.cache.set(cacheKey(userId), { key, at: Date.now() });
    return key;
  }
}
