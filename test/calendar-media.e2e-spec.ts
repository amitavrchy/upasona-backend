import { addDays, localDate, zonedInstant } from '../src/common/time/dates.js';
import { PanjikaReminders } from '../src/modules/panjika/panjika.reminders.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

describe('Panjika, audio, names, kids (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let user: Awaited<ReturnType<typeof signUp>>;
  let sourceId: string;
  const meta = () => ({ sourceId, license: 'CC BY 4.0' });
  const today = localDate('Asia/Dhaka');

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    user = await signUp(ctx);
    await ctx.http().post('/admin/regions').set(admin.auth).send({ code: 'bd', name: { bn: 'বাংলাদেশ' }, country: 'BD', timezone: 'Asia/Dhaka', latitude: 23.81, longitude: 90.41, isDefault: true }).expect(201);
    await ctx.http().post('/admin/regions').set(admin.auth).send({ code: 'in-kol', name: { bn: 'কলকাতা' }, country: 'IN', timezone: 'Asia/Kolkata', latitude: 22.57, longitude: 88.36 }).expect(201);
    sourceId = (await ctx.http().post('/admin/sources').set(admin.auth).send({ name: 'Upasona editorial', license: 'CC BY 4.0' }).expect(201)).body.id;
    await ctx.http().post('/notifications/devices').set(user.auth).send({ platform: 'android', fcmToken: 'y'.repeat(40) }).expect(200);
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('panjika', () => {
    let festivalId: string;

    it('computes a day: tithi, nakshatra, sun times, Rahu kaal and special days', async () => {
      const res = await ctx.http().get('/panjika/day?date=2026-03-03').expect(200);
      expect(res.body).toMatchObject({ date: '2026-03-03', source: 'computed', tithi: { number: 15, name: { en: 'Purnima', bn: 'পূর্ণিমা' }, paksha: 'shukla' } });
      expect(res.body.special).toEqual([{ key: 'purnima', name: expect.objectContaining({ en: 'Purnima' }) }]);
      expect(res.body.nakshatra.number).toBeGreaterThanOrEqual(1);
      expect(res.body.rahuKaal.start < res.body.rahuKaal.end).toBe(true);
      const kol = await ctx.http().get('/panjika/day?date=2026-03-03&region=in-kol').expect(200);
      expect(kol.body.sunrise).not.toBe(res.body.sunrise); // region-aware
    });

    it('serves a month, a custom location and refuses too-long ranges', async () => {
      const month = await ctx.http().get('/panjika/month?year=2026&month=2').expect(200);
      expect(month.body).toHaveLength(28);
      const loc = await ctx.http().get('/panjika/location?lat=51.5&lng=-0.12&tz=Europe/London&from=2026-03-03').expect(200);
      expect(loc.body[0].tithi.number).toBeGreaterThanOrEqual(14);
      await ctx.http().get('/panjika/location?lat=51.5&lng=-0.12&tz=Mars/Base&from=2026-03-03').expect(400);
      await ctx.http().get('/panjika/range?from=2026-01-01&to=2026-06-01').expect(400);
    });

    it('lists festivals by date only and refuses puja procedures', async () => {
      await ctx.http().post('/admin/panjika/festivals').set(admin.auth).send({ slug: 'durga-puja-vidhi', name: { bn: 'দুর্গাপূজা', en: 'Durga Puja' }, description: { bn: 'পূজা বিধি ধাপে ধাপে' }, ...meta() }).expect(400);
      festivalId = await publish(ctx, admin, '/admin/panjika/festivals', { slug: 'dol-jatra', name: { bn: 'দোলযাত্রা', en: 'Dol Jatra' }, description: { bn: 'রঙের উৎসব' }, tradition: 'vaishnava', ...meta() });
      await ctx.http().post('/admin/panjika/festival-dates').set(admin.auth).send({ festivalId, date: '2026-03-03' }).expect(201);
      const day = await ctx.http().get('/panjika/day?date=2026-03-03').expect(200);
      expect(day.body.festivals.map((f: { slug: string }) => f.slug)).toEqual(['dol-jatra']);
      const upcoming = await ctx.http().get('/panjika/upcoming?from=2026-03-01&days=10').expect(200);
      expect(upcoming.body.map((e: { key: string }) => e.key)).toEqual(expect.arrayContaining(['dol-jatra', 'purnima']));
      const list = await ctx.http().get('/panjika/festivals').expect(200);
      expect(list.body.map((f: { slug: string }) => f.slug)).toContain('dol-jatra');
    });

    it('imports festival dates (regional overrides global) with a validation report', async () => {
      const bad = await ctx.http().post('/admin/panjika/festival-dates/import').set(admin.auth).send({ csv: 'festival,region,date\nnope,bd,2026-03-04\ndol-jatra,xx,2026-03-04\n' }).expect(200);
      expect(bad.body.imported).toBe(0);
      expect(bad.body.errors.map((e: { field: string }) => e.field)).toEqual(['festival', 'region']);
      const ok = await ctx.http().post('/admin/panjika/festival-dates/import').set(admin.auth).send({ csv: 'festival,region,date,note.bn\ndol-jatra,in-kol,2026-03-04,কলকাতায় পরদিন\n' }).expect(200);
      expect(ok.body.imported).toBe(1);
      const kol3 = await ctx.http().get('/panjika/day?date=2026-03-03&region=in-kol').expect(200);
      const kol4 = await ctx.http().get('/panjika/day?date=2026-03-04&region=in-kol').expect(200);
      expect(kol3.body.festivals).toHaveLength(0);
      expect(kol4.body.festivals[0]).toMatchObject({ slug: 'dol-jatra', note: { bn: 'কলকাতায় পরদিন' } });
    });

    it('lets admins correct a day; recompute leaves verified days alone; revert restores it', async () => {
      const fixed = await ctx.http().put('/admin/panjika/days/bd/2026-03-10').set(admin.auth).send({ tithi: 22, special: [], note: { bn: 'স্থানীয় পঞ্জিকা অনুযায়ী' } }).expect(200);
      expect(fixed.body).toMatchObject({ source: 'verified', tithi: { number: 22 } });
      const re = await ctx.http().post('/admin/panjika/recompute').set(admin.auth).send({ region: 'bd', from: '2026-03-09', days: 3 }).expect(200);
      expect(re.body).toEqual({ updated: 2, skippedVerified: 1 });
      expect((await ctx.http().get('/panjika/day?date=2026-03-10').expect(200)).body.source).toBe('verified');
      const reverted = await ctx.http().delete('/admin/panjika/days/bd/2026-03-10').set(admin.auth).expect(200);
      expect(reverted.body.source).toBe('computed');
    });

    it('imports day corrections from CSV with local times', async () => {
      const bad = await ctx.http().post('/admin/panjika/days/import').set(admin.auth).send({ csv: 'region,date,tithi,special\nbd,2026-04-01,31,\nbd,2026-04-02,,holi\n', dryRun: true }).expect(200);
      expect(bad.body.errors).toHaveLength(2);
      const ok = await ctx.http().post('/admin/panjika/days/import').set(admin.auth).send({ csv: 'region,date,sunrise,sunset,special\nbd,2026-04-01,05:45,18:10,ekadashi\n' }).expect(200);
      expect(ok.body).toMatchObject({ imported: 1, errors: [] });
      const day = await ctx.http().get('/panjika/day?date=2026-04-01').expect(200);
      expect(day.body.sunrise).toBe(zonedInstant('2026-04-01', '05:45', 'Asia/Dhaka').toISOString());
      expect(day.body.special.map((s: { key: string }) => s.key)).toEqual(['ekadashi']);
    });

    it('stores reminder settings and subscriptions, and sends the reminder', async () => {
      await ctx.http().post('/admin/panjika/festival-dates').set(admin.auth).send({ festivalId, date: addDays(today, 1) }).expect(201);
      await ctx.http().put(`/panjika/festivals/${festivalId}/subscription`).set(user.auth).expect(200);
      const s = await ctx.http().put('/me/panjika/settings').set(user.auth).send({ festivals: 'subscribed', daysBefore: 1, reminderTime: '23:58' }).expect(200);
      expect(s.body).toMatchObject({ festivals: 'subscribed', daysBefore: 1 });
      expect((await ctx.http().get('/me/panjika/subscriptions').set(user.auth).expect(200)).body[0].slug).toBe('dol-jatra');
      const reminders = ctx.app.get(PanjikaReminders);
      const fireAt = zonedInstant(today, '23:58', 'Asia/Dhaka').toISOString();
      expect(await reminders.fire({ userId: user.id, date: today, fireAt })).toBe('logged');
      expect(await reminders.fire({ userId: user.id, date: today, fireAt: zonedInstant(today, '07:00', 'Asia/Dhaka').toISOString() })).toBe('stale');
      await ctx.http().delete(`/panjika/festivals/${festivalId}/subscription`).set(user.auth).expect(204);
      expect(await reminders.fire({ userId: user.id, date: today, fireAt })).toBe('none');
    });
  });

  describe('audio', () => {
    let albumId: string;
    let t1: string;
    let t2: string;
    let playlistId: string;

    it('publishes albums and tracks with lyrics', async () => {
      albumId = await publish(ctx, admin, '/admin/audio/albums', { slug: 'sandhya-bhajan', title: { bn: 'সন্ধ্যা ভজন' }, artist: 'Kirtan Mandali', ...meta() });
      t1 = await publish(ctx, admin, '/admin/audio/tracks', { slug: 'hare-krishna', albumId, title: { bn: 'হরে কৃষ্ণ' }, audioKey: 'audio/hare-krishna.mp3', durationSeconds: 300, lyrics: { bn: 'হরে কৃষ্ণ হরে কৃষ্ণ', en: 'Hare Krishna Hare Krishna' }, trackNumber: 1, ...meta() });
      t2 = await publish(ctx, admin, '/admin/audio/tracks', { slug: 'om-jai-jagdish', albumId, title: { bn: 'ওম জয় জগদীশ' }, audioKey: 'audio/om-jai.mp3', trackNumber: 2, ...meta() });
      const albums = await ctx.http().get('/audio/albums').expect(200);
      expect(albums.body[0]).toMatchObject({ slug: 'sandhya-bhajan', tracks: 2 });
      const album = await ctx.http().get('/audio/albums/sandhya-bhajan').expect(200);
      expect(album.body.tracks.map((t: { slug: string }) => t.slug)).toEqual(['hare-krishna', 'om-jai-jagdish']);
    });

    it('serves a track with stream and download URLs, search, and an offline manifest', async () => {
      const t = await ctx.http().get('/audio/tracks/hare-krishna').expect(200);
      expect(t.body).toMatchObject({ lyrics: { en: 'Hare Krishna Hare Krishna' }, license: 'CC BY 4.0', sourceName: 'Upasona editorial' });
      expect(t.body.streamUrl).toContain('hare-krishna.mp3');
      expect(t.body.downloadUrl).toBeTruthy();
      expect((await ctx.http().get('/audio/tracks?q=krishna').expect(200)).body.items).toHaveLength(1);
      const m = await ctx.http().post('/audio/offline-manifest').send({ trackIds: [t1, t2] }).expect(200);
      expect(m.body).toHaveLength(2);
      expect(m.body[0]).toHaveProperty('version');
    });

    it('keeps favorites and playlists, synced with tombstones', async () => {
      await ctx.http().put(`/me/audio/favorites/${t1}`).set(user.auth).expect(200);
      expect((await ctx.http().get('/me/audio/favorites').set(user.auth).expect(200)).body).toHaveLength(1);
      const since = new Date().toISOString();
      await ctx.http().delete(`/me/audio/favorites/${t1}`).set(user.auth).expect(204);
      const pulled = await ctx.http().get(`/sync?domains=audio_favorites&since=${since}`).set(user.auth).expect(200);
      expect(pulled.body.changes.audio_favorites.deletes).toEqual([t1]);

      playlistId = (await ctx.http().post('/me/audio/playlists').set(user.auth).send({ name: 'Evening', trackIds: [t1] }).expect(201)).body.id;
      await ctx.http().post(`/me/audio/playlists/${playlistId}/tracks`).set(user.auth).send({ trackId: t2 }).expect(201);
      await ctx.http().patch(`/me/audio/playlists/${playlistId}`).set(user.auth).send({ trackIds: [t2, t1] }).expect(200);
      const pl = await ctx.http().get(`/me/audio/playlists/${playlistId}`).set(user.auth).expect(200);
      expect(pl.body.tracks.map((t: { slug: string }) => t.slug)).toEqual(['om-jai-jagdish', 'hare-krishna']);
      await ctx.http().post('/me/audio/playlists').set(user.auth).send({ name: 'Bad', trackIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400);

      // A device deletes the playlist offline.
      const res = await ctx.http().post('/sync').set(user.auth).set('Idempotency-Key', 'audio-del-0001').send({ changes: { audio_playlists: [{ id: playlistId, deleted: true }] } }).expect(200);
      expect(res.body.audio_playlists).toMatchObject({ applied: 1, rejected: [] });
      expect((await ctx.http().get('/me/audio/playlists').set(user.auth).expect(200)).body).toHaveLength(0);
      const after = await ctx.http().get(`/sync?domains=audio_playlists&since=${since}`).set(user.auth).expect(200);
      expect(after.body.changes.audio_playlists.deletes).toEqual([playlistId]);
    });

    it('records plays (guests too) for recently played and popular', async () => {
      await ctx.http().post('/audio/plays').send({ trackId: t2, seconds: 30 }).expect(201);
      await ctx.http().post('/audio/plays').set(user.auth).send({ trackId: t1, seconds: 120 }).expect(201);
      await ctx.http().post('/audio/plays').set(user.auth).send({ trackId: t2, seconds: 10 }).expect(201);
      expect((await ctx.http().get('/me/audio/recent').set(user.auth).expect(200)).body).toHaveLength(2);
      expect((await ctx.http().get('/audio/popular').expect(200)).body[0]).toMatchObject({ slug: 'om-jai-jagdish', plays: 2 });
    });
  });

  describe('baby names', () => {
    let ids: string[];

    it('imports names from CSV, fills nakshatra/rashi from the first syllable, publishes in bulk', async () => {
      const csv = [
        'latin,bengali,devanagari,gender,meaning.bn,meaning.en,origin,nakshatras',
        'Aarav,আরভ,आरव,boy,শান্ত,Peaceful,sanskrit,',
        'Kavya,কাব্য,काव्य,girl,কবিতা,Poetry,sanskrit,',
        'Chhavi,ছবি,छवि,girl,রূপ,Radiance,sanskrit,',
        'Kiran,কিরণ,किरण,unisex,আলোকরশ্মি,Ray of light,sanskrit,[5]',
      ].join('\n');
      await ctx.http().post('/admin/names/import').set(admin.auth).send({ csv }).expect(200).expect((r) => expect(r.body.errors[0].message).toContain('license'));
      const res = await ctx.http().post('/admin/names/import').set(admin.auth).send({ csv, defaults: meta() }).expect(200);
      expect(res.body).toMatchObject({ created: 4, errors: [] });
      ids = (await ctx.http().get('/admin/names?limit=10').set(admin.auth).expect(200)).body.items.map((n: { id: string }) => n.id);
      const moved = await ctx.http().post('/admin/names/transition').set(admin.auth).send({ ids, to: 'published' }).expect(200);
      expect(moved.body).toMatchObject({ moved: 4, failed: 0 });
    });

    it('filters by letter (any script), gender, nakshatra and rashi', async () => {
      const k = await ctx.http().get('/names?letter=k').expect(200);
      expect(k.body.items.map((n: { latin: string }) => n.latin)).toEqual(['Kavya', 'Kiran']);
      expect((await ctx.http().get(`/names?letter=${encodeURIComponent('ছ')}&script=bn`).expect(200)).body.items[0].latin).toBe('Chhavi');
      const boys = await ctx.http().get('/names?gender=boy').expect(200);
      expect(boys.body.items.map((n: { latin: string }) => n.latin).sort()).toEqual(['Aarav', 'Kiran']); // unisex included
      expect((await ctx.http().get('/names?nakshatra=6').expect(200)).body.items.map((n: { latin: string }) => n.latin)).toEqual(['Chhavi']);
      expect((await ctx.http().get('/names?nakshatra=5').expect(200)).body.items.map((n: { latin: string }) => n.latin)).toEqual(['Kavya', 'Kiran']);
      expect((await ctx.http().get('/names?rashi=1').expect(200)).body.items.map((n: { latin: string }) => n.latin)).toEqual(['Aarav']);
      const letters = await ctx.http().get('/names/letters').expect(200);
      expect(letters.body).toEqual(expect.arrayContaining([{ letter: 'K', count: 2 }]));
      expect((await ctx.http().get('/names/meta').expect(200)).body.nakshatras).toHaveLength(27);
    });

    it('favorites, share text and shared shortlists', async () => {
      const [first] = (await ctx.http().get('/names?letter=a').expect(200)).body.items;
      await ctx.http().put(`/me/names/favorites/${first.id}`).set(user.auth).expect(200);
      const share = await ctx.http().get(`/names/${first.id}/share?locale=bn`).expect(200);
      expect(share.body.text).toContain('আরভ (Aarav)');
      const link = await ctx.http().post('/me/names/shares').set(user.auth).send({ title: 'Shortlist' }).expect(201);
      expect(link.body.url).toContain('/names/shared/');
      const shared = await ctx.http().get(`/names/shared/${link.body.token}`).expect(200);
      expect(shared.body.names.map((n: { latin: string }) => n.latin)).toEqual(['Aarav']);
      await ctx.http().get('/names/shared/notarealtoken123').expect(404);
      const res = await ctx.http().post('/sync').set(user.auth).set('Idempotency-Key', 'names-del-0001').send({ changes: { name_favorites: [{ id: first.id, deleted: true }] } }).expect(200);
      expect(res.body.name_favorites.applied).toBe(1);
      expect((await ctx.http().get('/me/names/favorites').set(user.auth).expect(200)).body).toHaveLength(0);
    });
  });

  describe('kids', () => {
    const story = () => ({
      slug: 'honest-woodcutter',
      title: { bn: 'সৎ কাঠুরে', en: 'The Honest Woodcutter' },
      pages: [{ text: { bn: 'এক গ্রামে এক কাঠুরে থাকত।' }, imageKey: 'kids/woodcutter-1.png' }, { text: { bn: 'সে সত্যি কথা বলল।' } }],
      audio: { bn: 'kids/woodcutter-bn.mp3' },
      moral: { bn: 'সততাই শ্রেষ্ঠ পথ', en: 'Honesty is the best policy' },
      quiz: [{ prompt: { bn: 'কাঠুরে কেমন ছিল?' }, options: [{ bn: 'সৎ' }, { bn: 'লোভী' }], correctIndex: 0 }],
      ageMin: 4,
      ageMax: 9,
      ...meta(),
    });

    it('validates and publishes illustrated stories with narration and a quiz', async () => {
      await ctx.http().post('/admin/kids/stories').set(admin.auth).send({ ...story(), quiz: [{ prompt: { bn: '?' }, options: [{ bn: 'a' }, { bn: 'b' }], correctIndex: 5 }] }).expect(400);
      await ctx.http().post('/admin/kids/stories').set(admin.auth).send({ ...story(), slug: 'x-puran', title: { bn: 'পুরাণের গল্প' } }).expect(400);
      await publish(ctx, admin, '/admin/kids/stories', story());
      expect((await ctx.http().get('/kids/stories?age=6').expect(200)).body).toHaveLength(1);
      expect((await ctx.http().get('/kids/stories?age=12').expect(200)).body).toHaveLength(0);
      const s = await ctx.http().get('/kids/stories/honest-woodcutter').expect(200);
      expect(s.body.pages[0].imageUrl).toContain('woodcutter-1.png');
      expect(s.body.audio.bn).toContain('woodcutter-bn.mp3');
      expect(s.body.quiz[0]).not.toHaveProperty('correctIndex');
    });

    it('scores the quiz and saves progress for a signed-in child', async () => {
      const res = await ctx.http().post('/kids/stories/honest-woodcutter/quiz').set(user.auth).send({ answers: [0] }).expect(200);
      expect(res.body).toMatchObject({ score: 1, total: 1, moral: { en: 'Honesty is the best policy' } });
      const p = await ctx.http().get('/me/kids/progress').set(user.auth).expect(200);
      expect(p.body[0]).toMatchObject({ slug: 'honest-woodcutter', completed: true, quizScore: 1 });
    });

    it('guards kids settings behind the parental gate (challenge or PIN, with lockout)', async () => {
      await ctx.http().put('/me/kids/settings').set(user.auth).send({ pin: '2468' }).expect(403);
      const wrong = await ctx.http().get('/kids/gate/challenge').expect(200);
      await ctx.http().post('/kids/gate/challenge/verify').set(user.auth).send({ challengeId: wrong.body.challengeId, answer: -1 }).expect(403);
      const c = await ctx.http().get('/kids/gate/challenge').expect(200);
      const [a, b] = (c.body.question.en as string).match(/\d+/g)!.map(Number);
      const gate = await ctx.http().post('/kids/gate/challenge/verify').set(user.auth).send({ challengeId: c.body.challengeId, answer: a * b }).expect(200);
      await ctx.http().post('/kids/gate/challenge/verify').set(user.auth).send({ challengeId: c.body.challengeId, answer: a * b }).expect(403); // single use
      const saved = await ctx.http().put('/me/kids/settings').set(user.auth).set('x-parental-gate', gate.body.gateToken).send({ pin: '2468', childAge: 6 }).expect(200);
      expect(saved.body).toEqual({ hasPin: true, childAge: 6, dailyLimitMinutes: null });
      // Another user can't reuse the token.
      const other = await signUp(ctx);
      await ctx.http().put('/me/kids/settings').set(other.auth).set('x-parental-gate', gate.body.gateToken).send({ childAge: 5 }).expect(403);
      expect((await ctx.http().post('/me/kids/gate/pin').set(user.auth).send({ pin: '2468' }).expect(200)).body.gateToken).toBeTruthy();
      for (let i = 0; i < 5; i++) await ctx.http().post('/me/kids/gate/pin').set(user.auth).send({ pin: '1111' }).expect(403);
      await ctx.http().post('/me/kids/gate/pin').set(user.auth).send({ pin: '2468' }).expect(429);
    });
  });
});
