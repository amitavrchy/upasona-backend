import { ForbiddenException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { ref } from '../../db/ref.js';
import { memberships } from '../../modules/membership/membership.schema.js';
import type { AuthUser } from '../../modules/users/user.types.js';

type Staff = Pick<AuthUser, 'scopeRegionId'>;

/**
 * The division a request is limited to. Central staff get what they asked for (undefined = every
 * division); a division's staff always get their own, and asking for another is refused.
 */
export function divisionOf(user: Staff, asked?: string | null): string | undefined {
  if (!user.scopeRegionId) return asked ?? undefined;
  if (asked && asked !== user.scopeRegionId) throw new ForbiddenException('You can only see your own division');
  return user.scopeRegionId;
}

/** The division a new record belongs to: a division's staff always write to their own. */
export function writeDivision(user: Staff, asked?: string | null): string | null {
  return divisionOf(user, asked) ?? null;
}

/** For actions that reach every division (an appeal to all members, shared tags…). */
export function centralOnly(user: Staff): void {
  if (user.scopeRegionId) throw new ForbiddenException('Only central staff can do this');
}

/** SQL: the user in `userId` is a member of this division (no condition when none is given). */
export function memberOf(userId: PgColumn, regionId?: string): SQL | undefined {
  if (!regionId) return undefined;
  return sql`exists (select 1 from ${memberships} dm where dm.user_id = ${ref(userId)} and dm.region_id = ${regionId})`;
}
