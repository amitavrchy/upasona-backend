import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, asc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { DbRouter } from '../../common/tenancy/db-router.js';
import { contextFor, runInTenant, schemaFor, TENANT_CODE } from '../../common/tenancy/tenant-context.js';
import { TenantDirectory } from '../../common/tenancy/tenant-directory.js';
import { listMigrations, migrateTenantSchema } from '../../common/tenancy/tenant-migrator.js';
import { CONTENT_TABLES } from '../../common/tenancy/tenant-routes.js';
import { users, type UserRole } from '../../db/core.schema.js';
import { isUniqueViolation } from '../../db/errors.js';
import { PermissionsService } from '../rbac/permissions.service.js';
import {
  featureOn,
  TENANT_FEATURES,
  tenants,
  type Tenant,
  type TenantBranding,
  type TenantBuild,
  type TenantFeature,
  type TenantMessaging,
  type TenantStaffRole,
  type TenantStatus,
} from './tenants.schema.js';

export interface CreateTenantInput {
  code: string;
  name: string;
  branding: TenantBranding;
  features?: Partial<Record<TenantFeature, boolean>>;
  roles?: Partial<Record<TenantStaffRole, boolean>>;
  messaging?: Partial<TenantMessaging>;
  build?: TenantBuild;
  discoverable?: boolean;
  note?: string | null;
  /** Features whose content is copied from the main app into the new tenant. */
  copyContent?: TenantFeature[];
  /** The tenant's first admin (signs in to the tenant app or admin panel with this email/phone). */
  admin?: { email?: string; phone?: string; name?: string };
}

export type UpdateTenantInput = Partial<Omit<CreateTenantInput, 'code' | 'copyContent' | 'admin' | 'branding'>> & {
  branding?: Partial<TenantBranding>;
  status?: Exclude<TenantStatus, 'provisioning'>;
};

