import { Body, Controller, Get, HttpCode, Module, NotFoundException, Param, Patch, Post, Query, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public } from '@nestjs/authentication';
import { z } from 'zod';
import { optionalLocalizedText } from '../../common/localized.js';
import { currentTenant } from '../../common/tenancy/tenant-context.js';
import { CONTENT_TABLES } from '../../common/tenancy/tenant-routes.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { AdminAccess } from '../rbac/admin-access.decorator.js';
import type { AuthUser } from '../users/user.types.js';
import { TenantMiddleware } from './tenant.middleware.js';
import { TENANT_FEATURES, TENANT_STAFF_ROLES } from './tenants.schema.js';
import { TenantsService } from './tenants.service.js';

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'A colour like #c2410c');
const url = z.url().max(1000);
const optionalText = (max: number) => z.string().trim().max(max).optional();

const branding = z.object({
  appName: z.string().trim().min(1).max(40),
  title: optionalLocalizedText.optional(),
  tagline: optionalLocalizedText.optional(),
  about: optionalLocalizedText.optional(),
  logoUrl: url.optional(),
  iconUrl: url.optional(),
  primaryColor: color.optional(),
  secondaryColor: color.optional(),
  defaultLanguage: z.enum(['bn', 'en', 'hi']).optional(),
  contact: z
    .object({
      phone: optionalText(40),
      whatsapp: optionalText(40),
      email: z.email().optional(),
      address: optionalText(500),
      website: url.optional(),
      facebook: url.optional(),
      mapUrl: url.optional(),
    })
    .optional(),
});

const features = z.partialRecord(z.enum(TENANT_FEATURES), z.boolean());
const roles = z.partialRecord(z.enum(TENANT_STAFF_ROLES), z.boolean());
const messaging = z.object({
  sms: z.boolean(),
  whatsapp: z.boolean(),
  moderators: z.boolean(),
  countryCode: z.string().regex(/^\d{1,4}$/, 'Digits only, e.g. 880'),
  signature: optionalText(200),
});
const build = z.object({
  androidPackage: z
    .string()
    .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, 'Like org.example.app')
    .optional(),
  iosBundleId: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/, 'Like org.example.app')
    .optional(),
});

const createSchema = z.object({
  code: z.string().trim().toLowerCase(),
  name: z.string().trim().min(2).max(120),
  branding,
  features: features.optional(),
  roles: roles.optional(),
  messaging: messaging.partial().optional(),
  build: build.optional(),
  discoverable: z.boolean().optional(),
  note: z.string().max(2000).nullable().optional(),
  copyContent: z.array(z.enum(TENANT_FEATURES)).max(TENANT_FEATURES.length).optional(),
  admin: z.object({ email: z.email().optional(), phone: z.string().trim().min(6).max(20).optional(), name: optionalText(120) }).optional(),
});

const updateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  branding: branding.partial().optional(),
  features: features.optional(),
  roles: roles.optional(),
  messaging: messaging.partial().optional(),
  build: build.optional(),
  discoverable: z.boolean().optional(),
  note: z.string().max(2000).nullable().optional(),
});

const copySchema = z.object({ features: z.array(z.enum(TENANT_FEATURES)).min(1) });
const staffSchema = z.object({
  email: z.email().optional(),
  phone: z.string().trim().min(6).max(20).optional(),
  name: optionalText(120),
  role: z.enum(TENANT_STAFF_ROLES),
});
const staffRoleSchema = z.object({ role: z.enum(['user', ...TENANT_STAFF_ROLES]) });
const uuid = z.uuid();

/** Organisations (tenants) and their apps: main-app super admins only (AdminPolicy refuses 'tenants' inside a tenant). */
@ApiTags('admin: tenants')
@Controller('admin/tenants')
export class TenantsAdminController {
  constructor(private readonly tenants: TenantsService) {}

  @Get('meta')
  @AdminAccess('tenants', 'read')
  meta() {
    return { features: TENANT_FEATURES, staffRoles: TENANT_STAFF_ROLES, copyable: TENANT_FEATURES.filter((f) => CONTENT_TABLES[f]) };
  }

  @Get()
  @AdminAccess('tenants', 'read')
  list() {
    return this.tenants.list();
  }

  @Post()
  @HttpCode(201)
  @AdminAccess('tenants', 'write')
  create(@CurrentUser() user: AuthUser, @Body({ schema: createSchema }) b: z.infer<typeof createSchema>) {
    return this.tenants.create(user.id, b);
  }

  @Get(':id')
  @AdminAccess('tenants', 'read')
  detail(@Param('id', { schema: uuid }) id: string) {
    return this.tenants.detail(id);
  }

  @Patch(':id')
  @AdminAccess('tenants', 'write')
  update(@Param('id', { schema: uuid }) id: string, @Body({ schema: updateSchema }) b: z.infer<typeof updateSchema>) {
    return this.tenants.update(id, b);
  }

  @Post(':id/migrate')
  @HttpCode(200)
  @AdminAccess('tenants', 'write')
  migrate(@Param('id', { schema: uuid }) id: string) {
    return this.tenants.migrate(id);
  }

  @Post(':id/copy-content')
  @HttpCode(200)
  @AdminAccess('tenants', 'write')
  copy(@Param('id', { schema: uuid }) id: string, @Body({ schema: copySchema }) b: z.infer<typeof copySchema>) {
    return this.tenants.copyContentById(id, b.features);
  }

  @Get(':id/staff')
  @AdminAccess('tenants', 'read')
  staff(@Param('id', { schema: uuid }) id: string) {
    return this.tenants.staff(id);
  }

  @Post(':id/staff')
  @HttpCode(201)
  @AdminAccess('tenants', 'write')
  addStaff(@Param('id', { schema: uuid }) id: string, @Body({ schema: staffSchema }) b: z.infer<typeof staffSchema>) {
    return this.tenants.addStaff(id, b);
  }

  @Patch(':id/staff/:userId')
  @AdminAccess('tenants', 'write')
  setRole(@Param('id', { schema: uuid }) id: string, @Param('userId', { schema: uuid }) userId: string, @Body({ schema: staffRoleSchema }) b: z.infer<typeof staffRoleSchema>) {
    return this.tenants.setStaffRole(id, userId, b.role);
  }
}

@ApiTags('tenants')
@Controller()
export class TenantsPublicController {
  constructor(private readonly tenants: TenantsService) {}

  /** The organisation this request runs for (X-Tenant), as the tenant app shows it. */
  @Get('tenant')
  @Public()
  current() {
    const { tenant } = currentTenant();
    if (!tenant) throw new NotFoundException('Send the X-Tenant header with an organisation code');
    return this.tenants.publicConfig(tenant);
  }

  /** Organisations that chose to be listed, for the tenant app's "find your organisation" screen. */
  @Get('tenants/discover')
  @Public()
  discover(@Query('q') q?: string) {
    return this.tenants.discover(typeof q === 'string' ? q.trim().slice(0, 80) : undefined);
  }

  @Get('tenants/:code')
  @Public()
  async byCode(@Param('code') code: string) {
    return this.tenants.publicConfig(await this.tenants.byCode(code.toLowerCase()));
  }

  @Get('tenants/:code/build')
  @Public()
  build(@Param('code') code: string) {
    return this.tenants.buildConfig(code.toLowerCase());
  }
}

@Module({
  imports: [RbacModule],
  controllers: [TenantsAdminController, TenantsPublicController],
  providers: [TenantsService, TenantMiddleware],
  exports: [TenantsService],
})
export class TenantsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes('*path');
  }
}
