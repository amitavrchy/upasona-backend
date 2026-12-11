import { createTestApp, signUp, type TestContext } from './helpers.js';

type User = Awaited<ReturnType<typeof signUp>>;

describe('Admin content views: types, review queue, translations (e2e)', () => {
  let ctx: TestContext;
  let editor: User;
  let reviewer: User;
  let moderator: User;
  let mantraId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    editor = await signUp(ctx, { role: 'editor' });
    reviewer = await signUp(ctx, { role: 'content_reviewer' });
    moderator = await signUp(ctx, { role: 'moderator' });
    const created = await ctx
      .http()
      .post('/admin/daily/mantras')
      .set(editor.auth)
      .send({ sanskrit: 'ॐ शान्तिः', meaning: { bn: 'শান্তি' }, license: 'CC-BY-SA-4.0' })
      .expect(201);
    mantraId = created.body.id;
    await ctx.http().post(`/admin/daily/mantras/${mantraId}/transition`).set(editor.auth).send({ to: 'review' }).expect(200);
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('lists content types the caller can read, with admin paths', async () => {
    const res = await ctx.http().get('/admin/content/types').set(editor.auth).expect(200);
    const mantras = res.body.find((t: { path: string }) => t.path === 'daily/mantras');
    expect(mantras).toMatchObject({ module: 'daily_content', workflow: true });
    const mod = await ctx.http().get('/admin/content/types').set(moderator.auth).expect(200);
    expect(mod.body.some((t: { module: string }) => t.module === 'daily_content')).toBe(false);
  });

  it('shows items in review only to roles that can review that module', async () => {
    const res = await ctx.http().get('/admin/content/review').set(reviewer.auth).expect(200);
    expect(res.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: mantraId, path: 'daily/mantras' })]));
    const ed = await ctx.http().get('/admin/content/review').set(editor.auth).expect(200);
    expect(ed.body.find((i: { id: string }) => i.id === mantraId)).toBeUndefined();
  });

  it('reports missing translations and saves them without touching other locales', async () => {
    const summary = await ctx.http().get('/admin/content/translations/summary').query({ locale: 'en' }).set(editor.auth).expect(200);
    expect(summary.body.find((s: { path: string }) => s.path === 'daily/mantras')).toMatchObject({ missing: 1 });

    const entityType = 'daily_mantra';
    const items = await ctx.http().get('/admin/content/translations').query({ entityType, locale: 'en' }).set(editor.auth).expect(200);
    expect(items.body.items[0]).toMatchObject({ id: mantraId, fields: { meaning: { bn: 'শান্তি' } } });

    const saved = await ctx.http().patch(`/admin/content/translations/${entityType}/${mantraId}`).set(editor.auth).send({ fields: { meaning: { en: 'Peace' } } }).expect(200);
    expect(saved.body.meaning).toEqual({ bn: 'শান্তি', en: 'Peace' });
    await ctx.http().patch(`/admin/content/translations/${entityType}/${mantraId}`).set(editor.auth).send({ fields: { sanskrit: { en: 'x' } } }).expect(400);
    await ctx.http().patch(`/admin/content/translations/${entityType}/${mantraId}`).set(moderator.auth).send({ fields: { meaning: { hi: 'शांति' } } }).expect(403);

    const after = await ctx.http().get('/admin/content/translations').query({ entityType, locale: 'en' }).set(editor.auth).expect(200);
    expect(after.body.items).toHaveLength(0);
  });
});
