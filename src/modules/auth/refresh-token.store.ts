import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { AuthenticationStorage, type RefreshTokenRecord, type RefreshTokenStore } from '@nestjs/authentication';
import { and, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { refreshTokens, revokedRefreshFamilies } from '../../db/core.schema.js';

/** Refresh tokens in PostgreSQL. markRefreshTokenUsed is a single conditional UPDATE (reuse detection). */
@Injectable()
export class DrizzleRefreshTokenStore implements RefreshTokenStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ refreshTokens: this });
  }

  async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
    const [row] = await this.db.select().from(refreshTokens).where(eq(refreshTokens.id, id));
    if (!row) return undefined;
    return {
      id: row.id,
      familyId: row.familyId,
      userId: row.userId,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      familyExpiresAt: row.familyExpiresAt,
      ...(row.usedAt ? { usedAt: row.usedAt } : {}),
      ...(row.claims ? { claims: row.claims } : {}),
    };
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.db.delete(refreshTokens).where(lt(refreshTokens.familyExpiresAt, new Date()));
    await this.db.insert(refreshTokens).values({
      id: record.id,
      familyId: record.familyId,
      userId: record.userId,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      familyExpiresAt: record.familyExpiresAt,
      usedAt: record.usedAt ?? null,
      claims: record.claims ?? null,
    });
  }

  /**
   * Sliding sign-in: moves the family cap of a live, unspent token to `until`, so its successor
   * (which copies the cap) lasts a full window again. Expired, spent or unknown tokens are untouched.
   */
  async slideFamilyExpiry(refreshToken: string, until: Date): Promise<void> {
    const id = createHash('sha256').update(refreshToken).digest('base64url');
    const now = new Date();
    await this.db
      .update(refreshTokens)
      .set({ familyExpiresAt: until })
      .where(
        and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt), gt(refreshTokens.expiresAt, now), gt(refreshTokens.familyExpiresAt, now)),
      );
  }

  async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(refreshTokens)
      .set({ usedAt: at })
      .where(and(eq(refreshTokens.id, id), isNull(refreshTokens.usedAt)))
      .returning({ id: refreshTokens.id });
    return rows.length === 1;
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db.insert(revokedRefreshFamilies).values({ familyId }).onConflictDoNothing();
  }

  async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ familyId: revokedRefreshFamilies.familyId })
      .from(revokedRefreshFamilies)
      .where(eq(revokedRefreshFamilies.familyId, familyId));
    return !!row;
  }

  async revokeUserRefreshTokens(userId: string): Promise<void> {
    const families = await this.db
      .selectDistinct({ familyId: refreshTokens.familyId })
      .from(refreshTokens)
      .where(eq(refreshTokens.userId, userId));
    if (!families.length) return;
    await this.db
      .insert(revokedRefreshFamilies)
      .values(families.map((f) => ({ familyId: f.familyId })))
      .onConflictDoNothing();
    await this.db
      .update(refreshTokens)
      .set({ usedAt: sql`coalesce(${refreshTokens.usedAt}, now())` })
      .where(inArray(refreshTokens.familyId, families.map((f) => f.familyId)));
  }
}
