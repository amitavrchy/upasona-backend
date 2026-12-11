import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, getColumns, ilike, lte, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Database } from '../../db/database.js';
import { contentVersions, type AdminModule } from '../../db/core.schema.js';
import type { ContentStatus } from '../../db/columns.js';
import { isForeignKeyViolation, isUniqueViolation } from '../../db/errors.js';
import { PermissionsService } from '../../modules/rbac/permissions.service.js';
import type { AuthUser } from '../../modules/users/user.types.js';
import { decodeCursor, encodeCursor, type Page } from '../http/pagination.js';
import { RedisCache } from '../redis/redis.module.js';
import { ContentRegistry } from './content.registry.js';
import { requiredAction } from './workflow.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any> & { id: string };
type AnyTable = PgTable & Record<string, any>;

export interface ListOptions {
  limit: number;
  cursor?: string;
  status?: ContentStatus;
  q?: string;
  where?: SQL;
  searchColumns?: PgColumn[];
  /** Order by this column instead of updatedAt (e.g. a position column). */
  orderColumn?: PgColumn;
}

/**
 * Generic persistence for admin-managed tables: CRUD with owner stamps, the review
 * workflow, version snapshots and scheduled publishing. Feature modules call it with
 * their own table; public reads stay in the feature's own service.
 */
