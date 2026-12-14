import { currentTenant, runInTenant, schemaFor, tenantJobId, withTenant, withTenantQuery, MAIN } from './tenant-context.js';
import { tenantStatements } from './tenant-migrator.js';
import { featureOfPath } from './tenant-routes.js';

const ctx = { code: 'shanti', schema: 't_shanti', tenant: null };

describe('tenancy', () => {
  it('rewrites a migration for a tenant schema and leaves platform objects out', () => {
    const migration = [
      'CREATE SCHEMA "platform";',
      'CREATE TABLE "devices" ("platform" text NOT NULL);',
      'CREATE TABLE "platform"."tenants" ("id" uuid);',
      'CREATE SEQUENCE "public"."member_no_seq" START WITH 1;',
    ].join('\n--> statement-breakpoint\n');
    expect(tenantStatements(migration, 't_x')).toEqual(['CREATE TABLE "devices" ("platform" text NOT NULL);', 'CREATE SEQUENCE "t_x"."member_no_seq" START WITH 1;']);
  });

  it('maps request paths to the feature that owns them', () => {
    expect(featureOfPath('/forum/posts?x=1')).toBe('forum');
    expect(featureOfPath('/me/membership/payments')).toBe('membership');
    expect(featureOfPath('/chat/ask')).toBe('chatbot');
    expect(featureOfPath('/admin/forum/reports')).toBeNull();
    expect(featureOfPath('/admin/messaging/recipients')).toBe('messaging');
    expect(featureOfPath('/me')).toBeNull();
    expect(featureOfPath('/auth/otp/request')).toBeNull();
  });

  it('carries the tenant into jobs and links', () => {
    expect(currentTenant()).toBe(MAIN);
    expect(withTenant({ a: 1 })).toEqual({ a: 1 });
    expect(tenantJobId('x')).toBe('x');
    runInTenant(ctx, () => {
      expect(withTenant({ a: 1 })).toEqual({ a: 1, __tenant: 'shanti' });
      expect(tenantJobId('x')).toBe('t-shanti-x');
      expect(withTenantQuery('https://api/x')).toBe('https://api/x?tenant=shanti');
      expect(withTenantQuery('https://api/x?s=1')).toBe('https://api/x?s=1&tenant=shanti');
    });
    expect(schemaFor('shanti-sangha')).toBe('t_shanti_sangha');
    expect(() => schemaFor('Bad Code')).toThrow();
  });
});
