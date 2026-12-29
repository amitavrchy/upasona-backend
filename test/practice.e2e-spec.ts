import { sql } from 'drizzle-orm';
import { addDays, localDate } from '../src/common/time/dates.js';
import { UpasonaReminders } from '../src/modules/upasona/upasona.reminders.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

describe('Upasona, Pranayam, Ashtanga (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let user: Awaited<ReturnType<typeof signUp>>;
  let regionId: string;
  let sourceId: string;
  const today = localDate('Asia/Dhaka');
  const meta = () => ({ sourceId, license: 'CC BY-SA 4.0', attribution: 'Test' });

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    user = await signUp(ctx);
    const region = await ctx
      .http()
      .post('/admin/regions')
      .set(admin.auth)
      .send({ code: 'bd-dhaka', name: { bn: 'ঢাকা', en: 'Dhaka' }, country: 'BD', timezone: 'Asia/Dhaka', latitude: 23.81, longitude: 90.41, isDefault: true })
      .expect(201);
    regionId = region.body.id;
    const source = await ctx.http().post('/admin/sources').set(admin.auth).send({ name: 'Test source', license: 'CC BY-SA 4.0' }).expect(201);
    sourceId = source.body.id;
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('upasona', () => {
    beforeAll(async () => {
      for (const [slug, slot] of [
        ['pratah', 'morning'],
        ['sandhya', 'evening'],
      ]) {
        await publish(ctx, admin, '/admin/upasona/sessions', {
          slug,
          slot,
          title: { bn: `${slot} উপাসনা`, en: `${slot} upasona` },
          lyrics: { bn: 'ওঁ ...', sa: 'ॐ ...' },
          durationSeconds: 600,
          ...meta(),
        });
      }
    });

    it('takes the times from sunrise and sunset, moved by the minutes the staff set', async () => {
      const zone = 'Asia/Dhaka';
      const schedule = async (query = `regionId=${regionId}`) => (await ctx.http().get(`/upasona/schedule?${query}`).expect(200)).body;
      const sunrise = (await ctx.http().get(`/panjika/day?date=${today}&region=${regionId}`).expect(200)).body.sunrise as string;
      const minute = (iso: string) => Math.floor(Date.parse(iso) / 60_000);

      // On by default, without a single schedule entry: both sessions every day.
      const before = await schedule();
      expect(before.days).toHaveLength(35);
      expect(before.missingDates).toEqual([]);
      expect(before.days[0].morning).toMatchObject({ windowMinutes: 60, sun: { event: 'sunrise', offsetMinutes: 0 } });
      expect(minute(before.days[0].morning.startsAt)).toBe(minute(sunrise));
      expect(before.sessions[before.days[0].evening.sessionId].slug).toBe('sandhya');

      await ctx.http().put('/admin/upasona/sun-times').set(user.auth).send({ enabled: true, morningOffsetMinutes: 0, eveningOffsetMinutes: 0 }).expect(403);
      await ctx.http().put('/admin/upasona/sun-times').set(admin.auth).send({ enabled: true, morningOffsetMinutes: -181, eveningOffsetMinutes: 0 }).expect(400);
      await ctx.http().put('/admin/upasona/sun-times').set(admin.auth).send({ enabled: true, morningOffsetMinutes: -30, eveningOffsetMinutes: 15 }).expect(200);
      const moved = await schedule();
      expect(minute(moved.days[0].morning.startsAt)).toBe(minute(sunrise) - 30);
      expect(minute(moved.days[0].evening.startsAt)).toBe(minute(before.days[0].evening.startsAt) + 15);
      const local = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date(moved.days[0].morning.startsAt));
      expect(moved.days[0].morning.time).toBe(local);

      const cal = await ctx.http().get(`/admin/upasona/schedule-tools/calendar?regionId=${regionId}&from=${today}&days=3`).set(admin.auth).expect(200);
      expect(cal.body).toMatchObject({ bySun: true });
      expect(cal.body.days[0]).toMatchObject({ morning: { id: null, time: local, sun: { event: 'sunrise' } }, issues: [] });
      const report = await ctx.http().get(`/admin/upasona/schedule-tools/validate?regionId=${regionId}`).set(admin.auth).expect(200);
      expect(report.body.regions[0]).toMatchObject({ bySun: true, errors: 0, warnings: 0 });

      // Off: the typed schedule counts again (the tests below).
      const off = await ctx.http().put('/admin/upasona/sun-times').set(admin.auth).send({ enabled: false, morningOffsetMinutes: -30, eveningOffsetMinutes: 15 }).expect(200);
      expect(off.body.enabled).toBe(false);
      expect((await schedule()).days).toEqual([]);
    });

    it('rejects an invalid CSV with a per-row report, then imports a valid one', async () => {
      const bad = `region,date,slot,time,session\nbd-dhaka,${today},morning,25:00,pratah\nnowhere,${today},evening,17:30,sandhya\n`;
      const report = await ctx.http().post('/admin/upasona/schedule-tools/import').set(admin.auth).send({ csv: bad }).expect(200);
      expect(report.body.applied).toBe(0);
      expect(report.body.errors.map((e: { row: number }) => e.row)).toEqual([2, 3]);

      const tomorrow = addDays(today, 1);
      const good = [
        'region,date,slot,time,session,window_minutes',
        `bd-dhaka,${today},morning,05:30,pratah,60`,
        `bd-dhaka,${today},evening,17:30,sandhya,60`,
        `bd-dhaka,${tomorrow},morning,05:31,pratah,60`,
        `bd-dhaka,${tomorrow},evening,17:29,,60`,
      ].join('\n');
      const dry = await ctx.http().post('/admin/upasona/schedule-tools/import').set(admin.auth).send({ csv: good, dryRun: true }).expect(200);
      expect(dry.body).toMatchObject({ total: 4, valid: 4, applied: 0 });
      const applied = await ctx.http().post('/admin/upasona/schedule-tools/import').set(admin.auth).send({ csv: good }).expect(200);
      expect(applied.body.applied).toBe(4);
    });

    it('warns about short coverage, then copies the block forward 30 days', async () => {
      const before = await ctx.http().get(`/admin/upasona/schedule-tools/validate?regionId=${regionId}&days=2`).set(admin.auth).expect(200);
      expect(before.body.regions[0].errors).toBe(0);
      expect(before.body.regions[0].issues.some((i: { code: string }) => i.code === 'coverage')).toBe(true);

      const copied = await ctx
        .http()
        .post('/admin/upasona/schedule-tools/copy-forward')
        .set(admin.auth)
        .send({ regionId, sourceFrom: today, sourceTo: addDays(today, 1), targetFrom: addDays(today, 2), until: addDays(today, 31) })
        .expect(200);
      expect(copied.body.created).toBe(60);

      const after = await ctx.http().get(`/admin/upasona/schedule-tools/validate?regionId=${regionId}&days=32`).set(admin.auth).expect(200);
      expect(after.body.ok).toBe(true);
      expect(after.body.regions[0].coverageDays).toBe(32);

      const cal = await ctx.http().get(`/admin/upasona/schedule-tools/calendar?regionId=${regionId}&from=${today}&days=7`).set(admin.auth).expect(200);
      expect(cal.body.days).toHaveLength(7);
      expect(cal.body.days[2].morning.time).toBe('05:30:00');
    });

    it('serves 35 days of schedule with UTC start times and session lyrics', async () => {
      const res = await ctx.http().get(`/upasona/schedule?regionId=${regionId}`).expect(200);
      expect(res.body.days).toHaveLength(32);
      expect(res.body.missingDates).toHaveLength(3);
      const first = res.body.days[0];
      expect(first.morning.time).toBe('05:30');
      expect(new Date(first.morning.startsAt).toISOString()).toBe(new Date(`${addDays(today, -1)}T23:30:00Z`).toISOString());
      // The evening row without a session falls back to the published evening session.
      const eveningSession = res.body.days[1].evening.sessionId;
      expect(res.body.sessions[eveningSession].lyrics.sa).toBe('ॐ ...');
      expect(res.body.sessions[eveningSession].license).toBe('CC BY-SA 4.0');
    });

    it('records completion, colours history and counts the streak', async () => {
      await ctx.http().patch('/me').set(user.auth).send({ regionId }).expect(200);
      const todayView = await ctx.http().get('/upasona/today').set(user.auth).expect(200);
      expect(todayView.body.slots).toHaveLength(2);

      const log = await ctx.http().post('/upasona/logs').set(user.auth).send({ date: today, slot: 'morning', durationSeconds: 620, auto: true }).expect(200);
      expect(log.body).toMatchObject({ status: 'completed', auto: true, applied: true });

      let history = await ctx.http().get(`/upasona/history?from=${today}&to=${today}`).set(user.auth).expect(200);
      expect(history.body.days[0].status).toBe('yellow');

      await ctx.http().post('/upasona/skip').set(user.auth).send({ slot: 'evening' }).expect(200);
      history = await ctx.http().get(`/upasona/history?from=${today}&to=${today}`).set(user.auth).expect(200);
      expect(history.body.days[0].status).toBe('green');

      const stats = await ctx.http().get('/upasona/stats').set(user.auth).expect(200);
      expect(stats.body).toMatchObject({ currentStreak: 1, totalSessions: 1, daysPracticed: 1 });
      expect(stats.body.thisYear.completedSessions).toBe(1);
    });

    it('ignores an older offline write (last-write-wins) and replays the same batch idempotently', async () => {
      const [stored] = (await ctx.db.execute<{ id: string }>(sql`select id from upasona_logs where user_id = ${user.id} and slot = 'morning'`)).rows;
      const batch = { changes: { upasona_logs: [{ id: stored.id, date: today, slot: 'morning', status: 'skipped', clientUpdatedAt: '2020-01-01T00:00:00Z' }] } };
      const first = await ctx.http().post('/sync').set(user.auth).set('Idempotency-Key', 'batch-0001').send(batch).expect(200);
      expect(first.body.upasona_logs.stale).toEqual([stored.id]);
      const replay = await ctx.http().post('/sync').set(user.auth).set('Idempotency-Key', 'batch-0001').send(batch).expect(200);
      expect(replay.body).toEqual(first.body);
      const pulled = await ctx.http().get('/sync?domains=upasona_logs').set(user.auth).expect(200);
      expect(pulled.body.changes.upasona_logs.upserts.find((r: { slot: string }) => r.slot === 'morning').status).toBe('completed');
    });

    it('validates and stores alarm settings', async () => {
      await ctx.http().put('/upasona/settings').set(user.auth).send({ morning: { window: { start: '07:00', end: '06:00' } } }).expect(400);
      const res = await ctx.http().put('/upasona/settings').set(user.auth).send({ morning: { offsetMinutes: -10, sound: 'bell' }, snoozeMinutes: 10 }).expect(200);
      expect(res.body.morning).toMatchObject({ enabled: true, offsetMinutes: -10, sound: 'bell' });
      expect(res.body.snoozeMinutes).toBe(10);
      expect(res.body.evening.days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    it('stores the weekdays each alarm rings on (synced)', async () => {
      await ctx.http().put('/upasona/settings').set(user.auth).send({ evening: { days: [7] } }).expect(400);
      const res = await ctx.http().put('/upasona/settings').set(user.auth).send({ evening: { days: [5, 1, 3, 5] } }).expect(200);
      expect(res.body.evening).toMatchObject({ days: [1, 3, 5], enabled: true });
      expect(res.body.morning).toMatchObject({ offsetMinutes: -10, days: [0, 1, 2, 3, 4, 5, 6] });
      const pulled = await ctx.http().get('/sync?domains=upasona_settings').set(user.auth).expect(200);
      expect(pulled.body.changes.upasona_settings.upserts[0].evening.days).toEqual([1, 3, 5]);
      await ctx.http().put('/upasona/settings').set(user.auth).send({ evening: { days: [0, 1, 2, 3, 4, 5, 6] } }).expect(200);
    });

    it('offers the alarm tones the admin uploaded, and an alarm well before the time', async () => {
      const toneId = await publish(ctx, admin, '/admin/upasona/alarm-tones', { name: { bn: 'শঙ্খধ্বনি', en: 'Conch at dawn' }, audioKey: 'alarm-tones/conch-dawn.wav', durationSeconds: 20, ...meta() });
      const draft = await ctx.http().post('/admin/upasona/alarm-tones').set(admin.auth).send({ name: { bn: 'খসড়া' }, audioKey: 'alarm-tones/draft.mp3', ...meta() }).expect(201);
      const list = await ctx.http().get('/upasona/alarm-tones').expect(200);
      expect(list.body).toEqual([expect.objectContaining({ id: toneId, sound: `tone:${toneId}`, fileName: `${toneId}.wav`, durationSeconds: 20, name: expect.objectContaining({ en: 'Conch at dawn' }) })]);
      expect(list.body[0].audioUrl).toEqual(expect.any(String));
      expect(list.body.some((t: { id: string }) => t.id === draft.body.id)).toBe(false);

      await ctx.http().put('/upasona/settings').set(user.auth).send({ morning: { sound: 'tone:not-a-uuid' } }).expect(400);
      await ctx.http().put('/upasona/settings').set(user.auth).send({ morning: { offsetMinutes: -181 } }).expect(400);
      const res = await ctx
        .http()
        .put('/upasona/settings')
        .set(user.auth)
        .send({ morning: { sound: `tone:${toneId.toUpperCase()}`, offsetMinutes: -90, preReminder: true, preReminderMinutes: 30 } })
        .expect(200);
      expect(res.body.morning).toMatchObject({ sound: `tone:${toneId}`, offsetMinutes: -90, preReminderMinutes: 30 });
      await ctx.http().put('/upasona/settings').set(user.auth).send({ morning: { sound: 'bell', offsetMinutes: -10, preReminderMinutes: null } }).expect(200);
    });

    it('sends no backup push for a session already done', async () => {
      const reminders = ctx.app.get(UpasonaReminders);
      const result = await reminders.fire('alarm', { userId: user.id, date: today, slot: 'morning', fireAt: new Date().toISOString() });
      expect(result).toBe('done');
    });

    it('rotates published benefit cards with their source', async () => {
      await publish(ctx, admin, '/admin/upasona/benefit-cards', { title: { bn: 'মনোযোগ' }, quote: { bn: 'যোগঃ কর্মসু কৌশলম্' }, reference: 'Gita 2.50', ...meta() });
      const card = await ctx.http().get('/upasona/benefit-cards/today').set(user.auth).expect(200);
      expect(card.body).toMatchObject({ reference: 'Gita 2.50', sourceName: 'Test source', license: 'CC BY-SA 4.0' });
    });

    it('reports completion analytics', async () => {
      const res = await ctx.http().get(`/admin/upasona/analytics?from=${addDays(today, -6)}&to=${today}`).set(admin.auth).expect(200);
      expect(res.body.totals.completed).toBe(1);
      expect(res.body.streakDistribution.find((b: { bucket: string }) => b.bucket === '1-2').users).toBe(1);
    });
  });

  describe('pranayam and ashtanga', () => {
    let kapalbhati: string;

    beforeAll(async () => {
      kapalbhati = await publish(ctx, admin, '/admin/pranayam/types', {
        slug: 'kapalbhati',
        name: { bn: 'কপালভাতি', en: 'Kapalbhati' },
        instructions: { bn: 'সোজা হয়ে বসুন...' },
        safetyNotes: { bn: 'উচ্চ রক্তচাপ থাকলে করবেন না।' },
        warningLevel: 'strong',
        technique: 'rapid',
        levels: [{ level: 'beginner', inhale: 1, holdIn: 0, exhale: 1, holdOut: 0, rounds: 3, strokesPerRound: 20, restSeconds: 30 }],
        ...meta(),
      });
    });

    it('requires strong types to have strokes and safety notes', async () => {
      await ctx
        .http()
        .post('/admin/pranayam/types')
        .set(admin.auth)
        .send({ slug: 'bhastrika', name: { bn: 'ভস্ত্রিকা' }, instructions: { bn: '...' }, warningLevel: 'strong', technique: 'rapid', levels: [{ level: 'beginner', inhale: 1, holdIn: 0, exhale: 1, holdOut: 0, rounds: 3 }], ...meta() })
        .expect(400);
    });

    it('keeps omitted fields on PATCH (no defaults re-applied)', async () => {
      const res = await ctx.http().patch(`/admin/pranayam/types/${kapalbhati}`).set(admin.auth).send({ sortOrder: 3 }).expect(200);
      expect(res.body).toMatchObject({ sortOrder: 3, warningLevel: 'strong', technique: 'rapid' });
    });

    it('stops a reviewer from writing', async () => {
      const reviewer = await signUp(ctx, { role: 'content_reviewer' });
      await ctx.http().post('/admin/pranayam/types').set(reviewer.auth).send({}).expect(403);
    });

    it('requires the safety acknowledgement before a strong session', async () => {
      const types = await ctx.http().get('/pranayam/types').expect(200);
      expect(types.body.disclaimer.bn).toBeTruthy();
      // Pin the day: by default a session's start is backdated by its duration, which crosses midnight just after 00:00.
      const body = { typeId: kapalbhati, level: 'beginner', rounds: 3, durationSeconds: 600, date: today, note: 'felt light-headed' };
      const denied = await ctx.http().post('/pranayam/sessions').set(user.auth).send(body).expect(428);
      expect(denied.body.errorCode).toBe('acknowledgement_required');
      expect(denied.body.details.subjects).toEqual(['general', kapalbhati]);
      const ok = await ctx.http().post('/pranayam/sessions').set(user.auth).send({ ...body, acknowledged: true }).expect(200);
      expect(ok.body.note).toBe('felt light-headed');
      const raw = (await ctx.db.execute<{ note_encrypted: string }>(sql`select note_encrypted from pranayam_logs where id = ${ok.body.id}`)).rows[0];
      expect(raw.note_encrypted).not.toContain('light-headed');
      const stats = await ctx.http().get('/pranayam/stats').set(user.auth).expect(200);
      expect(stats.body).toMatchObject({ totalSessions: 1, totalMinutes: 10, currentStreak: 1 });
    });

    it('tracks the eight limbs, with Pranayama filled from pranayam sessions', async () => {
      await ctx.http().put(`/ashtanga/days/${today}`).set(user.auth).send({ yama: ['ahimsa', 'satya'], niyama: ['shaucha'], asanaMinutes: 20 }).expect(200);
      const day = await ctx.http().post('/ashtanga/timers').set(user.auth).send({ limb: 'dhyana', seconds: 900, date: today }).expect(200);
      expect(day.body).toMatchObject({ dhyanaSeconds: 900, pranayamaMinutes: 10, asanaMinutes: 20 });

      const radar = await ctx.http().get(`/ashtanga/radar?period=week&date=${today}`).set(user.auth).expect(200);
      const by = Object.fromEntries(radar.body.scores.map((s: { limb: string; value: number }) => [s.limb, s.value]));
      expect(by).toMatchObject({ yama: 2, niyama: 1, asana: 20, pranayama: 10, dhyana: 15 });

      const counters = await ctx.http().get('/ashtanga/counters').set(user.auth).expect(200);
      expect(counters.body.overallStreak.current).toBe(1);

      // Five of eight limbs today (no Pratyahara, Dharana or Samadhi yet): yellow until the day is full.
      const history = await ctx.http().get(`/ashtanga/history?from=${addDays(today, -1)}&to=${today}`).set(user.auth).expect(200);
      expect(history.body.fullDayLimbs).toBe(8);
      const todayRow = history.body.days.find((d: { date: string }) => d.date === today);
      expect(todayRow).toMatchObject({ count: 5, status: 'yellow', limbs: ['yama', 'niyama', 'asana', 'pranayama', 'dhyana'] });
      await ctx.http().get(`/ashtanga/history?from=${today}&to=${addDays(today, -3)}`).set(user.auth).expect(400);
    });

    it('keeps the journal encrypted at rest and marks the Samadhi reflection', async () => {
      const entry = await ctx.http().post('/ashtanga/journal').set(user.auth).send({ limb: 'samadhi', body: 'A quiet stillness today.' }).expect(201);
      expect(entry.body.body).toBe('A quiet stillness today.');
      const raw = (await ctx.db.execute<{ body_encrypted: string }>(sql`select body_encrypted from journal_entries where id = ${entry.body.id}`)).rows[0];
      expect(raw.body_encrypted.startsWith('v1.')).toBe(true);
      expect(raw.body_encrypted).not.toContain('stillness');
      const day = await ctx.http().get(`/ashtanga/days/${today}`).set(user.auth).expect(200);
      expect(day.body.samadhiReflected).toBe(true);
      const list = await ctx.http().get('/ashtanga/journal').set(user.auth).expect(200);
      expect(list.body.items[0].body).toBe('A quiet stillness today.');
    });
  });

  describe('privacy export', () => {
    it('builds a zip with every module’s data', async () => {
      await ctx.http().post('/me/export').set(user.auth).expect(201);
      let status = 'pending';
      for (let i = 0; i < 40 && status !== 'ready'; i++) {
        await new Promise((r) => setTimeout(r, 250));
        status = (await ctx.http().get('/me/exports').set(user.auth).expect(200)).body[0].status;
      }
      expect(status).toBe('ready');
    });
  });
});
