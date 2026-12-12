import { CampaignsService } from '../src/modules/notifications/campaigns.service.js';
import { createTestApp, signUp, type TestContext } from './helpers.js';

describe('Notification campaigns (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let editor: Awaited<ReturnType<typeof signUp>>;
  const users: Awaited<ReturnType<typeof signUp>>[] = [];
  let campaignId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    editor = await signUp(ctx, { role: 'editor' });
    for (let i = 0; i < 3; i++) users.push(await signUp(ctx));
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('builds a segment, estimates it, and saves an A/B campaign', async () => {
    const est = await ctx.http().post('/admin/notifications/campaigns/estimate').set(admin.auth).send({ roles: ['user'], locales: ['bn'] }).expect(200);
    expect(est.body).toEqual({ users: 3 });
    // Every segment filter combines without SQL errors (lists of several values too).
    await ctx.http().post('/notifications/devices').set(users[0].auth).send({ platform: 'android', fcmToken: 'z'.repeat(40) }).expect(200);
    const multi = await ctx
      .http()
      .post('/admin/notifications/campaigns/estimate')
      .set(admin.auth)
      .send({ roles: ['user', 'editor'], locales: ['bn', 'en'], platforms: ['android', 'ios'], traditions: ['general', 'vaishnava'], activeWithinDays: 7 })
      .expect(200);
    expect(multi.body.users).toBeLessThanOrEqual(1);
    expect((await ctx.http().post('/admin/notifications/campaigns/estimate').set(admin.auth).send({ platforms: ['android'] }).expect(200)).body).toEqual({ users: 1 });
    const created = await ctx
      .http()
      .post('/admin/notifications/campaigns')
      .set(editor.auth)
      .send({
        name: 'Ekadashi reminder',
        segment: { roles: ['user'] },
        variants: [
          { key: 'a', weight: 50, title: { bn: 'একাদশী', hi: 'एकादशी' }, body: { bn: 'আজ একাদশী' } },
          { key: 'b', weight: 50, title: { bn: 'আজ একাদশী' }, body: { bn: 'শুভ একাদশী' }, deepLink: 'upasona://panjika' },
        ],
      })
      .expect(201);
    campaignId = created.body.id;
    expect(created.body.status).toBe('draft');
  });

  it('only roles with publish permission can schedule', async () => {
    await ctx.http().post(`/admin/notifications/campaigns/${campaignId}/schedule`).set(editor.auth).send({}).expect(403);
    const later = new Date(Date.now() + 3600_000).toISOString();
    const res = await ctx.http().post(`/admin/notifications/campaigns/${campaignId}/schedule`).set(admin.auth).send({ scheduledAt: later }).expect(200);
    expect(res.body).toMatchObject({ status: 'scheduled', scheduledAt: later });
  });

  it('sends to the segment, reports per-variant stats and keeps a delivery log', async () => {
    const result = await ctx.app.get(CampaignsService).run(campaignId);
    expect(result).toHaveProperty('stats');
    const campaign = await ctx.http().get(`/admin/notifications/campaigns/${campaignId}`).set(admin.auth).expect(200);
    expect(campaign.body.status).toBe('sent');

    const stats = await ctx.http().get(`/admin/notifications/campaigns/${campaignId}/stats`).set(admin.auth).expect(200);
    expect(stats.body.reduce((n: number, r: { n: number }) => n + r.n, 0)).toBe(3);

    const log = await ctx.http().get(`/admin/notifications/log?campaignId=${campaignId}&limit=2`).set(admin.auth).expect(200);
    expect(log.body.items).toHaveLength(2);
    expect(log.body.items[0]).toMatchObject({ campaignId, campaignName: 'Ekadashi reminder', category: 'campaign', variant: expect.stringMatching(/^[ab]$/) });
    expect(log.body.items[0].userEmail).toMatch(/@test\.local$/);
    const next = await ctx.http().get(`/admin/notifications/log?campaignId=${campaignId}&limit=2&cursor=${log.body.nextCursor}`).set(admin.auth).expect(200);
    expect(next.body.items).toHaveLength(1);
    expect(next.body.nextCursor).toBeNull();
    const ids = new Set([...log.body.items, ...next.body.items].map((r: { userId: string }) => r.userId));
    expect(ids).toEqual(new Set(users.map((u) => u.id)));

    const mine = await ctx.http().get(`/admin/notifications/log?userId=${users[0].id}`).set(admin.auth).expect(200);
    expect(mine.body.items).toHaveLength(1);
    await ctx.http().get('/admin/notifications/log?status=nope').set(admin.auth).expect(400);
    await ctx.http().get('/admin/notifications/log').set(users[0].auth).expect(403);
  });
});
