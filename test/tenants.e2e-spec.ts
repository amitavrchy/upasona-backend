import { sql } from 'drizzle-orm';
import { currentTenant } from '../src/common/tenancy/tenant-context.js';
import { TenantJobs } from '../src/common/tenancy/tenant-directory.js';
import { createTestApp, signUp, type TestContext } from './helpers.js';

const CODE = 'shanti-sangha';
const SCHEMA = 't_shanti_sangha';
const T = { 'X-Tenant': CODE };
const en = (s: string) => ({ bn: s, en: s });

describe('Organisations (multi-tenant) (e2e)', () => {
  let ctx: TestContext;
  let platformAdmin: Awaited<ReturnType<typeof signUp>>;
  let mainUser: Awaited<ReturnType<typeof signUp>>;
  let tenantId: string;

  /** Sign up inside the tenant (OTP with the X-Tenant header). */
  async function tenantSignUp(email: string, role?: string) {
    await ctx.http().post('/auth/otp/request').set(T).send({ channel: 'email', destination: email }).expect(200);
    const res = await ctx.http().post('/auth/otp/verify').set(T).send({ channel: 'email', destination: email, code: '000000', name: email.split('@')[0] }).expect(200);
    if (role) await ctx.db.execute(sql.raw(`update "${SCHEMA}".users set role = '${role}' where id = '${res.body.user.id as string}'`));
    return { id: res.body.user.id as string, auth: { Authorization: `Bearer ${res.body.accessToken as string}`, ...T } };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    platformAdmin = await signUp(ctx, { role: 'super_admin' });
    mainUser = await signUp(ctx);
    // Main-app content: a region and a quiz category get copied, a baby name (names not chosen) doesn't.
    await ctx.db.execute(sql`insert into regions (code, name, country, timezone, latitude, longitude, is_default) values ('dhaka', ${JSON.stringify(en('Dhaka'))}::jsonb, 'BD', 'Asia/Dhaka', 23.8, 90.4, true)`);
    await ctx.db.execute(sql`insert into quiz_categories (slug, name) values ('gita', ${JSON.stringify(en('Gita'))}::jsonb)`);
    await ctx.db.execute(sql`insert into baby_names (latin, gender, meaning) values ('Arjun', 'boy', ${JSON.stringify(en('Bright'))}::jsonb)`);
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('a main-app super admin creates an organisation: its own schema, chosen content, first admin', async () => {
    await ctx.http().post('/admin/tenants').set(mainUser.auth).send({}).expect(403);
    await ctx.http().post('/admin/tenants').set(platformAdmin.auth).send({ code: 'Bad Code', name: 'x', branding: { appName: 'x' } }).expect(400);
    const created = await ctx
      .http()
      .post('/admin/tenants')
      .set(platformAdmin.auth)
      .send({
        code: CODE,
        name: 'Shanti Sangha',
        branding: { appName: 'Shanti', title: en('Shanti Sangha'), primaryColor: '#7c3aed', contact: { phone: '+8801711111111' } },
        features: { forum: false },
        copyContent: ['quiz'],
        discoverable: true,
        admin: { email: 'head@shanti.test', name: 'Head' },
        build: { androidPackage: 'org.shanti.app' },
      });
    expect(created.status).toBe(201);
    tenantId = created.body.id;
    expect(created.body).toMatchObject({ code: CODE, schemaName: SCHEMA, status: 'active', upToDate: true, stats: { users: 1, staff: 1, members: 0 } });
    expect(created.body.features).toMatchObject({ forum: false, membership: true, messaging: true });
    await ctx.http().post('/admin/tenants').set(platformAdmin.auth).send({ code: CODE, name: 'Again', branding: { appName: 'x' } }).expect(409);

    const counts = await ctx.db.execute<{ regions: number; quiz: number; names: number; perms: number }>(
      sql.raw(`select (select count(*)::int from "${SCHEMA}".regions) regions, (select count(*)::int from "${SCHEMA}".quiz_categories) quiz,
                      (select count(*)::int from "${SCHEMA}".baby_names) names, (select count(*)::int from "${SCHEMA}".role_permissions) perms`),
    );
    expect(counts.rows[0]).toMatchObject({ regions: 1, quiz: 1, names: 0 });
    expect(counts.rows[0].perms).toBeGreaterThan(0);
    // Copying again fills only empty tables.
    const again = await ctx.http().post(`/admin/tenants/${tenantId}/copy-content`).set(platformAdmin.auth).send({ features: ['quiz', 'names'] }).expect(200);
    expect(again.body.copied).toMatchObject({ baby_names: 1 });
    expect(again.body.copied).not.toHaveProperty('quiz_categories');
    expect((await ctx.http().post(`/admin/tenants/${tenantId}/migrate`).set(platformAdmin.auth).expect(200)).body).toEqual({ applied: [] });
  });

  it('the tenant app reads its configuration; unknown codes and turned-off features are refused', async () => {
    const cfg = await ctx.http().get('/tenant').set(T).expect(200);
    expect(cfg.body).toMatchObject({ code: CODE, status: 'active', branding: { appName: 'Shanti', primaryColor: '#7c3aed' }, features: { forum: false, quiz: true } });
    expect((await ctx.http().get(`/tenants/${CODE}`).expect(200)).body.name).toBe('Shanti Sangha');
    expect((await ctx.http().get('/tenants/discover?q=shanti').expect(200)).body).toEqual([expect.objectContaining({ code: CODE, appName: 'Shanti' })]);
    expect((await ctx.http().get(`/tenants/${CODE}/build`).expect(200)).body).toMatchObject({ appName: 'Shanti', androidPackage: 'org.shanti.app' });
    expect((await ctx.http().get('/me').set({ 'X-Tenant': 'nobody-here' }).expect(404)).body.errorCode).toBe('tenant_unknown');
    expect((await ctx.http().get('/forum/categories').set(T).expect(404)).body.errorCode).toBe('feature_off');
    await ctx.http().get('/forum/categories').expect(200);
  });

  it('accounts are separate: tokens only work where they were issued', async () => {
    const member = await tenantSignUp('asha@shanti.test');
    const me = await ctx.http().get('/me').set(member.auth).expect(200);
    expect(me.body.email).toBe('asha@shanti.test');
    expect((await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from users where email = 'asha@shanti.test'`)).rows[0]).toEqual({ n: 0 });
    // A tenant token is refused by the main app, a plain main-app token by the tenant.
    await ctx.http().get('/me').set({ Authorization: member.auth.Authorization }).expect(401);
    await ctx.http().get('/me').set({ ...mainUser.auth, ...T }).expect(401);
    // The same email signs up separately in each place.
    await tenantSignUp(mainUser.email);
  });

  it('data stays in its tenant; main-app staff can work inside one', async () => {
    const asPlatform = { ...platformAdmin.auth, ...T };
    const tier = await ctx.http().post('/admin/membership/tiers').set(asPlatform).send({ code: 'general', name: en('General'), monthlyFee: 10000 }).expect(201);
    expect((await ctx.http().get('/admin/membership/tiers').set(platformAdmin.auth).expect(200)).body.items ?? []).toEqual([]);
    expect((await ctx.http().get('/membership/options').set(T).expect(200)).body.tiers).toHaveLength(1);
    expect((await ctx.http().get('/membership/options').expect(200)).body.tiers).toHaveLength(0);
    // The platform admin was mirrored into the tenant (same id) so audit rows point at a real user.
    const mirrored = await ctx.db.execute<{ role: string }>(sql.raw(`select role from "${SCHEMA}".users where id = '${platformAdmin.id}'`));
    expect(mirrored.rows).toEqual([{ role: 'super_admin' }]);
    // Settings (and their caches) are per tenant too.
    await ctx.http().put('/admin/settings/membership.dueDay').set(asPlatform).send({ value: 5 }).expect(200);
    expect((await ctx.http().get('/membership/options').set(T).expect(200)).body.dueDay).toBe(5);
    expect((await ctx.http().get('/membership/options').expect(200)).body.dueDay).toBe(10);

    // The tenant's own admin runs it, but can't manage organisations.
    const head = await tenantSignUp('head@shanti.test');
    const added = await ctx.http().post('/admin/membership/members').set(head.auth).send({ fullName: 'Ratan Das', phone: '01712345678', tierId: tier.body.id }).expect(201);
    expect(added.body.memberNo).toBe('M-00001');
    await ctx.http().get('/admin/tenants').set(head.auth).expect(403);
    await ctx.http().get('/admin/tenants').set(asPlatform).expect(403);
  });

  it('staff roles are given from the main app and can be switched off per tenant', async () => {
    const staff = await ctx.http().post(`/admin/tenants/${tenantId}/staff`).set(platformAdmin.auth).send({ email: 'mod@shanti.test', role: 'moderator' }).expect(201);
    expect(staff.body.role).toBe('moderator');
    const list = await ctx.http().get(`/admin/tenants/${tenantId}/staff`).set(platformAdmin.auth).expect(200);
    expect(list.body.map((s: { email: string | null }) => s.email)).toEqual(expect.arrayContaining(['mod@shanti.test', 'head@shanti.test']));

    const mod = await tenantSignUp('mod@shanti.test');
    await ctx.http().get('/admin/messaging/recipients').set(mod.auth).expect(200);
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ messaging: { moderators: false } }).expect(200);
    await ctx.http().get('/admin/messaging/recipients').set(mod.auth).expect(403);
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ messaging: { moderators: true }, roles: { moderator: false } }).expect(200);
    await ctx.http().get('/admin/messaging/recipients').set(mod.auth).expect(403);
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ roles: { moderator: true } }).expect(200);
    await ctx.http().patch(`/admin/tenants/${tenantId}/staff/${staff.body.id}`).set(platformAdmin.auth).send({ role: 'user' }).expect(200);
    await ctx.http().get('/admin/messaging/recipients').set(mod.auth).expect(403);
  });

  it('staff message people through their own SMS/WhatsApp app, and it is logged', async () => {
    const head = await tenantSignUp('head@shanti.test');
    const tpl = await ctx.http().post('/admin/messaging/templates').set(head.auth).send({ name: 'Dues', body: 'Dear {name}, your dues are {owed}. — {org}' }).expect(201);
    expect((await ctx.http().get('/admin/messaging/templates/active').set(head.auth).expect(200)).body).toHaveLength(1);
    const res = await ctx.http().get('/admin/messaging/recipients?audience=members').set(head.auth).expect(200);
    expect(res.body.settings).toMatchObject({ sms: true, whatsapp: true, countryCode: '880', org: 'Shanti' });
    expect(res.body.recipients).toEqual([
      expect.objectContaining({ name: 'Ratan Das', phone: '01712345678', whatsapp: '8801712345678', memberNo: 'M-00001', vars: expect.objectContaining({ name: 'Ratan Das', org: 'Shanti' }) }),
    ]);
    const r = res.body.recipients[0];
    await ctx
      .http()
      .post('/admin/messaging/log')
      .set(head.auth)
      .send({ channel: 'whatsapp', templateId: tpl.body.id, entries: [{ userId: r.userId, phone: r.whatsapp, body: 'Dear Ratan Das' }] })
      .expect(201);
    const logs = await ctx.http().get('/admin/messaging/log').set(head.auth).expect(200);
    expect(logs.body).toEqual([expect.objectContaining({ channel: 'whatsapp', userName: 'Ratan Das', template: 'Dues', sentBy: 'Head' })]);
    expect((await ctx.http().get('/admin/messaging/recipients?audience=members').set(head.auth).expect(200)).body.recipients[0].lastMessagedAt).not.toBeNull();
    // Nothing leaked to the main app's log.
    expect((await ctx.http().get('/admin/messaging/log').set(platformAdmin.auth).expect(200)).body).toEqual([]);

    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ messaging: { sms: false } }).expect(200);
    await ctx.http().post('/admin/messaging/log').set(head.auth).send({ channel: 'sms', entries: [{ phone: '01712345678', body: 'x' }] }).expect(403);
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ features: { messaging: false } }).expect(200);
    expect((await ctx.http().get('/admin/messaging/recipients').set(head.auth).expect(404)).body.errorCode).toBe('feature_off');
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ features: { messaging: true }, messaging: { sms: true } }).expect(200);
  });

  it('scheduled tasks run for the main app and every active tenant', async () => {
    const seen: (string | null)[] = [];
    await ctx.app.get(TenantJobs).everywhere('test', async () => {
      seen.push(currentTenant().code);
    });
    expect(seen).toEqual([null, CODE]);
  });

  it('a suspended organisation answers only its configuration', async () => {
    const member = await tenantSignUp('late@shanti.test');
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ status: 'suspended' }).expect(200);
    expect((await ctx.http().get('/me').set(member.auth).expect(403)).body.errorCode).toBe('tenant_suspended');
    expect((await ctx.http().get('/tenant').set(T).expect(200)).body.status).toBe('suspended');
    const listed = await ctx.http().get('/admin/tenants').set(platformAdmin.auth).expect(200);
    expect(listed.body).toEqual([expect.objectContaining({ code: CODE, status: 'suspended' })]);
    await ctx.http().patch(`/admin/tenants/${tenantId}`).set(platformAdmin.auth).send({ status: 'active' }).expect(200);
    await ctx.http().get('/me').set(member.auth).expect(200);
  });
});