@Injectable()
export class ContentService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly permissions: PermissionsService,
    private readonly registry: ContentRegistry,
    private readonly cache: RedisCache,
  ) {}

  /** Drop the module's public read caches after any write. */
  private async changed(table: AnyTable | PgTable) {
    const reg = this.registry.byTable(table);
    if (reg) await this.cache.delPrefix(`pub:${reg.module}:`);
  }

  private col(table: AnyTable, name: string): PgColumn | undefined {
    return (getColumns(table) as Record<string, PgColumn>)[name];
  }

  async list(table: AnyTable, opts: ListOptions): Promise<Page<Row>> {
    const cols = getColumns(table) as Record<string, PgColumn>;
    const filters: (SQL | undefined)[] = [opts.where];
    if (opts.status && cols.status) filters.push(eq(cols.status, opts.status));
    if (opts.q && opts.searchColumns?.length) {
      const term = `%${opts.q.replace(/[%_]/g, '\\$&')}%`;
      filters.push(or(...opts.searchColumns.map((c) => ilike(sql`${c}::text`, term))));
    }

    const orderCol = opts.orderColumn ?? cols.updatedAt ?? cols.createdAt;
    const cursor = decodeCursor(opts.cursor);
    if (cursor && orderCol) {
      const [value, id] = cursor;
      if (opts.orderColumn) {
        filters.push(sql`(${orderCol}, ${cols.id}) > (${value}, ${id}::uuid)`);
      } else {
        filters.push(sql`(${orderCol}, ${cols.id}) < (${value}::timestamptz, ${id}::uuid)`);
      }
    }

    const rows = (await this.db
      .select()
      .from(table)
      .where(and(...filters))
      .orderBy(
        ...(opts.orderColumn ? [asc(orderCol!), asc(cols.id)] : [desc(orderCol!), desc(cols.id)]),
      )
      .limit(opts.limit + 1)) as Row[];

    const items = rows.slice(0, opts.limit);
    const last = items[items.length - 1];
    const orderKey = opts.orderColumn ? (opts.orderColumn as any).name ?? 'position' : 'updatedAt';
    const lastValue = last ? (last[camel(orderKey)] ?? last.updatedAt ?? last.createdAt) : null;
    return {
      items,
      nextCursor: rows.length > opts.limit && last ? encodeCursor([lastValue, last.id]) : null,
    };
  }

  async get(table: AnyTable, id: string): Promise<Row> {
    const [row] = (await this.db.select().from(table).where(eq((table as any).id, id))) as Row[];
    if (!row) throw new NotFoundException();
    return row;
  }

  async create(table: AnyTable, entityType: string, data: Record<string, unknown>, actor: AuthUser): Promise<Row> {
    const values: Record<string, unknown> = { ...data };
    if (this.col(table, 'createdBy')) values.createdBy = actor.id;
    if (this.col(table, 'updatedBy')) values.updatedBy = actor.id;
    if (this.col(table, 'status')) values.status = 'draft';
    const row = await this.write(() => this.db.insert(table).values(values as any).returning() as unknown as Promise<Row[]>);
    if (this.col(table, 'version')) await this.snapshot(entityType, row, actor, 'created');
    await this.changed(table);
    return row;
  }

  async update(
    table: AnyTable,
    entityType: string,
    module: AdminModule,
    id: string,
    data: Record<string, unknown>,
    actor: AuthUser,
  ): Promise<Row> {
    const current = await this.get(table, id);
    if (current.status === 'published' && !(await this.permissions.can(actor.role, module, 'publish'))) {
      throw new ForbiddenException('Editing published content needs publish permission');
    }
    const values: Record<string, unknown> = { ...data };
    delete values.status; // status changes go through transition()
    if (this.col(table, 'updatedBy')) values.updatedBy = actor.id;
    if (this.col(table, 'version')) values.version = sql`${(table as any).version} + 1`;
    const row = await this.write(
      () => this.db.update(table).set(values as any).where(eq((table as any).id, id)).returning() as unknown as Promise<Row[]>,
    );
    if (!row) throw new NotFoundException();
    if (this.col(table, 'version')) await this.snapshot(entityType, row, actor, 'updated');
    await this.changed(table);
    return row;
  }

  /**
   * Merge translations into a row's localized fields (translations permission, any status).
   * `fields` maps a localized column to the locales being set; other locales are kept.
   */
  async translate(entityType: string, id: string, fields: Record<string, Partial<Record<string, string>>>, actor: AuthUser): Promise<Row> {
    const reg = this.registry.get(entityType);
    if (!reg) throw new NotFoundException('Unknown content type');
    const table = reg.table as AnyTable;
    const current = await this.get(table, id);
    const values: Record<string, unknown> = {};
    for (const [field, texts] of Object.entries(fields)) {
      if (!reg.localizedFields.includes(field)) throw new BadRequestException(`${field} is not a translatable field`);
      const merged: Record<string, string> = { ...current[field] };
      for (const [locale, text] of Object.entries(texts)) {
        if (text?.trim()) merged[locale] = text.trim();
        else if (locale !== 'bn') delete merged[locale];
      }
      if (!merged.bn) throw new BadRequestException(`${field}: Bangla (bn) text is required`);
      values[field] = merged;
    }
    if (!Object.keys(values).length) return current;
    if (this.col(table, 'updatedBy')) values.updatedBy = actor.id;
    if (this.col(table, 'version')) values.version = sql`${table.version} + 1`;
    const [row] = (await this.db.update(table).set(values as any).where(eq(table.id, id)).returning()) as Row[];
    if (this.col(table, 'version')) await this.snapshot(entityType, row!, actor, 'translated');
    await this.changed(table);
    return row!;
  }

  async remove(table: AnyTable, id: string): Promise<void> {
    try {
      const rows = await this.db.delete(table).where(eq((table as any).id, id)).returning({ id: (table as any).id });
      if (!rows.length) throw new NotFoundException();
      await this.changed(table);
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new ConflictException('Still referenced by other records');
      throw error;
    }
  }

  async transition(
    table: AnyTable,
    entityType: string,
    module: AdminModule,
    id: string,
    to: ContentStatus,
    actor: AuthUser,
    opts: { note?: string; publishAt?: Date | null } = {},
  ): Promise<Row> {
    const current = await this.get(table, id);
    const from = current.status as ContentStatus;
    const action = requiredAction(from, to);
    if (!action) throw new BadRequestException(`Cannot move from ${from} to ${to}`);
    if (!(await this.permissions.can(actor.role, module, action))) {
      throw new ForbiddenException(`Moving to ${to} needs ${action} permission`);
    }

    const set: Record<string, unknown> = { status: to, updatedBy: actor.id };
    // "Publish later": stay approved with publishAt; the publisher job flips it when due.
    if (to === 'published' && opts.publishAt && opts.publishAt.getTime() > Date.now()) {
      set.status = 'approved';
      set.publishAt = opts.publishAt;
    } else if (to === 'published') {
      set.publishedAt = new Date();
      set.publishAt = null;
    }
    // Conditional on the status we checked, so two reviewers can't both move it.
    const [row] = (await this.db
      .update(table)
      .set(set as any)
      .where(and(eq((table as any).id, id), eq((table as any).status, from)))
      .returning()) as Row[];
    if (!row) throw new ConflictException('Status changed meanwhile, reload and retry');
    await this.snapshot(entityType, row, actor, opts.note ?? `${from} → ${row.status}`);
    await this.changed(table);
    return row;
  }

  versions(entityType: string, id: string) {
    return this.db
      .select({
        id: contentVersions.id,
        version: contentVersions.version,
        status: contentVersions.status,
        note: contentVersions.note,
        createdBy: contentVersions.createdBy,
        createdAt: contentVersions.createdAt,
      })
      .from(contentVersions)
      .where(and(eq(contentVersions.entityType, entityType), eq(contentVersions.entityId, id)))
      .orderBy(desc(contentVersions.version), desc(contentVersions.createdAt))
      .limit(100);
  }

  async version(entityType: string, id: string, version: number) {
    const [row] = await this.db
      .select()
      .from(contentVersions)
      .where(and(eq(contentVersions.entityType, entityType), eq(contentVersions.entityId, id), eq(contentVersions.version, version)))
      .orderBy(desc(contentVersions.createdAt))
      .limit(1);
    if (!row) throw new NotFoundException();
    return row;
  }

  /** Restore a snapshot's fields as a new version (status unchanged). */
  async restore(table: AnyTable, entityType: string, module: AdminModule, id: string, version: number, actor: AuthUser) {
    const snap = (await this.version(entityType, id, version)).snapshot as Record<string, unknown>;
    const omit = new Set(['id', 'status', 'version', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'publishedAt', 'publishAt']);
    const data = Object.fromEntries(Object.entries(snap).filter(([k]) => !omit.has(k) && this.col(table, k)));
    for (const [k, v] of Object.entries(data)) {
      const column = this.col(table, k) as any;
      if (typeof v === 'string' && column?.columnType?.includes('Timestamp')) data[k] = new Date(v);
    }
    return this.update(table, entityType, module, id, data, actor);
  }

  /** Publisher job: approved items whose publishAt has come become published. */
  async publishDue(): Promise<number> {
    let count = 0;
    for (const reg of this.registry.all()) {
      if (!reg.workflow) continue;
      const t = reg.table as AnyTable;
      const rows = await this.db
        .update(t)
        .set({ status: 'published', publishedAt: new Date(), publishAt: null } as any)
        .where(and(eq(t.status, 'approved'), lte(t.publishAt, new Date())))
        .returning({ id: t.id });
      count += rows.length;
      if (rows.length) await this.changed(t);
    }
    return count;
  }

  private async snapshot(entityType: string, row: Row, actor: AuthUser, note: string) {
    await this.db.insert(contentVersions).values({
      entityType,
      entityId: row.id,
      version: Number(row.version ?? 1),
      status: String(row.status ?? 'n/a'),
      snapshot: row,
      note,
      createdBy: actor.id,
    });
  }

  private async write(op: () => Promise<Row[]>): Promise<Row> {
    try {
      const [row] = await op();
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('A record with the same unique value exists');
      if (isForeignKeyViolation(error)) throw new BadRequestException('A referenced record does not exist');
      throw error;
    }
  }
}

function camel(name: string) {
  return name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
