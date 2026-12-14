import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import { authIdentities, users } from '../../db/core.schema.js';
import { isUniqueViolation } from '../../db/errors.js';
import type { AuthUser } from './user.types.js';
import type { Redis } from 'ioredis';
import { REDIS } from '../../common/redis/redis.module.js';
import { DbRouter } from '../../common/tenancy/db-router.js';

/** Redis HyperLogLog of the users active on a UTC day (unique counts without storing who). */
export const dauKey = (date: string) => `an:dau:${date}`;

const authColumns = {
  id: users.id,
  role: users.role,
  email: users.email,
  phone: users.phone,
  name: users.name,
  locale: users.locale,
  timezone: users.timezone,
  regionId: users.regionId,
  disabled: users.disabled,
};

@Injectable()
export class UsersRepository {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly router: DbRouter,
  ) {}

  /**
   * A main-app staff member working inside a tenant: their account is mirrored into the tenant
   * (same id, their main-app role) so audit entries, reviews and the like point at a real user
   * there. Plain users of the main app get nothing.
   */
  async bridgePlatformStaff(id: string): Promise<AuthUser | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [staff] = await this.router.main.select(authColumns).from(users).where(eq(users.id, id));
    if (!staff || staff.disabled || staff.role === 'user') return null;
    const mirror = { id, name: staff.name, role: staff.role, locale: staff.locale, timezone: staff.timezone };
    const upsert = (contact: { email: string | null; phone: string | null }) =>
      this.db
        .insert(users)
        .values({ ...mirror, ...contact })
        .onConflictDoUpdate({ target: users.id, set: { role: staff.role, name: staff.name, disabled: false } });
    try {
      await upsert({ email: staff.email, phone: staff.phone });
    } catch (error) {
      // Someone in the tenant already signed up with that email or phone: mirror without contact details.
      if (!isUniqueViolation(error)) throw error;
      await upsert({ email: null, phone: null });
    }
    return { ...staff, regionId: null };
  }

  async findAuthUser(id: string): Promise<AuthUser | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [row] = await this.db.select(authColumns).from(users).where(eq(users.id, id));
    if (!row || row.disabled) return null;
    // Cheap activity tracking for DAU/MAU, at most once per minute per user.
    void this.db
      .update(users)
      .set({ lastActiveAt: new Date() })
      .where(sql`${users.id} = ${id} and (${users.lastActiveAt} is null or ${users.lastActiveAt} < now() - interval '1 minute')`)
      .catch(() => undefined);
    const key = dauKey(new Date().toISOString().slice(0, 10));
    void this.redis
      .pipeline()
      .pfadd(key, id)
      .expire(key, 400 * 86_400, 'NX')
      .exec()
      .catch(() => undefined);
    return row;
  }

  async findByEmail(email: string) {
    const [row] = await this.db.select(authColumns).from(users).where(eq(users.email, email.toLowerCase()));
    return row ?? null;
  }

  async findByPhone(phone: string) {
    const [row] = await this.db.select(authColumns).from(users).where(eq(users.phone, phone));
    return row ?? null;
  }

  /** Find the user for a verified email/phone, creating the account on first sign-in. */
  async findOrCreateByContact(contact: { email?: string; phone?: string }, name?: string): Promise<AuthUser> {
    const email = contact.email?.toLowerCase();
    const existing = email ? await this.findByEmail(email) : await this.findByPhone(contact.phone!);
    if (existing) {
      await this.db
        .update(users)
        .set(email ? { emailVerified: true } : { phoneVerified: true })
        .where(eq(users.id, existing.id));
      return existing;
    }
    try {
      const [row] = await this.db
        .insert(users)
        .values({
          email: email ?? null,
          phone: contact.phone ?? null,
          emailVerified: !!email,
          phoneVerified: !!contact.phone,
          name: name ?? null,
        })
        .returning(authColumns);
      return row;
    } catch (error) {
      // A concurrent first sign-in created it: read it back.
      if (isUniqueViolation(error)) {
        const again = email ? await this.findByEmail(email) : await this.findByPhone(contact.phone!);
        if (again) return again;
      }
      throw error;
    }
  }

  /** Sign-in with Google/Apple: by linked identity, else by verified email, else a new account. */
  async findOrCreateBySocial(
    provider: 'google' | 'apple',
    subject: string,
    email: string | undefined,
    name?: string,
  ): Promise<AuthUser> {
    const [linked] = await this.db
      .select(authColumns)
      .from(authIdentities)
      .innerJoin(users, eq(users.id, authIdentities.userId))
      .where(sql`${authIdentities.provider} = ${provider} and ${authIdentities.subject} = ${subject}`);
    if (linked) return linked;

    const user = email
      ? await this.findOrCreateByContact({ email }, name)
      : (
          await this.db
            .insert(users)
            .values({ name: name ?? null })
            .returning(authColumns)
        )[0];
    try {
      await this.db.insert(authIdentities).values({ userId: user.id, provider, subject, email: email ?? null });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    return user;
  }

  async setRole(id: string, role: AuthUser['role']) {
    const [row] = await this.db.update(users).set({ role }).where(eq(users.id, id)).returning(authColumns);
    return row ?? null;
  }

  async assertEmailFree(email: string, exceptUserId: string) {
    const found = await this.findByEmail(email);
    if (found && found.id !== exceptUserId) throw new ConflictException('Email already in use');
  }
}
