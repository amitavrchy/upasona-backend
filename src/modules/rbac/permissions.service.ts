import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import type { Database } from '../../db/database.js';
import {
  ADMIN_ACTIONS,
  ADMIN_MODULES,
  regions,
  rolePermissions,
  type AdminAction,
  type AdminModule,
  type UserRole,
} from '../../db/core.schema.js';
import { RedisCache } from '../../common/redis/redis.module.js';
import type { AuthUser } from '../users/user.types.js';
import { DIVISION_ACCESS, defaultPermissions, type PermissionMatrix } from './default-permissions.js';

const CACHE_KEY = 'rbac:matrix';
const STAFF_ROLES: UserRole[] = ['super_admin', 'editor', 'moderator', 'content_reviewer'];

@Injectable()
export class PermissionsService implements OnApplicationBootstrap {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly cache: RedisCache,
  ) {}

  /** Seed the default matrix once (rows that already exist are kept). */
  async onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    await this.seedDefaults().catch(() => undefined);
  }

  async seedDefaults() {
    const rows = Object.entries(defaultPermissions()).flatMap(([role, mods]) =>
      Object.entries(mods!).map(([module, actions]) => ({
        role: role as UserRole,
        module: module as AdminModule,
        actions: actions as AdminAction[],
      })),
    );
    if (rows.length) await this.db.insert(rolePermissions).values(rows).onConflictDoNothing();
    await this.cache.del(CACHE_KEY);
  }

  async matrix(): Promise<PermissionMatrix> {
    return this.cache.wrap(CACHE_KEY, 60, async () => {
      const rows = await this.db.select().from(rolePermissions);
      const m: PermissionMatrix = {};
      for (const r of rows) (m[r.role] ??= {})[r.module] = r.actions;
      return m;
    });
  }

  async can(role: UserRole, module: AdminModule, action: AdminAction): Promise<boolean> {
    if (role === 'super_admin') return true;
    if (!STAFF_ROLES.includes(role)) return false;
    const m = await this.matrix();
    return !!m[role]?.[module]?.includes(action);
  }

  /** `can`, minus what staff limited to one division may not open. */
  async canUser(user: Pick<AuthUser, 'role' | 'scopeRegionId'>, module: AdminModule, action: AdminAction): Promise<boolean> {
    if (user.scopeRegionId && !DIVISION_ACCESS[module]?.includes(action)) return false;
    return this.can(user.role, module, action);
  }

  /** `forRole`, minus what staff limited to one division may not open. */
  async forUser(user: Pick<AuthUser, 'role' | 'scopeRegionId'>): Promise<Partial<Record<AdminModule, AdminAction[]>>> {
    const all = await this.forRole(user.role);
    if (!user.scopeRegionId) return all;
    return Object.fromEntries(
      Object.entries(all)
        .map(([module, actions]) => [module, actions.filter((a) => DIVISION_ACCESS[module as AdminModule]?.includes(a))] as const)
        .filter(([, actions]) => actions.length),
    );
  }

  async division(id: string) {
    const [row] = await this.db.select({ id: regions.id, name: regions.name }).from(regions).where(eq(regions.id, id));
    return row ?? null;
  }

  async setRoleModule(role: UserRole, module: AdminModule, actions: AdminAction[]) {
    const clean = actions.filter((a) => ADMIN_ACTIONS.includes(a));
    await this.db
      .insert(rolePermissions)
      .values({ role, module, actions: clean })
      .onConflictDoUpdate({ target: [rolePermissions.role, rolePermissions.module], set: { actions: clean, updatedAt: new Date() } });
    await this.cache.del(CACHE_KEY);
  }

  /** What the admin panel needs to render menus for the signed-in staff member. */
  async forRole(role: UserRole): Promise<Partial<Record<AdminModule, AdminAction[]>>> {
    if (role === 'super_admin') return Object.fromEntries(ADMIN_MODULES.map((m) => [m, [...ADMIN_ACTIONS]]));
    return (await this.matrix())[role] ?? {};
  }
}
