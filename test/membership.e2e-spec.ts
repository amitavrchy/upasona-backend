import { sql } from 'drizzle-orm';
import { DonationAppealsService } from '../src/modules/donations/donations.appeals.js';
import { MembershipService } from '../src/modules/membership/membership.service.js';
import { addMonths, periodOf } from '../src/modules/membership/periods.js';
import { reminderDue } from '../src/modules/membership/premium.logic.js';
import { createTestApp, signUp, type TestContext } from './helpers.js';

const en = (s: string) => ({ bn: s, en: s });

describe('Membership and monthly dues (e2e)', () => {
  let ctx: TestContext;
  let admin: Awaited<ReturnType<typeof signUp>>;
  let applicant: Awaited<ReturnType<typeof signUp>>;
  let outsider: Awaited<ReturnType<typeof signUp>>;
  let general: string;
  let life: string;
  let treasurer: string;
  let membershipId: string;
  let paymentId: string;
  const now = periodOf(new Date(), 'Asia/Dhaka');

  const logs = (userId: string) => ctx.db.execute<{ category: string; title: string; body: string }>(sql`select category, title, body from notification_log where user_id = ${userId} order by created_at`).then((r) => r.rows);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await signUp(ctx, { role: 'super_admin' });
    applicant = await signUp(ctx);
    outsider = await signUp(ctx);
    for (const u of [applicant, outsider]) {
      await ctx.http().post('/notifications/devices').set(u.auth).send({ platform: 'android', fcmToken: `${u.id}`.padEnd(40, 'x') }).expect(200);
      await ctx.http().patch('/me').set(u.auth).send({ locale: 'en' }).expect(200);
    }
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  it('admins define membership types and member roles', async () => {
    general = (await ctx.http().post('/admin/membership/tiers').set(admin.auth).send({ code: 'general', name: { bn: 'সাধারণ সদস্য', en: 'General' }, monthlyFee: 20000, sortOrder: 1 }).expect(201)).body.id;
    life = (await ctx.http().post('/admin/membership/tiers').set(admin.auth).send({ code: 'life', name: en('Life'), monthlyFee: 0, openForApplication: false, sortOrder: 2 }).expect(201)).body.id;
    treasurer = (await ctx.http().post('/admin/membership/roles').set(admin.auth).send({ code: 'treasurer', name: { bn: 'কোষাধ্যক্ষ', en: 'Treasurer' } }).expect(201)).body.id;
    await ctx.http().post('/admin/membership/roles').set(admin.auth).send({ code: 'Bad Code', name: en('x') }).expect(400);
    await ctx.http().post('/admin/membership/tiers').set(applicant.auth).send({ code: 'x', name: en('x') }).expect(403);

    const opts = await ctx.http().get('/membership/options').expect(200);
    expect(opts.body.tiers.map((t: { code: string }) => t.code)).toEqual(['general', 'life']);
    expect(opts.body.roles.map((r: { code: string }) => r.code)).toEqual(['treasurer']);
    expect(opts.body).toMatchObject({ applicationsOpen: true, dueDay: 10, currentPeriod: now, paymentAccounts: [] });
  });

  it('people apply, and admins see and approve applications with a role and dues', async () => {
    await ctx.http().get('/me/membership').expect(401);
    expect((await ctx.http().get('/me/membership').set(applicant.auth).expect(200)).body).toEqual({ membership: null });
    await ctx.http().post('/me/membership/apply').set(applicant.auth).send({ tierId: life, fullName: 'Asha Roy' }).expect(400);
    await ctx.http().post('/me/membership/apply').set(applicant.auth).send({ tierId: general, fullName: 'A' }).expect(400);
    const applied = await ctx.http().post('/me/membership/apply').set(applicant.auth).send({ tierId: general, fullName: 'Asha Roy', phone: '+8801700000001', note: 'I help at the temple' }).expect(201);
    expect(applied.body).toMatchObject({ status: 'pending', memberNo: null, monthlyFee: 20000 });
    expect(applied.body).not.toHaveProperty('adminNote');
    membershipId = applied.body.id;
    await ctx.http().post('/me/membership/apply').set(applicant.auth).send({ tierId: general, fullName: 'Asha Roy' }).expect(409);

    const list = await ctx.http().get('/admin/membership/members?status=pending').set(admin.auth).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ fullName: 'Asha Roy', email: applicant.email, tierName: { en: 'General' } });
    expect((await ctx.http().get('/admin/membership/members?q=asha').set(admin.auth).expect(200)).body).toHaveLength(1);

    // Paying before approval is refused.
    await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ amount: 20000, method: 'bkash', transactionId: 'TRX0001', paidOn: '2026-01-01', periods: [now] }).expect(409);

    const approved = await ctx.http().post(`/admin/membership/members/${membershipId}/approve`).set(admin.auth).send({ roleId: treasurer, monthlyFee: 25000 }).expect(200);
    expect(approved.body).toMatchObject({ status: 'active', memberNo: 'M-00001', monthlyFee: 25000, duesStartPeriod: now, role: { code: 'treasurer' }, tier: { code: 'general' } });
    expect(approved.body.dues).toEqual([expect.objectContaining({ period: now, amount: 25000, status: 'due' })]);
    await ctx.http().post(`/admin/membership/members/${membershipId}/approve`).set(admin.auth).send({}).expect(409);
    expect((await logs(applicant.id)).map((l) => l.title)).toContain('Membership approved');
  });

  it('publishes office bearers only once an admin turns the list on, without contact details', async () => {
    expect((await ctx.http().get('/membership/committee').expect(200)).body).toEqual([]);
    await ctx.http().put('/admin/settings/sangathan.showCommittee').set(applicant.auth).send({ value: true }).expect(403);
    await ctx.http().put('/admin/settings/sangathan.showCommittee').set(admin.auth).send({ value: true }).expect(200);
    expect((await ctx.http().get('/membership/committee').expect(200)).body).toEqual([{ name: 'Asha Roy', role: { bn: 'কোষাধ্যক্ষ', en: 'Treasurer' } }]);
    await ctx.http().put('/admin/settings/sangathan.showCommittee').set(admin.auth).send({ value: false }).expect(200);
    expect((await ctx.http().get('/membership/committee').expect(200)).body).toEqual([]);
  });

  it('the powered-by line is public, edited by admins, and only links to https pages', async () => {
    const key = 'branding.poweredBy';
    expect((await ctx.http().get('/settings').expect(200)).body[key]).toMatchObject({ enabled: true, text: { en: 'Powered by Bangladesh Agniveer' } });
    const put = (value: unknown) => ctx.http().put(`/admin/settings/${key}`).set(admin.auth).send({ value });
    await put({ enabled: true, text: { bn: 'ক' }, url: 'javascript:alert(1)' }).expect(400);
    await put({ enabled: true, text: { bn: '' }, url: '' }).expect(400);
    await put({ enabled: true, text: { bn: 'সৌজন্যে: আমরা' }, url: '' }).expect(200);
    expect((await ctx.http().get('/settings').expect(200)).body[key]).toEqual({ enabled: true, text: { bn: 'সৌজন্যে: আমরা' }, url: '' });
  });

  it('members see what they owe and report a payment with its transaction ID', async () => {
    const mine = await ctx.http().get('/me/membership').set(applicant.auth).expect(200);
    expect(mine.body.membership).toMatchObject({ memberNo: 'M-00001', role: { name: { en: 'Treasurer' } } });
    expect(mine.body.summary).toMatchObject({ currentPeriod: now, owedMonths: 1, owedAmount: 25000, pendingPayments: 0, paidThrough: null });

    const base = { amount: 25000, method: 'bkash', paidOn: new Date().toISOString().slice(0, 10), periods: [now] };
    await ctx.http().post('/me/membership/payments').set(applicant.auth).send(base).expect(400); // no transaction id
    await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ ...base, transactionId: 'TRX0001', periods: [addMonths(now, -1)] }).expect(400); // before dues start
    await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ ...base, transactionId: 'TRX0001', periods: [addMonths(now, 13)] }).expect(400); // too far ahead
    const sent = await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ ...base, transactionId: 'TRX0001', payerAccount: '01700000001' }).expect(201);
    expect(sent.body).toMatchObject({ status: 'submitted', expectedAmount: 25000, periods: [now], receiptNo: null });
    paymentId = sent.body.id;
    await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ ...base, transactionId: 'TRX0002' }).expect(409); // month awaiting review
    await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ ...base, transactionId: 'trx0001', periods: [addMonths(now, 1)] }).expect(409); // same transaction id

    // Nobody is reminded about months awaiting review.
    expect((await ctx.app.get(MembershipService).remind({ manual: true })).owing).toBe(0);
    expect((await ctx.http().get('/me/membership').set(applicant.auth).expect(200)).body.summary).toMatchObject({ owedMonths: 0, pendingPayments: 1, pendingAmount: 25000 });
  });

  it('admins reject or verify payments; a verified one settles the months and has a receipt', async () => {
    const queue = await ctx.http().get('/admin/membership/payments?status=submitted').set(admin.auth).expect(200);
    expect(queue.body).toEqual([expect.objectContaining({ id: paymentId, memberNo: 'M-00001', expectedAmount: 25000, transactionId: 'TRX0001' })]);

    await ctx.http().post(`/admin/membership/payments/${paymentId}/reject`).set(admin.auth).send({ reason: 'No such transaction in our bKash statement' }).expect(200);
    await ctx.http().post(`/admin/membership/payments/${paymentId}/verify`).set(admin.auth).send({}).expect(409);
    expect((await logs(applicant.id)).at(-1)).toMatchObject({ title: 'Dues payment could not be matched', body: '250 BDT, transaction TRX0001: No such transaction in our bKash statement' });

    // The member corrects it and sends the same transaction id again, paying a month ahead too.
    const again = await ctx.http().post('/me/membership/payments').set(applicant.auth).send({ amount: 50000, method: 'bkash', transactionId: 'TRX0001', paidOn: new Date().toISOString().slice(0, 10), periods: [addMonths(now, 1), now] }).expect(201);
    expect(again.body).toMatchObject({ periods: [now, addMonths(now, 1)], expectedAmount: 50000 });
    await ctx.http().get(`/me/membership/payments/${again.body.id}/receipt`).set(applicant.auth).expect(409);

    const verified = await ctx.http().post(`/admin/membership/payments/${again.body.id}/verify`).set(admin.auth).send({ note: 'Matched' }).expect(200);
    expect(verified.body.receiptNo).toMatch(/^MD-\d{4}-000001$/);
    const mine = await ctx.http().get('/me/membership').set(applicant.auth).expect(200);
    expect(mine.body.summary).toMatchObject({ owedMonths: 0, pendingPayments: 0, paidThrough: addMonths(now, 1) });
    expect(mine.body.dues.map((d: { status: string }) => d.status)).toEqual(['paid', 'paid']);
    expect((await logs(applicant.id)).at(-1)?.title).toBe('Dues received');

    const pdf = await ctx.http().get(`/me/membership/payments/${again.body.id}/receipt`).set(applicant.auth).expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    await ctx.http().get(`/me/membership/payments/${again.body.id}/receipt`).set(outsider.auth).expect(404);
  });

  it('admins add members directly, change dues, waive months, record cash and remind', async () => {
    await ctx.http().post('/admin/membership/members').set(admin.auth).send({ fullName: 'No Contact', tierId: general }).expect(400);
    const added = await ctx.http().post('/admin/membership/members').set(admin.auth).send({ email: 'Gopal@Example.org', fullName: 'Gopal Das', tierId: general, duesStartPeriod: addMonths(now, -2) }).expect(201);
    expect(added.body).toMatchObject({ status: 'active', memberNo: 'M-00002', monthlyFee: 20000, user: { email: 'gopal@example.org' } });
    expect(added.body.summary).toMatchObject({ owedMonths: 3, owedAmount: 60000 });
    const gopal = added.body.id as string;
    await ctx.http().post('/admin/membership/members').set(admin.auth).send({ email: applicant.email, fullName: 'Asha', tierId: general }).expect(409);

    // A fee change can also apply to the months still owed; the member is told.
    const changed = await ctx.http().patch(`/admin/membership/members/${gopal}`).set(admin.auth).send({ monthlyFee: 15000, applyToUnpaid: true, adminNote: 'Student discount' }).expect(200);
    expect(changed.body.summary.owedAmount).toBe(45000);

    await ctx.http().post(`/admin/membership/members/${gopal}/dues/${addMonths(now, -2)}/waive`).set(admin.auth).send({ reason: 'Flood relief month' }).expect(200);
    await ctx.http().post(`/admin/membership/members/${gopal}/dues/${addMonths(now, -2)}/waive`).set(admin.auth).send({ reason: 'again' }).expect(404);
    const cash = await ctx.http().post(`/admin/membership/members/${gopal}/payments`).set(admin.auth).send({ amount: 15000, method: 'cash', paidOn: new Date().toISOString().slice(0, 10), periods: [addMonths(now, -1)], note: 'Paid at the temple office' }).expect(201);
    expect(cash.body).toMatchObject({ status: 'verified', recordedByAdmin: true });
    await ctx.http().post(`/admin/membership/members/${gopal}/payments`).set(admin.auth).send({ amount: 15000, method: 'cash', paidOn: new Date().toISOString().slice(0, 10), periods: [addMonths(now, -1)] }).expect(409);

    const detail = await ctx.http().get(`/admin/membership/members/${gopal}`).set(admin.auth).expect(200);
    expect(detail.body.adminNote).toBe('Student discount');
    expect(Object.fromEntries(detail.body.dues.map((d: { period: string; status: string }) => [d.period, d.status]))).toEqual({ [now]: 'due', [addMonths(now, -1)]: 'paid', [addMonths(now, -2)]: 'waived' });

    const owing = await ctx.http().get('/admin/membership/members?owing=true').set(admin.auth).expect(200);
    expect(owing.body.map((m: { fullName: string }) => m.fullName)).toEqual(['Gopal Das']);
    expect(owing.body[0]).toMatchObject({ owedMonths: 1, owedAmount: 15000 });

    // Gopal has no device yet, so the reminder is logged as skipped; the reminder text is per member.
    const r = await ctx.http().post(`/admin/membership/members/${gopal}/remind`).set(admin.auth).expect(200);
    expect(r.body).toEqual({ owing: 1, reminded: 0 });
    const row = await ctx.db.execute<{ reason: string; category: string }>(sql`select reason, category from notification_log where user_id = ${detail.body.userId} and category = 'membership' order by created_at desc limit 1`);
    expect(row.rows[0]).toMatchObject({ category: 'membership', reason: 'no_devices' });
  });

  it('runs the daily dues job and reminders on the days before the due day', async () => {
    const svc = ctx.app.get(MembershipService);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
    const dueDay = Number(today.slice(8, 10)) <= 28 ? 28 : 1;
    await ctx.http().put('/admin/settings/membership.dueDay').set(admin.auth).send({ value: dueDay }).expect(200);
    // The offset that falls on today, and one that doesn't.
    const off = [...Array(28).keys()].find((o) => reminderDue(today, dueDay, [o]))!;
    await ctx.http().put('/admin/settings/membership.reminderOffsets').set(admin.auth).send({ value: [(off + 1) % 28] }).expect(200);
    expect((await svc.daily()).reminded).toBe(0);
    await ctx.http().put('/admin/settings/membership.reminderOffsets').set(admin.auth).send({ value: [off] }).expect(200);
    await ctx.http().put('/admin/settings/membership.reminderOffsets').set(admin.auth).send({ value: [40] }).expect(400);
    // Only Gopal owes; the run went through (no device, so nothing delivered) and isn't repeated within 20 hours.
    expect(await svc.daily()).toEqual({ created: 0, reminded: 0 });
    expect((await svc.remind({})).owing).toBe(0);
    await ctx.http().put('/admin/settings/membership.dueDay').set(admin.auth).send({ value: 10 }).expect(200);
  });

  it('suspends, ends and reactivates memberships with valid moves only', async () => {
    await ctx.http().post(`/admin/membership/members/${membershipId}/status`).set(admin.auth).send({ to: 'active' }).expect(409);
    const s = await ctx.http().post(`/admin/membership/members/${membershipId}/status`).set(admin.auth).send({ to: 'suspended', reason: 'Asked for a break' }).expect(200);
    expect(s.body).toMatchObject({ status: 'suspended', statusReason: 'Asked for a break' });
    await ctx.http().post(`/admin/membership/members/${membershipId}/status`).set(admin.auth).send({ to: 'active' }).expect(200);
    await ctx.http().post(`/admin/membership/members/${membershipId}/status`).set(admin.auth).send({ to: 'cancelled', reason: 'Moved away' }).expect(200);
    expect((await ctx.http().get('/me/membership').set(applicant.auth).expect(200)).body.membership).toMatchObject({ status: 'cancelled', memberNo: 'M-00001' });
    const back = await ctx.http().post(`/admin/membership/members/${membershipId}/status`).set(admin.auth).send({ to: 'active' }).expect(200);
    expect(back.body.memberNo).toBe('M-00001');
    expect((await logs(applicant.id)).map((l) => l.title)).toEqual(expect.arrayContaining(['Membership suspended', 'Membership ended', 'Membership active again']));
  });

  it('gives admins an overview, a monthly collection sheet and collections report', async () => {
    const o = await ctx.http().get('/admin/membership/overview').set(admin.auth).expect(200);
    expect(o.body.members).toMatchObject({ active: 2 });
    expect(o.body.byTier.find((t: { tierId: string }) => t.tierId === general).n).toBe(2);
    expect(o.body.thisMonth).toEqual([expect.objectContaining({ currency: 'BDT', paid: 1, owed: 1, collected: 25000 })]);

    const sheet = await ctx.http().get(`/admin/membership/sheet?period=${now}`).set(admin.auth).expect(200);
    expect(sheet.body.map((r: { memberNo: string; status: string }) => [r.memberNo, r.status])).toEqual([
      ['M-00001', 'paid'],
      ['M-00002', 'due'],
    ]);
    const csv = await ctx.http().get(`/admin/membership/sheet?period=${now}&format=csv`).set(admin.auth).expect(200);
    expect(csv.text.split('\n')[1]).toContain('M-00001,Asha Roy');
    await ctx.http().get('/admin/membership/sheet?period=2026-13').set(admin.auth).expect(400);

    const today = new Date().toISOString().slice(0, 10);
    const col = await ctx.http().get(`/admin/membership/collections?from=2020-01-01&to=${today}`).set(admin.auth).expect(200);
    expect(col.body).toEqual(expect.arrayContaining([expect.objectContaining({ method: 'bkash', amount: 50000 }), expect.objectContaining({ method: 'cash', amount: 15000 })]));

    // Moderators have no access to member data.
    const mod = await signUp(ctx, { role: 'moderator' });
    await ctx.http().get('/admin/membership/members').set(mod.auth).expect(403);
  });

  it('exports the member’s data and lets a pending application be withdrawn', async () => {
    const out = await ctx.app.get(MembershipService).exportData(applicant.id);
    expect(out.membership).toMatchObject({ memberNo: 'M-00001' });
    expect(out.payments).toHaveLength(2);

    await ctx.http().post('/me/membership/withdraw').set(outsider.auth).expect(404);
    await ctx.http().post('/me/membership/apply').set(outsider.auth).send({ tierId: general, fullName: 'Outside Person' }).expect(201);
    expect((await ctx.http().post('/me/membership/withdraw').set(outsider.auth).expect(200)).body).toMatchObject({ status: 'cancelled', statusReason: 'withdrawn' });
  });

  describe('donation appeals', () => {
    let appealId: string;

    it('admins write an appeal with its context and audience, and see who it reaches', async () => {
      const campaign = (await ctx.http().post('/admin/donations/campaigns').set(admin.auth).send({ slug: 'roof-repair', title: en('Roof repair'), beneficiary: 'Temple committee', license: 'CC0' }).expect(201)).body.id;
      await ctx.http().post('/admin/donations/appeals').set(admin.auth).send({ title: en('Help'), message: en('x'), audience: 'tiers' }).expect(400);
      const created = await ctx.http().post('/admin/donations/appeals').set(admin.auth).send({
        campaignId: campaign,
        title: { bn: 'ছাদ মেরামতে সাহায্য করুন', en: 'Help repair the roof' },
        message: { bn: 'বর্ষার আগে মন্দিরের ছাদ মেরামত করতে হবে।', en: 'The temple roof must be repaired before the monsoon. Every contribution helps.' },
        audience: 'members',
        suggestedAmount: 50000,
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ status: 'draft', recipients: 0 });
      appealId = created.body.id;
      expect((await ctx.http().post('/admin/donations/appeals/estimate').set(admin.auth).send({ audience: 'members' }).expect(200)).body).toEqual({ users: 2 });
      expect((await ctx.http().post('/admin/donations/appeals/estimate').set(admin.auth).send({ audience: 'tiers', tierIds: [life] }).expect(200)).body).toEqual({ users: 0 });
      // Not visible before it is sent.
      await ctx.http().get(`/donations/appeals/${appealId}`).set(applicant.auth).expect(404);
    });

    it('sends it as a push to the audience, once', async () => {
      await ctx.http().post(`/admin/donations/appeals/${appealId}/send`).set(admin.auth).send({ scheduledAt: new Date(Date.now() + 3_600_000).toISOString() }).expect(200);
      const svc = ctx.app.get(DonationAppealsService);
      expect(await svc.runDue()).toEqual({ ran: 0 });
      await ctx.db.execute(sql`update donation_appeals set scheduled_at = now() - interval '1 minute' where id = ${appealId}`);
      expect(await svc.runDue()).toEqual({ ran: 1 });
      expect(await svc.run(appealId)).toEqual({ skipped: true });
      await ctx.http().post(`/admin/donations/appeals/${appealId}/send`).set(admin.auth).send({}).expect(409);

      const a = (await ctx.http().get(`/admin/donations/appeals/${appealId}`).set(admin.auth).expect(200)).body;
      expect(a).toMatchObject({ status: 'sent', recipients: 1 }); // Asha has a device; Gopal doesn't
      const push = (await logs(applicant.id)).filter((l) => l.category === 'donation_appeal');
      expect(push).toEqual([expect.objectContaining({ title: 'Help repair the roof', body: 'The temple roof must be repaired before the monsoon. Every contribution helps.' })]);
      expect(await logs(outsider.id).then((l) => l.filter((x) => x.category === 'donation_appeal'))).toEqual([]);
    });

    it('shows the appeal to members only, with its campaign', async () => {
      const seen = await ctx.http().get(`/donations/appeals/${appealId}`).set(applicant.auth).expect(200);
      expect(seen.body).toMatchObject({ suggestedAmount: 50000, campaign: null }); // campaign is still a draft
      await ctx.http().get(`/donations/appeals/${appealId}`).set(outsider.auth).expect(404);
      await ctx.http().get(`/donations/appeals/${appealId}`).expect(404);
      expect((await ctx.http().get('/donations/appeals').set(applicant.auth).expect(200)).body).toHaveLength(1);
      expect((await ctx.http().get('/donations/appeals').expect(200)).body).toEqual([]);
    });
  });
});
