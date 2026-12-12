import { PrivacyRegistry } from '../src/modules/privacy/privacy.registry.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

describe('Video library (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let user: Awaited<ReturnType<typeof signUp>>;
  let sourceId: string;
  let ytId: string;
  let fileId: string;
  const meta = () => ({ sourceId, license: 'CC BY 4.0' });

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    user = await signUp(ctx);
    sourceId = (await ctx.http().post('/admin/sources').set(admin.auth).send({ name: 'Upasona editorial', license: 'CC BY 4.0' }).expect(201)).body.id;
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('validates provider, source URL and scope on create', async () => {
    const base = { slug: 'gita-talk', title: { bn: 'গীতা আলোচনা', en: 'Gita talk', hi: 'गीता चर्चा' }, category: 'discourse', ...meta() };
    await ctx.http().post('/admin/videos').set(admin.auth).send({ ...base, provider: 'youtube', externalUrl: 'https://vimeo.com/76979871' }).expect(400);
    await ctx.http().post('/admin/videos').set(admin.auth).send({ ...base, provider: 'upload' }).expect(400);
    await ctx.http().post('/admin/videos').set(admin.auth).send({ ...base, provider: 'url', externalUrl: 'http://insecure.example/a.mp4' }).expect(400);
    await ctx.http().post('/admin/videos').set(admin.auth).send({ ...base, slug: 'rashifal-today', title: { bn: 'আজকের রাশিফল' }, provider: 'url', externalUrl: 'https://cdn.example/a.mp4' }).expect(400);
    ytId = await publish(ctx, admin, '/admin/videos', { ...base, provider: 'youtube', externalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', speaker: 'Swami Demo', tags: ['gita'] });
    fileId = await publish(ctx, admin, '/admin/videos', { slug: 'breathing-intro', title: { bn: 'শ্বাসের অনুশীলন', en: 'Breathing basics' }, category: 'guided_practice', provider: 'upload', videoKey: 'videos/breathing.mp4', durationSeconds: 300, ...meta() });
    // A draft never shows up publicly.
    await ctx.http().post('/admin/videos').set(admin.auth).send({ slug: 'draft-video', title: { bn: 'খসড়া' }, provider: 'url', externalUrl: 'https://cdn.example/d.mp4', ...meta() }).expect(201);
  });

  it('lists, filters, searches and paginates published videos', async () => {
    const all = await ctx.http().get('/videos').expect(200);
    expect(all.body.items.map((v: { slug: string }) => v.slug).sort()).toEqual(['breathing-intro', 'gita-talk']);
    expect(all.body.nextCursor).toBeNull();
    const yt = all.body.items.find((v: { slug: string }) => v.slug === 'gita-talk');
    expect(yt).toMatchObject({ embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', title: { hi: 'गीता चर्चा' } });

    const page1 = await ctx.http().get('/videos?limit=1').expect(200);
    expect(page1.body.items).toHaveLength(1);
    const page2 = await ctx.http().get(`/videos?limit=1&cursor=${page1.body.nextCursor}`).expect(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.items[0].id).not.toBe(page1.body.items[0].id);

    expect((await ctx.http().get('/videos?category=guided_practice').expect(200)).body.items.map((v: { slug: string }) => v.slug)).toEqual(['breathing-intro']);
    expect((await ctx.http().get('/videos?q=swami').expect(200)).body.items.map((v: { slug: string }) => v.slug)).toEqual(['gita-talk']);
    expect((await ctx.http().get('/videos?q=Breathing').expect(200)).body.items).toHaveLength(1);
    expect((await ctx.http().get('/videos?tag=gita').expect(200)).body.items).toHaveLength(1);
    await ctx.http().get('/videos?category=astrology').expect(400);

    const cats = await ctx.http().get('/videos/categories').expect(200);
    expect(cats.body).toEqual([
      { category: 'discourse', count: 1 },
      { category: 'guided_practice', count: 1 },
    ]);
  });

  it('serves details with stream, embed and download URLs and related videos', async () => {
    const yt = await ctx.http().get('/videos/gita-talk').expect(200);
    expect(yt.body).toMatchObject({ provider: 'youtube', streamUrl: null, downloadUrl: null, sourceName: 'Upasona editorial', license: 'CC BY 4.0' });
    const file = await ctx.http().get(`/videos/${fileId}`).expect(200);
    expect(file.body.provider).toBe('upload');
    expect(file.body.embedUrl).toBeNull();
    expect(file.body.related).toEqual([]);
    expect(file.body).not.toHaveProperty('videoKey');
    await ctx.http().get('/videos/draft-video').expect(404);
  });

  it('keeps favorites per user, synced with tombstones and exported', async () => {
    await ctx.http().get('/me/videos/favorites').expect(401);
    await ctx.http().put(`/me/videos/favorites/${ytId}`).set(user.auth).expect(200);
    await ctx.http().put('/me/videos/favorites/00000000-0000-4000-8000-000000000000').set(user.auth).expect(404);
    expect((await ctx.http().get('/me/videos/favorites').set(user.auth).expect(200)).body.map((v: { slug: string }) => v.slug)).toEqual(['gita-talk']);

    const pulled = await ctx.http().get('/sync?domains=video_favorites').set(user.auth).expect(200);
    expect(pulled.body.changes.video_favorites.upserts.map((r: { id: string }) => r.id)).toEqual([ytId]);
    const since = pulled.body.serverTime;

    const pushed = await ctx
      .http()
      .post('/sync')
      .set(user.auth)
      .set('Idempotency-Key', 'video-fav-0001')
      .send({ changes: { video_favorites: [{ id: fileId, clientUpdatedAt: new Date().toISOString() }, { id: ytId, deleted: true }] } })
      .expect(200);
    expect(pushed.body.video_favorites).toMatchObject({ applied: 2, rejected: [] });
    const after = await ctx.http().get(`/sync?domains=video_favorites&since=${since}`).set(user.auth).expect(200);
    expect(after.body.changes.video_favorites.deletes).toEqual([ytId]);
    expect(after.body.changes.video_favorites.upserts.map((r: { id: string }) => r.id)).toEqual([fileId]);

    await ctx.http().delete(`/me/videos/favorites/${fileId}`).set(user.auth).expect(204);
    await ctx.http().put(`/me/videos/favorites/${fileId}`).set(user.auth).expect(200);
    const provider = ctx.app.get(PrivacyRegistry).all().find((p) => p.name === 'videos');
    expect(await provider!.export(user.id)).toMatchObject({ favorites: [expect.objectContaining({ videoId: fileId })] });
  });

  it('admin list filters by category', async () => {
    const res = await ctx.http().get('/admin/videos?category=discourse').set(admin.auth).expect(200);
    expect(res.body.items.map((v: { slug: string }) => v.slug)).toEqual(['gita-talk']);
    await ctx.http().get('/admin/videos').set(user.auth).expect(403);
  });
});
