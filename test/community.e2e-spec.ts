import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { addDays, localDate } from '../src/common/time/dates.js';
import { REDIS } from '../src/common/redis/redis.module.js';
import { notificationLog } from '../src/db/core.schema.js';
import { AnalyticsService } from '../src/modules/analytics/analytics.service.js';
import { panditBookings } from '../src/modules/pandits/pandits.schema.js';
import { PanditsService } from '../src/modules/pandits/pandits.service.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

type User = Awaited<ReturnType<typeof signUp>>;

describe('Community: temples, pandits, donations, events, forum, analytics (e2e)', () => {
  let ctx: TestContext;
  let admin: User;
  let moderator: User;
  let user: User;
  let other: User;
  let third: User;
  let sourceId: string;
  const meta = () => ({ sourceId, license: 'CC BY 4.0' });
  const notified = async (userId: string, category: string) =>
    (await ctx.db.select().from(notificationLog).where(and(eq(notificationLog.userId, userId), eq(notificationLog.category, category as never)))).map((r) => r.title);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    moderator = await signUp(ctx, { role: 'moderator' });
    user = await signUp(ctx);
    other = await signUp(ctx);
    third = await signUp(ctx);
    sourceId = (await ctx.http().post('/admin/sources').set(admin.auth).send({ name: 'Community data', license: 'CC BY 4.0' }).expect(201)).body.id;
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('temples', () => {
    let dhakaId: string;

    it('finds published temples near a point, on a map and by search', async () => {
      dhakaId = await publish(ctx, admin, '/admin/temples', {
        slug: 'sample-mandir-dhaka',
        name: { bn: 'নমুনা মন্দির', en: 'Sample Mandir' },
        address: 'Old Dhaka',
        city: 'Dhaka',
        country: 'BD',
        latitude: 23.7236,
        longitude: 90.3897,
        aratiTimes: [{ label: { bn: 'মঙ্গল আরতি', en: 'Mangala arati' }, time: '05:30' }],
        phone: '+880 1700 000000',
        verified: true,
        ...meta(),
      });
      await publish(ctx, admin, '/admin/temples', { slug: 'sample-mandir-kolkata', name: { bn: 'কলকাতা মন্দির', en: 'Kolkata Mandir' }, address: 'Kolkata', city: 'Kolkata', country: 'IN', latitude: 22.52, longitude: 88.34, ...meta() });
      await ctx.http().post('/admin/temples').set(admin.auth).send({ slug: 'jyotish-kendra', name: { bn: 'জ্যোতিষ কেন্দ্র' }, address: 'x', country: 'BD', latitude: 1, longitude: 1, ...meta() }).expect(400);

      const near = await ctx.http().get('/temples/nearby?lat=23.72&lng=90.39&radiusKm=10').expect(200);
      expect(near.body).toHaveLength(1);
      expect(near.body[0]).toMatchObject({ slug: 'sample-mandir-dhaka', verified: true, license: 'CC BY 4.0', aratiTimes: [expect.objectContaining({ time: '05:30' })] });
      expect(near.body[0].distanceM).toBeLessThan(1000);
      const map = await ctx.http().get('/temples/map?minLat=20&minLng=85&maxLat=26&maxLng=92').expect(200);
      expect(map.body).toHaveLength(2);
      const found = await ctx.http().get('/temples?q=kolkata').expect(200);
      expect(found.body.items.map((t: { slug: string }) => t.slug)).toEqual(['sample-mandir-kolkata']);
      expect((await ctx.http().get('/temples/sample-mandir-dhaka').expect(200)).body.id).toBe(dhakaId);
    });

    it('takes user submissions that a moderator verifies', async () => {
      const bad = { data: { name: { en: 'Rashifal corner' }, address: 'x', country: 'BD', latitude: 23, longitude: 90 } };
      await ctx.http().post('/me/temples/submissions').set(user.auth).send(bad).expect(400);
      const sub = await ctx.http().post('/me/temples/submissions').set(user.auth).send({ data: { name: { en: 'Neighbourhood Shiva Mandir' }, address: 'Mirpur 10', city: 'Dhaka', country: 'BD', latitude: 23.8069, longitude: 90.3687, aratiTimes: [{ label: { en: 'Evening arati' }, time: '18:30' }] }, note: 'I visit every week' }).expect(201);
      expect(sub.body).toMatchObject({ kind: 'new', status: 'pending' });

      // A moderator may verify but not publish.
      await ctx.http().post(`/admin/temple-submissions/${sub.body.id}/approve`).set(moderator.auth).send({ publish: true }).expect(403);
      const queue = await ctx.http().get('/admin/temple-submissions?status=pending').set(moderator.auth).expect(200);
      expect(queue.body).toHaveLength(1);
      const approved = await ctx.http().post(`/admin/temple-submissions/${sub.body.id}/approve`).set(admin.auth).send({ publish: true, overrides: { tradition: 'shaiva' } }).expect(200);
      expect(approved.body.status).toBe('approved');
      const near = await ctx.http().get('/temples/nearby?lat=23.8069&lng=90.3687&radiusKm=2').expect(200);
      expect(near.body[0]).toMatchObject({ name: { bn: 'Neighbourhood Shiva Mandir' }, tradition: 'shaiva', verified: true, aratiTimes: [expect.objectContaining({ time: '18:30' })] });
      expect(await notified(user.id, 'community')).toEqual(['মন্দিরের তথ্য যুক্ত হয়েছে']);

      const fix = await ctx.http().post('/me/temples/submissions').set(other.auth).send({ templeId: dhakaId, data: { name: { en: 'Sample Mandir' }, address: 'Old Dhaka', country: 'BD', latitude: 23.7236, longitude: 90.3897, phone: '+880 1800 000000' } }).expect(201);
      await ctx.http().post(`/admin/temple-submissions/${fix.body.id}/reject`).set(moderator.auth).send({ reviewNote: 'Could not confirm the number' }).expect(200);
      await ctx.http().post(`/admin/temple-submissions/${fix.body.id}/approve`).set(admin.auth).send({}).expect(409);
      expect((await ctx.http().get('/me/temples/submissions').set(other.auth).expect(200)).body[0]).toMatchObject({ kind: 'correction', status: 'rejected' });
    });

    it('saves favourite temples', async () => {
      await ctx.http().put(`/me/temples/favorites/${dhakaId}`).set(user.auth).expect(200);
      await ctx.http().put(`/me/temples/favorites/${dhakaId}`).set(user.auth).expect(200);
      expect((await ctx.http().get('/me/temples/favorites').set(user.auth).expect(200)).body).toHaveLength(1);
      await ctx.http().delete(`/me/temples/favorites/${dhakaId}`).set(user.auth).expect(204);
      expect((await ctx.http().get('/me/temples/favorites').set(user.auth).expect(200)).body).toHaveLength(0);
    });
  });

  describe('pandits', () => {
    let panditId: string;
    let panditUser: User;
    let bookingId: string;
    const date = addDays(localDate('Asia/Dhaka'), 3);
    const services = [
      { key: 'griha-pravesh', name: { bn: 'গৃহপ্রবেশ', en: 'Griha pravesh' }, durationMinutes: 120, fee: 3000, currency: 'BDT' },
      { key: 'gita-path', name: { bn: 'গীতা পাঠ', en: 'Gita path' }, durationMinutes: 60, online: true },
    ];

    it('lists published pandits and refuses out-of-scope services', async () => {
      const hours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '06:00', end: '20:00' }));
      await ctx.http().post('/admin/pandits').set(admin.auth).send({ slug: 'x-pandit', name: { bn: 'X' }, country: 'BD', services: [{ key: 'shraddha', name: { bn: 'শ্রাদ্ধ' }, durationMinutes: 60 }], ...meta() }).expect(400);
      panditId = await publish(ctx, admin, '/admin/pandits', { slug: 'sample-pandit', name: { bn: 'নমুনা পণ্ডিত', en: 'Sample Pandit' }, country: 'BD', city: 'Dhaka', latitude: 23.75, longitude: 90.39, languages: ['bn', 'sa'], services, weeklyHours: hours, phone: '+8801711111111', verified: true, ...meta() });
      const list = await ctx.http().get('/pandits?service=gita-path&language=sa').expect(200);
      expect(list.body).toHaveLength(1);
      expect(list.body[0]).not.toHaveProperty('phone');
      expect((await ctx.http().get('/pandits?lat=23.76&lng=90.40').expect(200)).body[0].distanceM).toBeLessThan(5000);
      expect((await ctx.http().get('/pandits?lat=22.5&lng=88.3').expect(200)).body).toHaveLength(0);

      panditUser = await signUp(ctx);
      await ctx.http().put(`/admin/pandit-tools/link/${panditId}`).set(admin.auth).send({ userId: panditUser.id }).expect(200);
      expect((await ctx.http().get('/me/pandit').set(panditUser.auth).expect(200)).body.id).toBe(panditId);
    });

    it('books: request → the pandit accepts → contacts are shared', async () => {
      await ctx.http().post(`/pandits/${panditId}/bookings`).set(user.auth).send({ serviceKey: 'griha-pravesh', date, startTime: '19:00', address: 'House 1, Dhaka' }).expect(400); // ends after 20:00
      await ctx.http().post(`/pandits/${panditId}/bookings`).set(user.auth).send({ serviceKey: 'griha-pravesh', date, startTime: '10:00' }).expect(400); // address needed
      const req = await ctx.http().post(`/pandits/${panditId}/bookings`).set(user.auth).send({ serviceKey: 'griha-pravesh', date, startTime: '10:00', address: 'House 1, Dhaka', contactPhone: '+8801999999999' }).expect(201);
      bookingId = req.body.id;
      expect(req.body).toMatchObject({ status: 'requested', serviceName: { en: 'Griha pravesh' } });
      expect(await notified(panditUser.id, 'pandit_booking')).toHaveLength(1);

      const pending = await ctx.http().get('/me/pandit/bookings?status=requested').set(panditUser.auth).expect(200);
      expect(pending.body[0]).toMatchObject({ id: bookingId, contactPhone: null, address: null });
      expect((await ctx.http().get(`/me/pandit-bookings/${bookingId}`).set(user.auth).expect(200)).body.pandit.phone).toBeNull();
      await ctx.http().post(`/me/pandit/bookings/${bookingId}/accept`).set(other.auth).expect(404);
      const accepted = await ctx.http().post(`/me/pandit/bookings/${bookingId}/accept`).set(panditUser.auth).expect(200);
      expect(accepted.body).toMatchObject({ status: 'accepted', contactPhone: '+8801999999999', address: 'House 1, Dhaka' });
      expect((await ctx.http().get(`/me/pandit-bookings/${bookingId}`).set(user.auth).expect(200)).body.pandit.phone).toBe('+8801711111111');
      expect(await notified(user.id, 'pandit_booking')).toHaveLength(1);

      // The slot is taken now.
      await ctx.http().post(`/pandits/${panditId}/bookings`).set(other.auth).send({ serviceKey: 'gita-path', date, startTime: '11:00', mode: 'online' }).expect(409);
      const busy = await ctx.http().get(`/pandits/${panditId}/availability?from=${date}T00:00:00Z&to=${addDays(date, 1)}T23:59:59Z`).expect(200);
      expect(busy.body.busy).toHaveLength(1);
    });

    it('declines, cancels, completes and takes one moderated review', async () => {
      const second = await ctx.http().post(`/pandits/${panditId}/bookings`).set(other.auth).send({ serviceKey: 'gita-path', date, startTime: '15:00', mode: 'online' }).expect(201);
      await ctx.http().post(`/me/pandit/bookings/${second.body.id}/decline`).set(panditUser.auth).send({ reason: 'Travelling that day' }).expect(200);
      expect(await notified(other.id, 'pandit_booking')).toHaveLength(1);
      const third_ = await ctx.http().post(`/pandits/${panditId}/bookings`).set(third.auth).send({ serviceKey: 'gita-path', date, startTime: '16:00', mode: 'online' }).expect(201);
      await ctx.http().post(`/me/pandit-bookings/${third_.body.id}/cancel`).set(third.auth).send({}).expect(200);
      await ctx.http().post(`/admin/pandit-bookings/${third_.body.id}/accept`).set(admin.auth).expect(409);

      await ctx.http().post(`/me/pandit/bookings/${bookingId}/complete`).set(panditUser.auth).expect(409); // not started
      await ctx.db.update(panditBookings).set({ startsAt: new Date(Date.now() - 3 * 3600_000), endsAt: new Date(Date.now() - 3600_000) }).where(eq(panditBookings.id, bookingId));
      await ctx.http().post(`/me/pandit/bookings/${bookingId}/complete`).set(panditUser.auth).expect(200);
      await ctx.http().post(`/me/pandit-bookings/${bookingId}/review`).set(user.auth).send({ rating: 5, comment: 'kill all those people' }).expect(400);
      await ctx.http().post(`/me/pandit-bookings/${bookingId}/review`).set(user.auth).send({ rating: 5, comment: 'Calm and clear recitation.' }).expect(201);
      await ctx.http().post(`/me/pandit-bookings/${bookingId}/review`).set(user.auth).send({ rating: 1 }).expect(409);
      const profile = await ctx.http().get(`/pandits/${panditId}`).expect(200);
      expect(profile.body).toMatchObject({ ratingAvg: 5, ratingCount: 1 });
      expect(profile.body.reviews[0].comment).toBe('Calm and clear recitation.');
    });

    it('expires unanswered requests whose time has passed', async () => {
      const r = await ctx.http().post(`/pandits/${panditId}/bookings`).set(third.auth).send({ serviceKey: 'gita-path', date, startTime: '17:00', mode: 'online' }).expect(201);
      await ctx.db.update(panditBookings).set({ startsAt: new Date(Date.now() - 60_000) }).where(eq(panditBookings.id, r.body.id));
      expect((await ctx.app.get(PanditsService).housekeeping()).expired).toBe(1);
      expect((await ctx.http().get(`/me/pandit-bookings/${r.body.id}`).set(third.auth).expect(200)).body.status).toBe('expired');
    });
  });

  describe('donations', () => {
    let campaignId: string;
    let bkashId: string;

    it('lists open campaigns and where to send money', async () => {
      campaignId = await publish(ctx, admin, '/admin/donations/campaigns', {
        slug: 'temple-roof',
        title: { bn: 'মন্দিরের ছাদ সংস্কার', en: 'Temple roof repair' },
        beneficiary: 'Sample Mandir Trust',
        registrationInfo: 'Reg. 123',
        currency: 'BDT',
        acceptedCurrencies: ['BDT', 'USD', 'INR'],
        goalAmount: 10_000_000,
        ...meta(),
      });
      // No gateway: donors send money to the organisation's accounts. Until donation accounts are
      // set, the membership ones (without cash) are shown.
      await ctx.http().put('/admin/settings/membership.paymentAccounts').set(admin.auth).send({ value: [{ method: 'bkash', label: 'Temple bKash', account: '01700000000' }, { method: 'cash', label: 'Office', account: '' }] }).expect(200);
      expect((await ctx.http().get('/donations/payment-options').expect(200)).body.accounts).toEqual([expect.objectContaining({ method: 'bkash', account: '01700000000' })]);
      await ctx.http().put('/admin/settings/donations.paymentAccounts').set(admin.auth).send({ value: [{ method: 'cash', label: 'x', account: '' }] }).expect(400);
      await ctx.http().put('/admin/settings/donations.paymentAccounts').set(admin.auth).send({ value: [{ method: 'nagad', label: 'Relief fund Nagad', account: '01800000000', accountType: 'personal' }] }).expect(200);
      const options = await ctx.http().get('/donations/payment-options').expect(200);
      expect(options.body.accounts).toEqual([expect.objectContaining({ method: 'nagad', label: 'Relief fund Nagad' })]);
      expect(options.body.methods).toEqual(['bkash', 'nagad', 'rocket', 'upay', 'bank', 'other']);
      await ctx.http().put('/admin/settings/membership.paymentAccounts').set(admin.auth).send({ value: [] }).expect(200);
      const list = await ctx.http().get('/donations/campaigns').expect(200);
      expect(list.body[0]).toMatchObject({ slug: 'temple-roof', raised: 0, progress: 0 });
    });

    it('a donor reports a bKash transfer; a moderator checks it and the receipt is issued', async () => {
      const body = { campaignId, amount: 50_000, currency: 'BDT', method: 'bkash', transactionId: 'BK8X2LQ91A', payerAccount: '01711111111' };
      await ctx.http().post('/donations').set(user.auth).send({ ...body, amount: 500 }).expect(400); // below minimum
      await ctx.http().post('/donations').set(user.auth).send({ ...body, transactionId: undefined }).expect(400);
      await ctx.http().post('/donations').set(user.auth).send({ ...body, paidOn: '2999-01-01' }).expect(400);
      const first = await ctx.http().post('/donations').set(user.auth).set('Idempotency-Key', 'k-1').send(body).expect(201);
      expect(first.body).toMatchObject({ status: 'pending', method: 'bkash', transactionId: 'BK8X2LQ91A' });
      bkashId = first.body.donationId;
      expect((await ctx.http().post('/donations').set(user.auth).set('Idempotency-Key', 'k-1').send(body).expect(201)).body.donationId).toBe(bkashId);
      // The same transaction can't be claimed twice (any case).
      await ctx.http().post('/donations').set(other.auth).send({ ...body, transactionId: 'bk8x2lq91a' }).expect(409);
      expect((await ctx.http().get('/donations/campaigns/temple-roof').expect(200)).body).toMatchObject({ raised: 0 });

      // Moderators see the queue and check it; donors and content reviewers can't.
      const queue = await ctx.http().get('/admin/donations?status=pending').set(moderator.auth).expect(200);
      expect(queue.body).toEqual([expect.objectContaining({ id: bkashId, transactionId: 'BK8X2LQ91A', payerAccount: '01711111111', campaignTitle: expect.objectContaining({ en: 'Temple roof repair' }) })]);
      await ctx.http().post(`/admin/donations/${bkashId}/verify`).set(user.auth).send({}).expect(403);
      const verified = await ctx.http().post(`/admin/donations/${bkashId}/verify`).set(moderator.auth).send({ note: 'In the statement' }).expect(200);
      expect(verified.body).toMatchObject({ status: 'succeeded', amount: 50_000, reviewNote: 'In the statement' });
      expect(verified.body.receiptNo).toMatch(/^UPS-\d{4}-\d{6}$/);
      await ctx.http().post(`/admin/donations/${bkashId}/verify`).set(moderator.auth).send({}).expect(409);

      const status = await ctx.http().get(`/donations/${bkashId}`).set(user.auth).expect(200);
      expect(status.body).toMatchObject({ status: 'succeeded', amount: 50_000, reason: null });
      const pdf = await ctx.http().get(`/donations/${bkashId}/receipt?token=${first.body.accessToken}`).buffer(true).expect(200);
      expect(pdf.headers['content-type']).toBe('application/pdf');
      expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
      await ctx.http().get(`/donations/${bkashId}/receipt?token=wrong`).expect(404);
      expect(await notified(user.id, 'donation')).toHaveLength(1);
      expect((await ctx.http().get('/donations/campaigns/temple-roof').expect(200)).body).toMatchObject({ raised: 50_000, donors: 1 });
    });

    it('a guest donation that does not match is rejected with a reason, then sent again and received short', async () => {
      const body = { campaignId, amount: 2500, currency: 'USD', method: 'bank', transactionId: 'FT-20261214-77' };
      await ctx.http().post('/donations').send(body).expect(400); // guests need name + contact
      const d = await ctx.http().post('/donations').send({ ...body, donorName: 'A Friend', donorEmail: 'friend@example.org', anonymous: true }).expect(201);
      await ctx.http().get(`/donations/${d.body.donationId}`).expect(404);
      await ctx.http().post(`/admin/donations/${d.body.donationId}/reject`).set(moderator.auth).send({ reason: 'x' }).expect(400);
      await ctx.http().post(`/admin/donations/${d.body.donationId}/reject`).set(moderator.auth).send({ reason: 'Not in the bank statement' }).expect(200);
      const st = await ctx.http().get(`/donations/${d.body.donationId}?token=${d.body.accessToken}`).expect(200);
      expect(st.body).toMatchObject({ status: 'failed', reason: 'Not in the bank statement' });
      await ctx.http().get(`/donations/${d.body.donationId}/receipt?token=${d.body.accessToken}`).expect(409);

      // A rejected transaction may be corrected and sent again; staff record what actually arrived.
      const again = await ctx.http().post('/donations').send({ ...body, donorName: 'A Friend', donorPhone: '+8801712345678' }).expect(201);
      const ok = await ctx.http().post(`/admin/donations/${again.body.donationId}/verify`).set(moderator.auth).send({ amount: 2000 }).expect(200);
      expect(ok.body).toMatchObject({ status: 'succeeded', amount: 2000 });
    });

    it('refunds are recorded by donations staff, not by moderators', async () => {
      const d = await ctx.http().post('/donations').set(third.auth).send({ campaignId, amount: 50_000, currency: 'INR', method: 'other', transactionId: 'UPI-445566' }).expect(201);
      await ctx.http().post(`/admin/donations/${d.body.donationId}/refund`).set(admin.auth).send({}).expect(409); // not received yet
      await ctx.http().post(`/admin/donations/${d.body.donationId}/verify`).set(admin.auth).send({}).expect(200);
      await ctx.http().post(`/admin/donations/${d.body.donationId}/refund`).set(moderator.auth).send({}).expect(403);
      expect((await ctx.http().post(`/admin/donations/${d.body.donationId}/refund`).set(admin.auth).send({ note: 'Given back in cash' }).expect(200)).body.status).toBe('refunded');
    });

    it('reports totals by payment method (JSON and CSV) for donations staff only', async () => {
      const from = new Date(Date.now() - 86_400_000).toISOString();
      const to = new Date(Date.now() + 86_400_000).toISOString();
      const r = await ctx.http().get(`/admin/donations/report?from=${from}&to=${to}&groupBy=method`).set(admin.auth).expect(200);
      expect(r.body.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'bkash', currency: 'BDT', count: 1, amount: 50_000 }),
          expect.objectContaining({ key: 'bank', currency: 'USD', count: 1, amount: 2000 }),
          expect.objectContaining({ key: 'other', currency: 'INR', count: 0, refundedCount: 1, refundedAmount: 50_000 }),
        ]),
      );
      const csv = await ctx.http().get(`/admin/donations/report?from=${from}&to=${to}&groupBy=currency&format=csv`).set(admin.auth).expect(200);
      expect(csv.text.split('\n')[0]).toBe('currency,currency,count,amount,refunded_count,refunded_amount');
      expect(csv.text).toContain('BDT,BDT,1,500.00,0,0.00');
      await ctx.http().get(`/admin/donations/report?from=${from}&to=${to}`).set(moderator.auth).expect(403);
      expect((await ctx.http().get('/me/donations').set(user.auth).expect(200)).body[0]).toMatchObject({ status: 'succeeded', campaignTitle: { en: 'Temple roof repair' } });
    });
  });

  describe('events', () => {
    let eventId: string;

    it('RSVPs fill the capacity, then a waitlist that moves up when a seat frees', async () => {
      const startsAt = new Date(Date.now() + 3 * 86_400_000);
      eventId = await publish(ctx, admin, '/admin/events', { slug: 'evening-kirtan', title: { bn: 'সান্ধ্য কীর্তন', en: 'Evening kirtan' }, kind: 'kirtan', startsAt, endsAt: new Date(startsAt.getTime() + 7200_000), venue: 'Sample Mandir', capacity: 3, ...meta() });
      expect((await ctx.http().put(`/events/${eventId}/rsvp`).set(user.auth).send({ status: 'going', guests: 1 }).expect(200)).body.status).toBe('going');
      expect((await ctx.http().put(`/events/${eventId}/rsvp`).set(other.auth).send({ status: 'going', guests: 1 }).expect(200)).body.status).toBe('waitlist');
      expect((await ctx.http().put(`/events/${eventId}/rsvp`).set(third.auth).send({ status: 'going' }).expect(200)).body.status).toBe('going');
      let ev = await ctx.http().get(`/events/${eventId}`).set(other.auth).expect(200);
      expect(ev.body).toMatchObject({ going: 3, waitlist: 1, seatsLeft: 0, myRsvp: expect.objectContaining({ status: 'waitlist' }) });

      await ctx.http().delete(`/events/${eventId}/rsvp`).set(user.auth).expect(200);
      ev = await ctx.http().get(`/events/${eventId}`).set(other.auth).expect(200);
      expect(ev.body).toMatchObject({ going: 3, waitlist: 0, myRsvp: expect.objectContaining({ status: 'going' }) });
      expect(await notified(other.id, 'community')).toContain('আপনার আসন নিশ্চিত হয়েছে');
      expect((await ctx.http().get('/me/events').set(other.auth).expect(200)).body).toHaveLength(1);
      expect((await ctx.http().get('/events').expect(200)).body.map((e: { slug: string }) => e.slug)).toContain('evening-kirtan');
    });

    it('exports iCalendar and notifies everyone when cancelled', async () => {
      const ics = await ctx.http().get(`/events/evening-kirtan/ics?lang=en`).expect(200);
      expect(ics.text).toContain('BEGIN:VEVENT');
      expect(ics.text).toContain('SUMMARY:Evening kirtan');
      const cancelled = await ctx.http().post(`/admin/event-tools/${eventId}/cancel`).set(admin.auth).send({ reason: 'Heavy rain' }).expect(200);
      expect(cancelled.body.notified).toBe(2);
      await ctx.http().put(`/events/${eventId}/rsvp`).set(user.auth).send({ status: 'going' }).expect(409);
      expect((await ctx.http().get(`/admin/event-tools/${eventId}/attendees`).set(admin.auth).expect(200)).body).toHaveLength(3);
    });
  });

  describe('forum', () => {
    let categoryId: string;
    let postId: string;
    let answerId: string;

    it('publishes, holds or refuses posts through the hate/spam filter', async () => {
      categoryId = (await ctx.http().post('/admin/forum/categories').set(admin.auth).send({ slug: 'gita-questions', name: { bn: 'গীতা প্রশ্ন', en: 'Gita questions' } }).expect(201)).body.id;
      await ctx.http().post('/admin/forum/moderation-terms').set(moderator.auth).send({ pattern: 'scamcoin', action: 'block', category: 'spam' }).expect(201);
      await ctx.http().post('/admin/forum/moderation-terms').set(moderator.auth).send({ pattern: 'crypto', action: 'review', category: 'spam' }).expect(201);

      const ok = await ctx.http().post('/forum/posts').set(user.auth).send({ categoryId, title: 'What does nishkama karma mean?', body: 'In chapter 2, Krishna talks about action without attachment. How do I practise it?', tags: ['Karma'] }).expect(201);
      postId = ok.body.id;
      expect(ok.body).toMatchObject({ status: 'visible', moderation: 'published', tags: ['karma'] });
      await ctx.http().post('/forum/posts').set(user.auth).send({ categoryId, title: 'What does nishkama karma mean?', body: 'In chapter 2, Krishna talks about action without attachment. How do I practise it?' }).expect(409);
      const blocked = await ctx.http().post('/forum/posts').set(other.auth).send({ categoryId, title: 'Earn with scamcoin today', body: 'Join now and earn money fast with no effort.' }).expect(422);
      expect(blocked.body.errorCode).toBe('moderation_blocked');
      await ctx.http().post('/forum/posts').set(other.auth).send({ categoryId, title: 'They are all the same', body: 'Burn all those people who disagree with us.' }).expect(422);
      const held = await ctx.http().post('/forum/posts').set(other.auth).send({ categoryId, title: 'Temple donations in crypto?', body: 'Can temples accept crypto donations these days?' }).expect(201);
      expect(held.body).toMatchObject({ status: 'pending', moderation: 'held_for_review' });
      const list = await ctx.http().get('/forum/posts?category=gita-questions').expect(200);
      expect(list.body.map((p: { id: string }) => p.id)).toEqual([postId]);
      await ctx.http().get(`/forum/posts/${held.body.id}`).expect(404);
      await ctx.http().get(`/forum/posts/${held.body.id}`).set(other.auth).expect(200); // the author sees it
    });

    it('answers, votes and accepts, notifying the people involved', async () => {
      const a = await ctx.http().post(`/forum/posts/${postId}/answers`).set(other.auth).send({ body: 'Do your duty and offer the result; the Gita calls it yoga of action.' }).expect(201);
      answerId = a.body.id;
      expect(await notified(user.id, 'community')).toContain('আপনার প্রশ্নে নতুন উত্তর');
      await ctx.http().put(`/forum/answer/${answerId}/vote`).set(other.auth).send({ value: 1 }).expect(409);
      expect((await ctx.http().put(`/forum/answer/${answerId}/vote`).set(user.auth).send({ value: 1 }).expect(200)).body.score).toBe(1);
      expect((await ctx.http().put(`/forum/answer/${answerId}/vote`).set(third.auth).send({ value: -1 }).expect(200)).body.score).toBe(0);
      await ctx.http().put(`/forum/posts/${postId}/accepted`).set(other.auth).send({ answerId }).expect(404);
      await ctx.http().put(`/forum/posts/${postId}/accepted`).set(user.auth).send({ answerId }).expect(200);
      const thread = await ctx.http().get(`/forum/posts/${postId}`).set(user.auth).expect(200);
      expect(thread.body).toMatchObject({ answerCount: 1, acceptedAnswerId: answerId });
      expect(thread.body.answers[0]).toMatchObject({ accepted: true, myVote: 1 });
      expect(thread.body).not.toHaveProperty('moderationReasons');
    });

    it('hides content after three reports until a moderator decides', async () => {
      for (const u of [other, third, admin]) await ctx.http().post(`/forum/post/${postId}/report`).set(u.auth).send({ reason: 'off_topic' }).expect(200);
      await ctx.http().post(`/forum/post/${postId}/report`).set(other.auth).send({ reason: 'spam' }).expect(409);
      expect((await ctx.http().get('/forum/posts').expect(200)).body).toHaveLength(0);
      const queue = await ctx.http().get('/admin/forum/queue').set(moderator.auth).expect(200);
      const item = queue.body.find((i: { id: string }) => i.id === postId);
      expect(item).toMatchObject({ type: 'post', status: 'pending', reportCount: 3 });
      expect(item.reports).toHaveLength(3);
      await ctx.http().post(`/admin/forum/post/${postId}/moderate`).set(moderator.auth).send({ action: 'approve' }).expect(200);
      expect((await ctx.http().get('/forum/posts').expect(200)).body).toHaveLength(1);
      expect((await ctx.http().get('/admin/forum/reports?status=dismissed').set(moderator.auth).expect(200)).body).toHaveLength(3);

      await ctx.http().post(`/admin/forum/answer/${answerId}/moderate`).set(moderator.auth).send({ action: 'remove', reason: 'Off-topic' }).expect(200);
      expect((await ctx.http().get(`/forum/posts/${postId}`).expect(200)).body.answerCount).toBe(0);
      expect(await notified(other.id, 'community')).toContain('আপনার লেখা সরানো হয়েছে');
    });

    it('enforces bans, locks and the hourly posting limit', async () => {
      await ctx.http().put(`/admin/forum/bans/${third.id}`).set(moderator.auth).send({ reason: 'Repeated abuse' }).expect(200);
      expect((await ctx.http().post('/forum/posts').set(third.auth).send({ categoryId, title: 'A new question here', body: 'Some honest question text.' }).expect(403)).body.errorCode).toBe('forum_banned');
      await ctx.http().delete(`/admin/forum/bans/${third.id}`).set(moderator.auth).expect(204);
      await ctx.http().patch(`/admin/forum/posts/${postId}`).set(moderator.auth).send({ locked: true }).expect(200);
      await ctx.http().post(`/forum/posts/${postId}/answers`).set(third.auth).send({ body: 'Late answer' }).expect(409);
      await ctx.app.get<Redis>(REDIS).set(`forum:rl:post:${third.id}:${Math.floor(Date.now() / 3_600_000)}`, '5');
      expect((await ctx.http().post('/forum/posts').set(third.auth).send({ categoryId, title: 'One more question', body: 'Another honest question.' }).expect(429)).body.errorCode).toBe('forum_rate_limited');
    });
  });

  describe('analytics & dashboard', () => {
    it('stores product events only with consent, under a pseudonymous actor', async () => {
      const batch = { consent: true, platform: 'android', events: [{ name: 'upasona_open' }, { name: 'upasona_complete' }] };
      expect((await ctx.http().post('/analytics/events').set(user.auth).send(batch).expect(202)).body.accepted).toBe(0); // saved choice: no
      await ctx.http().patch('/me').set(user.auth).send({ analyticsConsent: true }).expect(200);
      expect((await ctx.http().post('/analytics/events').set(user.auth).send(batch).expect(202)).body.accepted).toBe(2);
      expect((await ctx.http().post('/analytics/events').send({ consent: false, anonymousId: 'device-abc-123', events: [{ name: 'upasona_open' }] }).expect(202)).body.accepted).toBe(0);
      expect((await ctx.http().post('/analytics/events').send({ consent: true, anonymousId: 'device-abc-123', events: [{ name: 'upasona_open' }] }).expect(202)).body.accepted).toBe(1);
      await ctx.http().post('/analytics/events').send({ consent: true, anonymousId: 'device-abc-123', events: [{ name: 'japa_count' }] }).expect(400);
      const stored = await ctx.db.execute<{ actor: string }>(sql`select distinct actor from analytics_events`);
      expect(stored.rows.map((r) => r.actor)).not.toContain(user.id);
    });

    it('shows active users, engagement, funnels and popular content to staff', async () => {
      const overview = await ctx.http().get('/admin/dashboard/overview?days=7').set(admin.auth).expect(200);
      expect(overview.body.dau).toBeGreaterThanOrEqual(5);
      expect(overview.body.mau).toBeGreaterThanOrEqual(overview.body.dau);
      expect(overview.body.series).toHaveLength(7);
      expect(overview.body.totals.consented).toBe(1);

      const funnel = await ctx.http().get('/admin/dashboard/funnels/upasona?days=7').set(admin.auth).expect(200);
      expect(funnel.body.steps.map((s: { actors: number }) => s.actors)).toEqual([2, 1]);
      expect(funnel.body.steps[1].dropOff).toBe(0.5);
      await ctx.http().get('/admin/dashboard/funnels/nope').set(admin.auth).expect(404);

      const engagement = await ctx.http().get('/admin/dashboard/engagement?days=30').set(moderator.auth).expect(200);
      expect(engagement.body.streakDistribution.map((s: { bucket: string }) => s.bucket)).toEqual(['0', '1-2', '3-6', '7-29', '30+']);
      expect(engagement.body.completion).toHaveProperty('quiz');
      const popular = await ctx.http().get('/admin/dashboard/popular?days=30').set(admin.auth).expect(200);
      expect(Object.keys(popular.body)).toEqual(['days', 'audio', 'books', 'plans', 'quizzes', 'lessons', 'stories', 'names']);
      await ctx.http().get('/admin/dashboard/overview').set(user.auth).expect(403);

      const content = await ctx.http().get('/admin/dashboard/content').set(moderator.auth).expect(200);
      const byType = new Map(content.body.map((c: { entityType: string }) => [c.entityType, c]));
      expect(byType.get('donation_campaign')).toMatchObject({ module: 'donations', workflow: true, total: 1, byStatus: { published: 1 } });
      expect(byType.get('video')).toMatchObject({ total: 0, byStatus: {} });
      expect(content.body.length).toBeGreaterThan(40);
      await ctx.http().get('/admin/dashboard/content').set(user.auth).expect(403);

      const day = new Date().toISOString().slice(0, 10);
      const rolled = await ctx.app.get(AnalyticsService).rollup(day);
      expect(rolled.dau).toBe(overview.body.dau);
      expect((await ctx.http().get(`/admin/dashboard/history?from=${day}&to=${day}`).set(admin.auth).expect(200)).body).toHaveLength(1);
    });
  });
});
