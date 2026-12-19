import { sql } from 'drizzle-orm';
import { DailyService } from '../src/modules/daily/daily.service.js';
import { EventsService } from '../src/modules/events/events.service.js';
import { addMonths, periodOf } from '../src/modules/membership/periods.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

const en = (s: string) => ({ bn: s, en: s });
const meta = () => ({ license: 'CC-BY-SA-4.0' });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

/**
 * The organisation's own flows: members who join by signing up, premium that follows their dues,
 * a division's sadhay, an onusthan with invitations and contributions, the daily conduct tracker
 * and the bedtime mantra.
 */
describe('Membership types, premium, sadhay, onusthan and the conduct tracker (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let sodosso: string;
  let sangothonik: string;
  let dhaka: string;
  let sylhet: string;
  const now = periodOf(new Date(), 'Asia/Dhaka');
  const logs = (userId: string, category: string) =>
    ctx.db.execute<{ title: string; body: string; reason: string | null }>(sql`select title, body, reason from notification_log where user_id = ${userId} and category = ${category} order by created_at`).then((r) => r.rows);

  beforeAll(async () => {
    ctx = await createTestApp({ premium: true });
    admin = await signUp(ctx, { role: 'super_admin' });
    const region = async (code: string, name: string) =>
      (await ctx.db.execute<{ id: string }>(sql`insert into regions (code, name, country, timezone, latitude, longitude) values (${code}, ${JSON.stringify(en(name))}::jsonb, 'BD', 'Asia/Dhaka', 23.8, 90.4) returning id`)).rows[0].id;
    dhaka = await region('bd', 'Dhaka Division');
    sylhet = await region('bd-syl', 'Sylhet Division');
    sodosso = (await ctx.http().post('/admin/membership/tiers').set(admin.auth).send({ code: 'sodosso', name: en('Member'), monthlyFee: 10000, uniformFee: true }).expect(201)).body.id;
    sangothonik = (await ctx.http().post('/admin/membership/tiers').set(admin.auth).send({ code: 'sangothonik', name: en('Organisational'), monthlyFee: 50000, openForApplication: false }).expect(201)).body.id;
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('joining by signing up, and premium', () => {
    let member: Awaited<ReturnType<typeof signUp>>;
    let membershipId: string;

    it('makes everyone who signs up a member of the sign-up type, with its fee', async () => {
      member = await signUp(ctx);
      const mine = await ctx.http().get('/me/membership').set(member.auth).expect(200);
      expect(mine.body.membership).toMatchObject({ status: 'active', source: 'signup', monthlyFee: 10000, duesStartPeriod: now, tier: { code: 'sodosso' } });
      expect(mine.body.membership.memberNo).toMatch(/^M-/);
      membershipId = mine.body.membership.id;
    });

    it('gives a new member premium for the grace days, and lists what premium includes', async () => {
      const p = await ctx.http().get('/me/premium').set(member.auth).expect(200);
      expect(p.body).toMatchObject({ active: true, reason: 'member', graceDays: 15, packages: [1, 3, 6, 12], tier: { code: 'sodosso' } });
      expect(p.body.features).toEqual(expect.arrayContaining(['panjika', 'chatbot', 'videos']));
      expect(p.body.benefits.length).toBeGreaterThan(3);
      await ctx.http().get('/videos').set(member.auth).expect(200);
    });

    it('keeps premium features from people without premium', async () => {
      const anon = await ctx.http().get('/videos').expect(403);
      expect(anon.body).toMatchObject({ errorCode: 'premium_required', details: { feature: 'videos', signedIn: false } });
      // Staff always pass; an open route of a premium feature stays open.
      await ctx.http().get('/videos').set(admin.auth).expect(200);
      expect((await ctx.http().get('/sanskrit/certificates/NOPE-0000/verify')).status).not.toBe(403);
    });

    it('ends premium when a month is past its due day plus the grace days, and restores it on paying', async () => {
      // Joined two months ago and never paid: last month is long overdue.
      const prev = addMonths(now, -2);
      await ctx.db.execute(sql`update memberships set dues_start_period = ${prev}, approved_at = now() - interval '70 days' where id = ${membershipId}`);
      const off = await ctx.http().get('/me/premium').set(member.auth).expect(200);
      expect(off.body).toMatchObject({ active: false, reason: 'dues_overdue' });
      const blocked = await ctx.http().get('/videos').set(member.auth).expect(403);
      expect(blocked.body).toMatchObject({ errorCode: 'premium_required', details: { signedIn: true, reason: 'dues_overdue' } });

      // Paying the owed months (awaiting review) brings premium back at once; verifying keeps it.
      const owed = (await ctx.http().get('/me/membership').set(member.auth).expect(200)).body.dues.filter((d: { status: string }) => d.status === 'due').map((d: { period: string }) => d.period);
      expect(owed.length).toBeGreaterThanOrEqual(2);
      const pay = await ctx.http().post('/me/membership/payments').set(member.auth).send({ amount: 10000 * owed.length, method: 'bkash', transactionId: 'TRXPREMIUM1', paidOn: today(), periods: owed }).expect(201);
      await ctx.http().get('/videos').set(member.auth).expect(200);
      await ctx.http().post(`/admin/membership/payments/${pay.body.id}/verify`).set(admin.auth).send({}).expect(200);
      expect((await ctx.http().get('/me/premium').set(member.auth).expect(200)).body).toMatchObject({ active: true, reason: 'member' });
    });

    it('keeps fixed-fee types in step: changing the fee changes every member’s fee', async () => {
      await ctx.http().patch(`/admin/membership/tiers/${sodosso}`).set(admin.auth).send({ monthlyFee: 12000 }).expect(200);
      expect((await ctx.http().get('/me/membership').set(member.auth).expect(200)).body.membership.monthlyFee).toBe(12000);
    });

    it('moves a sign-up member to the type an admin adds them as, keeping their number', async () => {
      const before = (await ctx.http().get('/me/membership').set(member.auth).expect(200)).body.membership;
      const added = await ctx.http().post('/admin/membership/members').set(admin.auth).send({ email: member.email, fullName: 'Asha Roy', tierId: sangothonik, monthlyFee: 30000 }).expect(201);
      expect(added.body).toMatchObject({ id: membershipId, memberNo: before.memberNo, source: 'admin', monthlyFee: 30000, status: 'active' });
    });
  });

  describe('sadhay and onusthan', () => {
    let inDhaka: Awaited<ReturnType<typeof signUp>>;
    let inSylhet: Awaited<ReturnType<typeof signUp>>;
    let sadhayId: string;
    let onusthanId: string;

    beforeAll(async () => {
      inDhaka = await signUp(ctx);
      inSylhet = await signUp(ctx);
      await ctx.http().patch('/me').set(inDhaka.auth).send({ regionId: dhaka, locale: 'en' }).expect(200);
      await ctx.http().patch('/me').set(inSylhet.auth).send({ regionId: sylhet, locale: 'en' }).expect(200);
      for (const u of [inDhaka, inSylhet]) await ctx.http().post('/notifications/devices').set(u.auth).send({ platform: 'android', fcmToken: `${u.id}`.padEnd(40, 'x') }).expect(200);
    });

    it('shows a division’s weekly sadhay only to that division, at its next meeting', async () => {
      const first = new Date(Date.now() - 6 * 86_400_000);
      sadhayId = await publish(ctx, admin, '/admin/events', { slug: 'weekly-sadhay', title: en('Weekly sadhay'), kind: 'sadhay', regionId: dhaka, recurrence: 'weekly', startsAt: first, endsAt: new Date(first.getTime() + 3_600_000), venue: 'Mandir', ...meta() });
      const dhakaList = (await ctx.http().get('/events').set(inDhaka.auth).expect(200)).body;
      const shown = dhakaList.find((e: { id: string }) => e.id === sadhayId);
      expect(new Date(shown.startsAt).getTime()).toBe(first.getTime() + 7 * 86_400_000);
      expect((await ctx.http().get('/events').set(inSylhet.auth).expect(200)).body.map((e: { id: string }) => e.id)).not.toContain(sadhayId);
    });

    it('pushes a sadhay reminder to everyone in the division and nobody else', async () => {
      const e = (await ctx.http().get(`/events/${sadhayId}`).set(inDhaka.auth).expect(200)).body;
      await ctx.app.get(EventsService).broadcast(sadhayId, 'day_before', new Date(e.startsAt));
      expect((await logs(inDhaka.id, 'sadhay')).map((l) => l.title)).toEqual(['Sadhay tomorrow: Weekly sadhay']);
      expect(await logs(inSylhet.id, 'sadhay')).toEqual([]);
    });

    it('runs an invite-only onusthan: invitations, a contribution paid by transaction ID and confirmed', async () => {
      const startsAt = new Date(Date.now() + 10 * 86_400_000);
      onusthanId = await publish(ctx, admin, '/admin/events', {
        slug: 'annual-yajna',
        title: en('Annual yajna'),
        kind: 'onusthan',
        inviteOnly: true,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 6 * 3_600_000),
        timeline: [{ time: '09:00', title: en('Yajna') }, { time: '13:00', title: en('Meal') }],
        contributionAmount: 50000,
        ...meta(),
      });
      // Not invited: not listed, not found.
      expect((await ctx.http().get('/events').set(inDhaka.auth).expect(200)).body.map((e: { id: string }) => e.id)).not.toContain(onusthanId);
      await ctx.http().get(`/events/${onusthanId}`).set(inDhaka.auth).expect(404);

      const inv = await ctx.http().post(`/admin/event-tools/${onusthanId}/invites`).set(admin.auth).send({ regionIds: [dhaka] }).expect(200);
      expect(inv.body).toEqual({ invited: 1, alreadyInvited: 0 });
      expect((await logs(inDhaka.id, 'onusthan')).map((l) => l.body)).toEqual(['Contribution: 500 BDT. Pay and enter the transaction ID in the app.']);

      const home = (await ctx.http().get('/me/invites').set(inDhaka.auth).expect(200)).body;
      expect(home).toHaveLength(1);
      expect(home[0]).toMatchObject({ needsContribution: true, event: { id: onusthanId, kind: 'onusthan' }, invite: { status: 'invited', contributionAmount: 50000, contributionStatus: 'none' } });
      const detail = (await ctx.http().get(`/events/${onusthanId}`).set(inDhaka.auth).expect(200)).body;
      expect(detail.timeline.map((t: { time: string }) => t.time)).toEqual(['09:00', '13:00']);
      expect(detail.myInvite).toMatchObject({ contributionStatus: 'none' });

      await ctx.http().post(`/events/${onusthanId}/contribution`).set(inDhaka.auth).send({ amount: 50000, method: 'nagad', paidOn: today() }).expect(400);
      await ctx.http().post(`/events/${onusthanId}/contribution`).set(inDhaka.auth).send({ amount: 50000, method: 'nagad', transactionId: 'NGD12345', paidOn: today() }).expect(201);
      await ctx.http().post(`/events/${onusthanId}/contribution`).set(inDhaka.auth).send({ amount: 50000, method: 'nagad', transactionId: 'NGD12345', paidOn: today() }).expect(409);
      expect((await ctx.http().get('/me/invites').set(inDhaka.auth).expect(200)).body[0]).toMatchObject({ needsContribution: false, invite: { status: 'accepted', contributionStatus: 'submitted' } });

      const list = (await ctx.http().get(`/admin/event-tools/${onusthanId}/invites`).set(admin.auth).expect(200)).body;
      expect(list.totals).toMatchObject({ invited: 1, accepted: 1, expected: 50000, confirmed: 0, awaitingReview: 1 });
      await ctx.http().post(`/admin/event-tools/${onusthanId}/invites/${inDhaka.id}/confirm`).set(admin.auth).send({}).expect(200);
      expect((await ctx.http().get(`/admin/event-tools/${onusthanId}/invites`).set(admin.auth).expect(200)).body.totals).toMatchObject({ confirmed: 50000, awaitingReview: 0 });
      expect((await logs(inDhaka.id, 'onusthan')).map((l) => l.title)).toContain('Contribution confirmed');
    });

    it('posts updates to invitees and pushes the onusthan reminders to them', async () => {
      await ctx.http().post(`/admin/event-tools/${onusthanId}/updates`).set(admin.auth).send({ body: en('Bring a shawl, the hall is cold.') }).expect(201);
      expect((await ctx.http().get(`/events/${onusthanId}`).set(inDhaka.auth).expect(200)).body.updates.map((u: { body: { en: string } }) => u.body.en)).toEqual(['Bring a shawl, the hall is cold.']);
      const e = (await ctx.http().get(`/events/${onusthanId}`).set(inDhaka.auth).expect(200)).body;
      await ctx.app.get(EventsService).broadcast(onusthanId, 'three_days', new Date(e.startsAt));
      const titles = (await logs(inDhaka.id, 'onusthan')).map((l) => l.title);
      expect(titles).toEqual(expect.arrayContaining(['Annual yajna: new update', 'In 3 days: Annual yajna']));
      expect(await logs(inSylhet.id, 'onusthan')).toEqual([]);
    });
  });

  describe('the daily conduct tracker', () => {
    it('lets admins define the items and people tick their day', async () => {
      for (const [i, key] of ['morning_mantra', 'yoga', 'bedtime_mantra'].entries()) {
        await ctx.http().post('/admin/conduct/items').set(admin.auth).send({ key, name: en(key), sortOrder: i }).expect(201);
      }
      const u = await signUp(ctx);
      const d = today();
      await ctx.http().put(`/me/conduct/${d}`).set(u.auth).send({ done: ['yoga', 'morning_mantra', 'unknown'] }).expect(200);
      await ctx.http().put('/me/conduct/2999-01-01').set(u.auth).send({ done: ['yoga'] }).expect(400);
      const s = (await ctx.http().get('/me/conduct/summary').set(u.auth).expect(200)).body;
      expect(s.todayDone.sort()).toEqual(['morning_mantra', 'yoga']);
      expect(s.month.today).toEqual({ done: 2, total: 3, percent: 67 });
      expect(s.streak.current).toBe(1);
      expect(s.last7).toHaveLength(7);
      const month = (await ctx.http().get('/me/conduct').set(u.auth).expect(200)).body;
      expect(month.items.map((i: { key: string }) => i.key)).toEqual(['morning_mantra', 'yoga', 'bedtime_mantra']);
      expect(month.days).toEqual([{ date: d, done: ['yoga', 'morning_mantra'] }]);
    });
  });

  describe('the morning and bedtime mantras', () => {
    it('serves a titled mantra of the day and a bedtime mantra, and pushes the bedtime one at night', async () => {
      await publish(ctx, admin, '/admin/daily/mantras', { title: en('Gayatri'), sanskrit: 'ॐ भूर्भुवः स्वः', meaning: en('We meditate on the light'), ...meta() });
      await publish(ctx, admin, '/admin/daily/mantras', { title: en('Bedtime'), slot: 'night', sanskrit: 'तन्मे मनः शिवसङ्कल्पमस्तु', meaning: en('May my mind be of good resolve'), ...meta() });
      const day = (await ctx.http().get('/daily/today').expect(200)).body;
      expect(day.mantra).toMatchObject({ title: { en: 'Gayatri' }, slot: 'morning' });
      expect(day.nightMantra).toMatchObject({ title: { en: 'Bedtime' }, slot: 'night' });

      const u = await signUp(ctx);
      await ctx.http().patch('/me').set(u.auth).send({ locale: 'en' }).expect(200);
      await ctx.http().post('/notifications/devices').set(u.auth).send({ platform: 'android', fcmToken: `${u.id}`.padEnd(40, 'y') }).expect(200);
      await ctx.http().put('/notifications/prefs').set(u.auth).send({ nightMantraTime: '22:00' }).expect(200);
      const date = day.date;
      const fireAt = new Date(`${date}T16:00:00Z`).toISOString(); // 22:00 Dhaka
      await ctx.app.get(DailyService).fire({ userId: u.id, date, fireAt }, 'night_mantra');
      expect((await logs(u.id, 'night_mantra')).map((l) => l.title)).toEqual(['Bedtime mantra: Bedtime']);
    });
  });
});
