import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  type Type,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApiTags } from '@nestjs/swagger';
import { and, eq, isNull, or, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z, type ZodType } from 'zod';
import { contentStatus, type ContentStatus } from '../../db/columns.js';
import type { AdminModule } from '../../db/core.schema.js';
import { AdminAccess } from '../../modules/rbac/admin-access.decorator.js';
import type { AuthUser } from '../../modules/users/user.types.js';
import { centralOnly, divisionOf } from '../scope/division.js';
import { ContentRegistry } from './content.registry.js';
import { ContentService } from './content.service.js';
import { parseCsv, toCsv } from './csv.js';
import { transitionPath } from './workflow.js';

export const uuidParam = z.uuid();

/**
 * A PATCH schema: every field optional and without its default. (In Zod 4 `.partial()`
 * still fills defaults, which would silently reset omitted fields on update.)
 */
export function withoutDefaults<T extends ZodType>(schema: T): T {
  if (!(schema instanceof z.ZodObject)) return schema;
  const shape = Object.fromEntries(
    Object.entries(schema.shape as Record<string, ZodType>).map(([key, field]) => {
      let inner: ZodType = field;
      if (inner instanceof z.ZodOptional) inner = inner.unwrap() as ZodType;
      if (inner instanceof z.ZodDefault) inner = inner.removeDefault() as ZodType;
      return [key, inner.optional()];
    }),
  );
  const rebuilt = z.object(shape);
  // Keep object-level refinements (e.g. the out-of-scope guard).
  const checks = (schema.def as { checks?: unknown[] }).checks ?? [];
  return (checks.length ? rebuilt.check(...(checks as never[])) : rebuilt) as unknown as T;
}

export interface AdminCrudOptions<C extends ZodType, U extends ZodType, F extends z.ZodObject = z.ZodObject> {
  /** Route under /admin, e.g. 'upasona/benefit-cards'. */
  path: string;
  module: AdminModule;
  entityType: string;
  table: PgTable;
  create: C;
  update: U;
  /** Uses the review workflow (status/publishAt/version columns). */
  workflow?: boolean;
  localizedFields?: string[];
  labelField?: string;
  searchColumns?: () => PgColumn[];
  /** Extra list filters, e.g. { textId } → eq(verses.textId, textId). */
  filters?: F;
  where?: (filters: z.infer<F>) => SQL | undefined;
  orderColumn?: () => PgColumn;
  /**
   * The column naming the division a row belongs to (property `regionId`). Staff limited to a
   * division list their own rows and the shared ones (null), and write only their own. Without
   * it they may read the type but not change it.
   */
  division?: () => PgColumn;
  /** Transform validated input before it is written (e.g. compute derived columns). */
  beforeWrite?: (data: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

type ListQuery = { limit: number; cursor?: string; q?: string; status?: ContentStatus };

const transitionSchema = z.object({
  to: z.enum(contentStatus.enumValues),
  note: z.string().max(500).optional(),
  publishAt: z.coerce.date().nullable().optional(),
});

const bulkTransitionSchema = transitionSchema.extend({ ids: z.array(z.uuid()).min(1).max(1000) });

const importSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
  csv: z.string().max(10_000_000).optional(),
  dryRun: z.boolean().default(false),
  /** Values applied to every row unless the row has its own (e.g. license, sourceId). */
  defaults: z.record(z.string(), z.unknown()).optional(),
});

/**
 * Builds a full admin controller for one table: list/search/filter, get, create, update,
 * delete, workflow transitions, version history/restore, and bulk import/export (JSON or CSV
 * with dotted headers such as "title.bn"). Each route checks the role's module permission.
 */
