import { Body, Controller, Get, NotFoundException, Param, Patch, Query } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { and, desc, eq, getColumns, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Database } from '../../db/database.js';
import { AdminAccess } from '../../modules/rbac/admin-access.decorator.js';
import { AdminPolicy } from '../../modules/rbac/admin.policy.js';
import { PermissionsService } from '../../modules/rbac/permissions.service.js';
import type { AuthUser } from '../../modules/users/user.types.js';
import { decodeCursor, encodeCursor } from '../http/pagination.js';
import { LOCALES } from '../localized.js';
import { ContentRegistry, type ContentTypeRegistration } from './content.registry.js';
import { ContentService } from './content.service.js';

const reviewQuery = z.object({ entityType: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) });
const translationsQuery = z.object({
  entityType: z.string().min(1).max(60),
  locale: z.enum(LOCALES).exclude(['bn']).default('en'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});
const summaryQuery = z.object({ locale: z.enum(LOCALES).exclude(['bn']).default('en') });
const translateBody = z.object({ fields: z.record(z.string(), z.partialRecord(z.enum(LOCALES), z.string().max(20_000))) });
const entityParam = z.string().min(1).max(60);

type Row = Record<string, unknown> & { id: string };

/**
 * Cross-module content views for the admin panel: the registered content types, one review
 * queue over every workflow table, and translation management (missing locales and edits).
 */
@ApiTags('admin:content')
@ApiBearerAuth()
@Controller('admin/content')
export class ContentAdminController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly registry: ContentRegistry,
    private readonly content: ContentService,
    private readonly permissions: PermissionsService,
  ) {}

  /** Content types the caller can read, with their admin path and translatable fields. */
  @Get('types')
  @Can(AdminPolicy, 'staff')
  async types(@CurrentUser() user: AuthUser) {
    const readable = await this.readable(user);
    return readable.map(({ table: _table, ...reg }) => reg);
  }

  /** Items waiting in review across every module the caller may review, newest first. */
  @Get('review')
  @Can(AdminPolicy, 'staff')
  async review(@CurrentUser() user: AuthUser, @Query({ schema: reviewQuery }) q: z.infer<typeof reviewQuery>) {
    const types = (await this.readable(user, 'review')).filter((r) => r.workflow && (!q.entityType || r.entityType === q.entityType));
    const batches = await Promise.all(
      types.map(async (reg) => {
        const cols = getColumns(reg.table) as Record<string, PgColumn>;
        const rows = (await this.db
          .select()
          .from(reg.table)
          .where(eq(cols.status!, 'review'))
          .orderBy(desc(cols.updatedAt!))
          .limit(q.limit)) as Row[];
        return rows.map((row) => ({
          entityType: reg.entityType,
          module: reg.module,
          path: reg.path ?? null,
          id: row.id,
          label: this.label(reg, row),
          version: row.version ?? null,
          updatedAt: row.updatedAt as Date,
          updatedBy: (row.updatedBy as string | null) ?? null,
        }));
      }),
    );
    return batches
      .flat()
      .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
      .slice(0, q.limit);
  }

  /** Per content type: how many items lack the locale in at least one translatable field. */
  @Get('translations/summary')
  @AdminAccess('translations', 'read')
  async summary(@Query({ schema: summaryQuery }) q: z.infer<typeof summaryQuery>) {
    const types = this.registry.all().filter((r) => r.localizedFields.length);
    return Promise.all(
      types.map(async (reg) => {
        const [row] = await this.db
          .select({ total: sql<number>`count(*)::int`, missing: sql<number>`count(*) filter (where ${this.missing(reg, q.locale)})::int` })
          .from(reg.table);
        return { entityType: reg.entityType, module: reg.module, path: reg.path ?? null, fields: reg.localizedFields, total: row?.total ?? 0, missing: row?.missing ?? 0 };
      }),
    );
  }

  /** Items of one type missing the locale, with their translatable fields in every language. */
  @Get('translations')
  @AdminAccess('translations', 'read')
  async translations(@Query({ schema: translationsQuery }) q: z.infer<typeof translationsQuery>) {
    const reg = this.type(q.entityType);
    const cols = getColumns(reg.table) as Record<string, PgColumn>;
    const filters: (SQL | undefined)[] = [this.missing(reg, q.locale)];
    const cursor = decodeCursor(q.cursor);
    if (cursor) filters.push(sql`${cols.id} > ${cursor[1]}::uuid`);
    const rows = (await this.db
      .select()
      .from(reg.table)
      .where(and(...filters))
      .orderBy(cols.id!)
      .limit(q.limit + 1)) as Row[];
    const items = rows.slice(0, q.limit).map((row) => ({
      id: row.id,
      label: this.label(reg, row),
      status: (row.status as string | undefined) ?? null,
      fields: Object.fromEntries(reg.localizedFields.map((f) => [f, row[f] ?? null])),
    }));
    const last = items[items.length - 1];
    return { fields: reg.localizedFields, items, nextCursor: rows.length > q.limit && last ? encodeCursor(['', last.id]) : null };
  }

  /** Save translations for one item; only the given locales change. */
  @Patch('translations/:entityType/:id')
  @AdminAccess('translations', 'write')
  async translate(
    @Param('entityType', { schema: entityParam }) entityType: string,
    @Param('id', { schema: z.uuid() }) id: string,
    @Body({ schema: translateBody }) body: z.infer<typeof translateBody>,
    @CurrentUser() user: AuthUser,
  ) {
    this.type(entityType);
    return this.content.translate(entityType, id, body.fields as Record<string, Record<string, string>>, user);
  }

  private type(entityType: string): ContentTypeRegistration {
    const reg = this.registry.get(entityType);
    if (!reg || !reg.localizedFields.length) throw new NotFoundException('Unknown content type');
    return reg;
  }

  private async readable(user: AuthUser, action: 'read' | 'review' = 'read') {
    const perms = await this.permissions.forRole(user.role);
    return this.registry.all().filter((r) => perms[r.module]?.includes(action));
  }

  /** SQL: some localized field has Bangla text but no text in `locale`. */
  private missing(reg: ContentTypeRegistration, locale: string): SQL {
    const cols = getColumns(reg.table as PgTable) as Record<string, PgColumn>;
    return or(...reg.localizedFields.map((f) => sql`(${cols[f]} is not null and coalesce(${cols[f]}->>'bn', '') <> '' and coalesce(${cols[f]}->>${locale}, '') = '')`))!;
  }

  private label(reg: ContentTypeRegistration, row: Row): string {
    const raw = row[reg.labelField ?? 'title'] ?? row.name ?? row.slug ?? row.id;
    if (raw && typeof raw === 'object') {
      const text = raw as Record<string, string | undefined>;
      return text.en || text.bn || row.id;
    }
    return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : row.id;
  }
}