const DEFAULT_MESSAGING: TenantMessaging = { sms: true, whatsapp: true, moderators: true, countryCode: '880' };

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);

  constructor(
    private readonly router: DbRouter,
    private readonly directory: TenantDirectory,
    private readonly permissions: PermissionsService,
  ) {}

  private get db() {
    // Always the main database: the registry is platform data whatever context we're called in.
    return this.router.main;
  }

  async list() {
    const rows = await this.db.select().from(tenants).orderBy(asc(tenants.name));
    return Promise.all(rows.map(async (t) => ({ ...t, stats: t.status === 'provisioning' ? null : await this.stats(t).catch(() => null) })));
  }

  async get(id: string) {
    const [t] = await this.db.select().from(tenants).where(eq(tenants.id, id));
    if (!t) throw new NotFoundException('Organisation not found');
    return t;
  }

  async detail(id: string) {
    const t = await this.get(id);
    const latest = listMigrations().at(-1)?.name ?? null;
    return { ...t, stats: await this.stats(t).catch(() => null), upToDate: t.lastMigration === latest, latestMigration: latest };
  }

  private async stats(t: Tenant) {
    const db = this.router.forSchema(t.schemaName);
    const res = await db.execute<{ users: number; staff: number; members: number; active7d: number }>(sql`
      select (select count(*)::int from users where not platform_staff) as users,
             (select count(*)::int from users where role <> 'user' and not platform_staff and not disabled) as staff,
             (select count(*)::int from memberships where status = 'active') as members,
             (select count(*)::int from users where not platform_staff and last_active_at > now() - interval '7 days') as "active7d"`);
    return res.rows[0];
  }

  async create(adminId: string, input: CreateTenantInput) {
    const code = input.code.trim().toLowerCase();
    if (!TENANT_CODE.test(code)) throw new BadRequestException('Code: 3–30 lowercase letters, digits or dashes, starting with a letter');
    const schemaName = schemaFor(code);
    let row: Tenant;
    try {
      [row] = await this.db
        .insert(tenants)
        .values({
          code,
          schemaName,
          name: input.name,
          status: 'provisioning',
          branding: input.branding,
          features: Object.fromEntries(TENANT_FEATURES.map((f) => [f, input.features?.[f] ?? true])),
          roles: { super_admin: true, editor: true, moderator: true, content_reviewer: true, ...input.roles },
          messaging: { ...DEFAULT_MESSAGING, ...input.messaging },
          build: input.build ?? {},
          discoverable: input.discoverable ?? false,
          note: input.note ?? null,
          createdBy: adminId,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('An organisation with this code already exists');
      throw error;
    }
    try {
      await this.provision(row, input.copyContent ?? []);
      if (input.admin && (input.admin.email || input.admin.phone)) await this.addStaff(row.id, { ...input.admin, role: 'super_admin' });
    } catch (error) {
      // Leave nothing half made: the schema and the row go, so the same code can be tried again.
      this.logger.error(`Provisioning ${code} failed`, (error as Error).stack);
      await this.router.forget(schemaName);
      await this.db.execute(sql.raw(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`));
      await this.db.delete(tenants).where(eq(tenants.id, row.id));
      this.directory.forget(code);
      throw error;
    }
    return this.detail(row.id);
  }

  /** Make the schema, seed permissions, copy chosen content, then open the tenant. */
  private async provision(t: Tenant, copy: TenantFeature[]) {
    await migrateTenantSchema(this.router.mainPool, t.schemaName);
    await runInTenant(contextFor(t), () => this.permissions.seedDefaults());
    if (copy.length) await this.copyContent(t, copy);
    await this.db
      .update(tenants)
      .set({ status: 'active', lastMigration: listMigrations().at(-1)?.name ?? null })
      .where(eq(tenants.id, t.id));
    this.directory.forget(t.code);
  }

  async update(id: string, input: UpdateTenantInput) {
    const t = await this.get(id);
    const [row] = await this.db
      .update(tenants)
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.status !== undefined && t.status !== 'provisioning' && { status: input.status }),
        ...(input.branding && { branding: { ...t.branding, ...input.branding } }),
        ...(input.features && { features: { ...t.features, ...input.features } }),
        ...(input.roles && { roles: { ...t.roles, ...input.roles } }),
        ...(input.messaging && { messaging: { ...t.messaging, ...input.messaging } }),
        ...(input.build && { build: { ...t.build, ...input.build } }),
        ...(input.discoverable !== undefined && { discoverable: input.discoverable }),
        ...(input.note !== undefined && { note: input.note }),
      })
      .where(eq(tenants.id, id))
      .returning();
    this.directory.forget(t.code);
    return row;
  }

  /** Bring a tenant's schema up to the latest migration (the release step does this for all). */
  async migrate(id: string) {
    const t = await this.get(id);
    const applied = await migrateTenantSchema(this.router.mainPool, t.schemaName);
    await this.db
      .update(tenants)
      .set({ lastMigration: listMigrations().at(-1)?.name ?? null })
      .where(eq(tenants.id, id));
    return { applied };
  }

  /**
   * Copy content tables of the chosen features from the main app. Only empty tables are filled,
   * so running it again (or for another feature later) never duplicates anything. References to
   * people (created_by and the like) and to tables not copied become null; a row that can't
   * exist without a missing parent is left out with its table.
   */
  async copyContent(t: Tenant, features: TenantFeature[]) {
    const wanted = new Set([...(CONTENT_TABLES.base ?? []), ...features.flatMap((f) => CONTENT_TABLES[f] ?? [])]);
    const client = await this.router.mainPool.connect();
    const copied: Record<string, number> = {};
    try {
      const fkRes = await client.query<{ tbl: string; col: string; ref: string; nn: boolean }>(`
        select c.relname as tbl, a.attname as col, f.relname as ref, a.attnotnull as nn
        from pg_constraint k
        join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
        join pg_class f on f.oid = k.confrelid
        join pg_attribute a on a.attrelid = c.oid and a.attnum = k.conkey[1]
        where k.contype = 'f' and n.nspname = 'public'`);
      const fks = new Map<string, { col: string; ref: string; nn: boolean }[]>();
      for (const r of fkRes.rows) (fks.get(r.tbl) ?? fks.set(r.tbl, []).get(r.tbl)!).push(r);
      // Drop tables that need a parent we aren't copying, until nothing changes.
      for (let changed = true; changed; ) {
        changed = false;
        for (const tbl of wanted) {
          if ((fks.get(tbl) ?? []).some((f) => f.nn && f.ref !== tbl && !wanted.has(f.ref))) {
            wanted.delete(tbl);
            changed = true;
          }
        }
      }
      // Parents before children.
      const order: string[] = [];
      const visit = (tbl: string, path: Set<string>) => {
        if (order.includes(tbl) || path.has(tbl)) return;
        path.add(tbl);
        for (const f of fks.get(tbl) ?? []) if (wanted.has(f.ref) && f.ref !== tbl) visit(f.ref, path);
        order.push(tbl);
      };
      for (const tbl of wanted) visit(tbl, new Set());

      const enums = new Set(
        (await client.query<{ typname: string }>(`select t.typname from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = 'public' and t.typtype = 'e'`)).rows.map(
          (r) => r.typname,
        ),
      );
      await client.query('BEGIN');
      for (const tbl of order) {
        const has = await client.query(`select exists (select 1 from "${t.schemaName}"."${tbl}") as has`);
        if ((has.rows[0] as { has: boolean }).has) continue;
        const cols = (
          await client.query<{ column_name: string; data_type: string; udt_name: string }>(
            `select column_name, data_type, udt_name from information_schema.columns
             where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER' order by ordinal_position`,
            [tbl],
          )
        ).rows;
        const nulled = new Set((fks.get(tbl) ?? []).filter((f) => f.ref !== tbl && !wanted.has(f.ref)).map((f) => f.col));
        const list = cols.map((c) => `"${c.column_name}"`).join(', ');
        // Each schema has its own enum types: go through text to the tenant's.
        const value = (c: (typeof cols)[number]) => {
          if (nulled.has(c.column_name)) return 'NULL';
          if (enums.has(c.udt_name)) return `"${c.column_name}"::text::"${t.schemaName}"."${c.udt_name}"`;
          if (c.data_type === 'ARRAY' && enums.has(c.udt_name.slice(1))) return `"${c.column_name}"::text[]::"${t.schemaName}"."${c.udt_name.slice(1)}"[]`;
          return `"${c.column_name}"`;
        };
        const select = cols.map(value).join(', ');
        // Pandits linked to an account are people of the main app (e.g. its members serving as purohit), not content.
        const only = tbl === 'pandits' ? ' WHERE user_id IS NULL' : '';
        const res = await client.query(`INSERT INTO "${t.schemaName}"."${tbl}" (${list}) SELECT ${select} FROM public."${tbl}"${only}`);
        copied[tbl] = res.rowCount ?? 0;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    // Public read caches of the tenant may hold "empty" answers from before.
    return { copied };
  }

  async copyContentById(id: string, features: TenantFeature[]) {
    return this.copyContent(await this.get(id), features);
  }

  // ---------- staff of a tenant ----------

  private async inTenant<T>(id: string, fn: (t: Tenant) => Promise<T>) {
    const t = await this.get(id);
    if (t.status === 'provisioning') throw new ConflictException('This organisation is still being set up');
    return runInTenant(contextFor(t), () => fn(t));
  }

  staff(id: string) {
    return this.inTenant(id, () =>
      this.router
        .current()
        .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, role: users.role, lastActiveAt: users.lastActiveAt, disabled: users.disabled })
        .from(users)
        .where(and(ne(users.role, 'user'), eq(users.platformStaff, false)))
        .orderBy(users.role, users.name),
    );
  }

  /** Give someone a staff role in the tenant, creating their account (by email/phone) if needed. */
  addStaff(id: string, input: { email?: string; phone?: string; name?: string; role: TenantStaffRole }) {
    if (!input.email && !input.phone) throw new BadRequestException('Give an email or phone number');
    return this.inTenant(id, async () => {
      const db = this.router.current();
      const email = input.email?.toLowerCase();
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(
          and(eq(users.platformStaff, false), or(email ? eq(users.email, email) : undefined, input.phone ? eq(users.phone, input.phone) : undefined)),
        );
      if (existing) {
        const [u] = await db.update(users).set({ role: input.role, disabled: false }).where(eq(users.id, existing.id)).returning({ id: users.id, role: users.role });
        return u;
      }
      const [u] = await db
        .insert(users)
        .values({ email: email ?? null, phone: input.phone ?? null, name: input.name ?? null, role: input.role })
        .returning({ id: users.id, role: users.role });
      return u;
    });
  }

  setStaffRole(id: string, userId: string, role: UserRole) {
    return this.inTenant(id, async () => {
      const [u] = await this.router.current().update(users)
        .set({ role })
        .where(and(eq(users.id, userId), eq(users.platformStaff, false)))
        .returning({ id: users.id, role: users.role });
      if (!u) throw new NotFoundException('User not found in this organisation');
      return u;
    });
  }

  // ---------- public ----------

  /** What the tenant app needs to dress itself: names, colours, contact details and which features are on. */
  publicConfig(t: Tenant) {
    return {
      code: t.code,
      name: t.name,
      status: t.status,
      branding: t.branding,
      features: Object.fromEntries(TENANT_FEATURES.map((f) => [f, featureOn(t, f)])) as Record<TenantFeature, boolean>,
      messaging: { sms: t.messaging.sms, whatsapp: t.messaging.whatsapp },
    };
  }

  async byCode(code: string) {
    const t = TENANT_CODE.test(code) ? await this.directory.byCode(code) : null;
    if (!t || t.status === 'provisioning') throw new NotFoundException('No organisation with this code');
    return t;
  }

  async discover(q?: string) {
    const term = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const rows = await this.db
      .select()
      .from(tenants)
      .where(and(eq(tenants.discoverable, true), eq(tenants.status, 'active'), term ? or(ilike(tenants.name, term), ilike(tenants.code, term)) : undefined))
      .orderBy(asc(tenants.name))
      .limit(50);
    return rows.map((t) => ({ code: t.code, name: t.name, appName: t.branding.appName, tagline: t.branding.tagline ?? null, logoUrl: t.branding.logoUrl ?? null }));
  }

  /** Values a white-label build of the tenant app is made with (see the mobile app's tool/tenant_build.sh). */
  async buildConfig(code: string) {
    const t = await this.byCode(code);
    return {
      code: t.code,
      appName: t.branding.appName,
      androidPackage: t.build.androidPackage ?? null,
      iosBundleId: t.build.iosBundleId ?? null,
      primaryColor: t.branding.primaryColor ?? null,
      iconUrl: t.branding.iconUrl ?? t.branding.logoUrl ?? null,
    };
  }
}