export function createAdminCrudController<C extends ZodType, U extends ZodType, F extends z.ZodObject>(
  opts: AdminCrudOptions<C, U, F>,
): Type<unknown> {
  const listSchema = z
    .object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      cursor: z.string().optional(),
      q: z.string().trim().max(100).optional(),
      status: z.enum(contentStatus.enumValues).optional(),
    })
    .extend(opts.filters?.shape ?? {});
  const exportSchema = z.object({ format: z.enum(['json', 'csv']).default('json') }).extend(opts.filters?.shape ?? {});
  const module = opts.module;
  const updateSchema = withoutDefaults(opts.update);
  /** What a division's staff may list: their own rows and the shared ones. */
  const visible = (user: AuthUser) => (user.scopeRegionId && opts.division ? or(eq(opts.division(), user.scopeRegionId), isNull(opts.division())) : undefined);
  /** Division for a new or changed row: staff limited to one can't write into another, or into a shared type. */
  const stamp = (data: Record<string, unknown>, user: AuthUser, op: 'create' | 'update') => {
    if (!user.scopeRegionId) return data;
    if (!opts.division) return centralOnly(user), data;
    if (data.regionId === undefined && op === 'update') return data;
    if (data.regionId === null && op === 'update') throw new ForbiddenException('Only central staff can do this');
    return { ...data, regionId: divisionOf(user, data.regionId as string | null | undefined) };
  };
  const prepare = async (data: unknown) => (opts.beforeWrite ? opts.beforeWrite(data as Record<string, unknown>) : (data as Record<string, unknown>));

  @ApiTags(`admin:${module}`)
  @Controller(`admin/${opts.path}`)
  class AdminCrudController {
    constructor(
      @Inject(ContentService) readonly content: ContentService,
      @Inject(ContentRegistry) registry: ContentRegistry,
      @Inject(EventEmitter2) readonly events: EventEmitter2,
    ) {
      registry.register({
        entityType: opts.entityType,
        module,
        path: opts.path,
        table: opts.table,
        workflow: !!opts.workflow,
        localizedFields: opts.localizedFields ?? [],
        labelField: opts.labelField,
      });
    }

    @Get()
    @AdminAccess(module, 'read')
    list(@Query({ schema: listSchema }) raw: z.infer<typeof listSchema>, @CurrentUser() user: AuthUser) {
      const query = raw as ListQuery;
      return this.content.list(opts.table as never, {
        limit: query.limit,
        cursor: query.cursor,
        q: query.q,
        status: query.status,
        searchColumns: opts.searchColumns?.(),
        where: and(opts.where?.(query as z.infer<F>), visible(user)),
        orderColumn: opts.orderColumn?.(),
      });
    }

    @Get('export')
    @AdminAccess(module, 'read')
    async export(@Query({ schema: exportSchema }) query: z.infer<typeof exportSchema>, @CurrentUser() user: AuthUser) {
      const all: Record<string, unknown>[] = [];
      let cursor: string | undefined;
      do {
        const page = await this.content.list(opts.table as never, {
          limit: 200,
          cursor,
          where: and(opts.where?.(query as z.infer<F>), visible(user)),
          orderColumn: opts.orderColumn?.(),
        });
        all.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && all.length < 50_000);
      return query.format === 'csv' ? { format: 'csv', data: toCsv(all) } : { format: 'json', data: all };
    }

    @Get(':id')
    @AdminAccess(module, 'read')
    async get(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser) {
      await this.allowed(id, user, 'read');
      return this.content.get(opts.table as never, id);
    }

    @Post()
    @AdminAccess(module, 'write')
    async create(@Body({ schema: opts.create }) body: z.infer<C>, @CurrentUser() user: AuthUser) {
      const row = await this.content.create(opts.table as never, opts.entityType, stamp(await prepare(body), user, 'create'), user);
      await this.saved(row, 'create');
      return row;
    }

    /** The row, if this staff member may see it (`read`) or change it (`write`). */
    async allowed(id: string, user: AuthUser, need: 'read' | 'write') {
      if (!user.scopeRegionId) return;
      if (!opts.division) {
        if (need === 'write') centralOnly(user);
        return;
      }
      const { regionId } = await this.content.get(opts.table as never, id);
      if (regionId === user.scopeRegionId || (need === 'read' && regionId === null)) return;
      if (regionId === null) centralOnly(user);
      throw new NotFoundException();
    }

    /** Lets other modules react to an admin edit (e.g. a membership type's fee). Never fails the write. */
    async saved(row: unknown, op: 'create' | 'update') {
      await this.events.emitAsync('content.saved', { entityType: opts.entityType, op, row }).catch(() => undefined);
    }

    @Post('import')
    @AdminAccess(module, 'write')
    @HttpCode(200)
    async import(@Body({ schema: importSchema }) body: z.infer<typeof importSchema>, @CurrentUser() user: AuthUser) {
      if (!opts.division) centralOnly(user);
      const rows = (body.rows ?? (body.csv ? parseCsv(body.csv) : [])).map((r) => ({ ...body.defaults, ...r }));
      const errors: { row: number; message: string }[] = [];
      const valid: Record<string, unknown>[] = [];
      rows.forEach((raw, i) => {
        const parsed = opts.create.safeParse(raw);
        if (parsed.success) valid.push(parsed.data as Record<string, unknown>);
        else errors.push({ row: i + 1, message: parsed.error.issues.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ') });
      });
      if (body.dryRun || errors.length) return { total: rows.length, valid: valid.length, created: 0, errors };
      let created = 0;
      for (const [i, data] of valid.entries()) {
        try {
          await this.content.create(opts.table as never, opts.entityType, stamp(await prepare(data), user, 'create'), user);
          created++;
        } catch (error) {
          errors.push({ row: i + 1, message: (error as Error).message });
        }
      }
      return { total: rows.length, valid: valid.length, created, errors };
    }

    @Patch(':id')
    @AdminAccess(module, 'write')
    async update(
      @Param('id', { schema: uuidParam }) id: string,
      @Body({ schema: updateSchema }) body: z.infer<U>,
      @CurrentUser() user: AuthUser,
    ) {
      await this.allowed(id, user, 'write');
      const row = await this.content.update(opts.table as never, opts.entityType, module, id, stamp(await prepare(body), user, 'update'), user);
      await this.saved(row, 'update');
      return row;
    }

    @Delete(':id')
    @AdminAccess(module, 'delete')
    @HttpCode(204)
    async remove(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser) {
      await this.allowed(id, user, 'write');
      await this.content.remove(opts.table as never, id);
    }

    /** Move many items at once (e.g. publish a whole import). Each item and step is permission-checked. */
    @Post('transition')
    @AdminAccess(module, 'read')
    @HttpCode(200)
    async bulkTransition(@Body({ schema: bulkTransitionSchema }) body: z.infer<typeof bulkTransitionSchema>, @CurrentUser() user: AuthUser) {
      const results: { id: string; ok: boolean; status?: string; error?: string }[] = [];
      for (const id of body.ids) {
        try {
          await this.allowed(id, user, 'write');
          let row = await this.content.get(opts.table as never, id);
          for (const step of transitionPath(row.status as ContentStatus, body.to)) {
            row = await this.content.transition(opts.table as never, opts.entityType, module, id, step, user, { note: body.note, publishAt: body.publishAt ?? null });
          }
          results.push({ id, ok: true, status: row.status as string });
        } catch (error) {
          results.push({ id, ok: false, error: (error as Error).message });
        }
      }
      return { moved: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
    }

    @Post(':id/transition')
    @AdminAccess(module, 'read') // the specific permission (write/review/publish) is checked per transition
    @HttpCode(200)
    async transition(
      @Param('id', { schema: uuidParam }) id: string,
      @Body({ schema: transitionSchema }) body: z.infer<typeof transitionSchema>,
      @CurrentUser() user: AuthUser,
    ) {
      await this.allowed(id, user, 'write');
      return this.content.transition(opts.table as never, opts.entityType, module, id, body.to, user, {
        note: body.note,
        publishAt: body.publishAt ?? null,
      });
    }

    @Get(':id/versions')
    @AdminAccess(module, 'read')
    async versions(@Param('id', { schema: uuidParam }) id: string, @CurrentUser() user: AuthUser) {
      await this.allowed(id, user, 'read');
      return this.content.versions(opts.entityType, id);
    }

    @Get(':id/versions/:version')
    @AdminAccess(module, 'read')
    async version(@Param('id', { schema: uuidParam }) id: string, @Param('version', { schema: z.coerce.number().int().positive() }) version: number, @CurrentUser() user: AuthUser) {
      await this.allowed(id, user, 'read');
      return this.content.version(opts.entityType, id, version);
    }

    @Post(':id/versions/:version/restore')
    @AdminAccess(module, 'write')
    @HttpCode(200)
    restore(
      @Param('id', { schema: uuidParam }) id: string,
      @Param('version', { schema: z.coerce.number().int().positive() }) version: number,
      @CurrentUser() user: AuthUser,
    ) {
      // An old version may name another division: only central staff bring one back.
      centralOnly(user);
      return this.content.restore(opts.table as never, opts.entityType, module, id, version, user);
    }
  }

  Object.defineProperty(AdminCrudController, 'name', {
    value: `Admin${opts.entityType.replace(/(^|[._-])(\w)/g, (_, __, c: string) => c.toUpperCase())}Controller`,
  });
  return AdminCrudController;
}
