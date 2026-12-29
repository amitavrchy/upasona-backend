import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Param, Patch, Query } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ApiTags } from '@nestjs/swagger';
import { and, desc, eq, ilike, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { auditLog, userRole, users } from '../../db/core.schema.js';
import { isForeignKeyViolation } from '../../db/errors.js';
import { uuidParam } from '../../common/content/admin-crud.factory.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from './user.types.js';

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  role: z.enum(userRole.enumValues).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.coerce.date().optional(),
});
const updateSchema = z.object({
  role: z.enum(userRole.enumValues).optional(),
  disabled: z.boolean().optional(),
  /** Limit this staff member to one division; null = central (all divisions). */
  scopeRegionId: z.uuid().nullable().optional(),
});

@ApiTags('admin:users')
@Controller('admin/users')
export class AdminUsersController {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  @Get()
  @AdminAccess('users', 'read')
  list(@Query({ schema: listSchema }) q: z.infer<typeof listSchema>) {
    const term = q.q ? `%${q.q}%` : null;
    return this.db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        role: users.role,
        locale: users.locale,
        disabled: users.disabled,
        scopeRegionId: users.scopeRegionId,
        lastActiveAt: users.lastActiveAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(
        and(
          // Platform copies (main-app super admins, see bridgePlatformStaff) aren't the organisation's people.
          eq(users.platformStaff, false),
          term ? or(ilike(users.name, term), ilike(users.email, term), ilike(users.phone, term)) : undefined,
          q.role ? eq(users.role, q.role) : undefined,
          q.before ? lt(users.createdAt, q.before) : undefined,
        ),
      )
      .orderBy(desc(users.createdAt))
      .limit(q.limit);
  }

  /** Role changes need roles:write; only a Super Admin can grant or remove Super Admin. */
  @Patch(':id')
  @AdminAccess('users', 'write')
  @HttpCode(200)
  async update(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateSchema }) body: z.infer<typeof updateSchema>,
    @CurrentUser() actor: AuthUser,
  ) {
    const [target] = await this.db
      .select({ role: users.role })
      .from(users)
      .where(and(eq(users.id, id), eq(users.platformStaff, false)));
    if (!target) throw new ForbiddenException();
    const touchesSuper = body.role === 'super_admin' || target.role === 'super_admin';
    if ((body.role || body.scopeRegionId !== undefined || touchesSuper) && actor.role !== 'super_admin') throw new ForbiddenException('Only a Super Admin can change roles');
    const role = body.role ?? target.role;
    if (body.scopeRegionId && ['super_admin', 'user'].includes(role)) throw new BadRequestException('Only editors, reviewers and moderators can be limited to a division');
    if (id === actor.id && (body.disabled || (body.role && body.role !== actor.role))) throw new ForbiddenException('You cannot demote or disable yourself');
    if (target.role === 'super_admin' && body.role && body.role !== 'super_admin') {
      const [{ n }] = await this.db.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(users.role, 'super_admin'), eq(users.platformStaff, false), eq(users.disabled, false)));
      if (n <= 1) throw new ForbiddenException('At least one Super Admin must remain');
    }
    // A super admin is always central, and an app user has no scope to keep.
    const set = ['super_admin', 'user'].includes(role) ? { ...body, scopeRegionId: null } : body;
    try {
      const [row] = await this.db.update(users).set(set).where(eq(users.id, id)).returning({ id: users.id, role: users.role, disabled: users.disabled, scopeRegionId: users.scopeRegionId });
      return row;
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new BadRequestException('Unknown division');
      throw error;
    }
  }
}

const auditSchema = z.object({
  actorId: z.uuid().optional(),
  entityType: z.string().max(100).optional(),
  entityId: z.string().max(100).optional(),
  beforeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

@ApiTags('admin:audit')
@Controller('admin/audit')
export class AdminAuditController {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  @Get()
  @AdminAccess('audit', 'read')
  list(@Query({ schema: auditSchema }) q: z.infer<typeof auditSchema>) {
    return this.db
      .select({
        id: auditLog.id,
        actorId: auditLog.actorId,
        actorName: users.name,
        actorEmail: users.email,
        action: auditLog.action,
        entityType: auditLog.entityType,
        entityId: auditLog.entityId,
        diff: auditLog.diff,
        ip: auditLog.ip,
        createdAt: auditLog.createdAt,
      })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorId))
      .where(
        and(
          q.actorId ? eq(auditLog.actorId, q.actorId) : undefined,
          q.entityType ? ilike(auditLog.entityType, `${q.entityType}%`) : undefined,
          q.entityId ? eq(auditLog.entityId, q.entityId) : undefined,
          q.beforeId ? lt(auditLog.id, q.beforeId) : undefined,
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(q.limit);
  }
}
