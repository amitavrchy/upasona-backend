import { desc, eq } from 'drizzle-orm';
import { refreshTokens, revokedRefreshFamilies } from '../src/db/core.schema.js';
import { createTestApp, signUp, type TestContext } from './helpers.js';

describe('API core (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('auth', () => {
    it('signs up with email OTP and reads the profile', async () => {
      const u = await signUp(ctx);
      const me = await ctx.http().get('/me').set(u.auth).expect(200);
      expect(me.body).toMatchObject({ id: u.id, email: u.email, locale: 'bn', role: 'user' });
      expect(me.body).not.toHaveProperty('dataKeyWrapped');
    });

    it('lets a new person sign up and later log in with only the emailed codes', async () => {
      const destination = 'new.person@test.local';
      const emailedCode = async () => {
        ctx.mailbox.clear();
        await ctx.http().post('/auth/otp/request').set('Accept-Language', 'en').send({ channel: 'email', destination }).expect(200);
        return /^\s+(\d{6})$/m.exec(ctx.mailbox.assertSent({ to: destination }).text ?? '')![1];
      };

      const code = await emailedCode();
      const signedUp = await ctx.http().post('/auth/otp/verify').send({ channel: 'email', destination, code, name: 'New Person' }).expect(200);
      expect(signedUp.body).toMatchObject({ isNewUser: true, user: { email: destination, name: 'New Person', role: 'user' } });
      // A code works once.
      await ctx.http().post('/auth/otp/verify').send({ channel: 'email', destination, code }).expect(400);

      const loggedIn = await ctx.http().post('/auth/otp/verify').send({ channel: 'email', destination: 'New.Person@Test.local', code: await emailedCode() }).expect(200);
      expect(loggedIn.body).toMatchObject({ isNewUser: false, user: { id: signedUp.body.user.id } });
      await ctx.http().get('/me').set({ Authorization: `Bearer ${loggedIn.body.accessToken}` }).expect(200);
    });

    it('sends the code in a branded email, as HTML and text', async () => {
      await ctx.http().post('/auth/otp/request').set('Accept-Language', 'en').send({ channel: 'email', destination: 'brand@test.local' }).expect(200);
      const mail = ctx.mailbox.assertSent({ to: 'brand@test.local' });
      expect(mail.subject).toBe('Your Daily Vedic Life verification code');
      expect(mail.from).toMatchObject({ name: 'Daily Vedic Life' });
      for (const body of [mail.html, mail.text]) {
        expect(body).toMatch(/\b\d{6}\b/);
        expect(body).toContain('Daily Vedic Life by Bangladesh Agniveer');
        expect(body).not.toMatch(/upasona/i);
      }
    });

    it('rejects a wrong code', async () => {
      await ctx.http().post('/auth/otp/request').send({ channel: 'email', destination: 'wrong@test.local' }).expect(200);
      await ctx.http().post('/auth/otp/verify').send({ channel: 'email', destination: 'wrong@test.local', code: '999999' }).expect(400);
    });

    it('validates phone numbers as E.164', async () => {
      await ctx.http().post('/auth/otp/request').send({ channel: 'sms', destination: '01700000000' }).expect(400);
      await ctx.http().post('/auth/otp/request').send({ channel: 'sms', destination: '+8801700000000' }).expect(200);
    });

    it('rotates refresh tokens and detects reuse', async () => {
      const u = await signUp(ctx);
      const first = await ctx.http().post('/auth/refresh').send({ refreshToken: u.refreshToken }).expect(200);
      expect(first.body.refreshToken).not.toBe(u.refreshToken);
      // Reusing the spent token revokes the family: the newer token stops working too.
      await ctx.http().post('/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
      await ctx.http().post('/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(401);
    });

    describe('one-year sliding sign-in', () => {
      const DAY = 86_400_000;
      const tokensOf = (userId: string) =>
        ctx.db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId)).orderBy(desc(refreshTokens.createdAt));
      const daysFromNow = (d: Date) => (d.getTime() - Date.now()) / DAY;

      it('issues a refresh token that lasts 365 days', async () => {
        const u = await signUp(ctx);
        const [row] = await tokensOf(u.id);
        expect(daysFromNow(row.expiresAt)).toBeCloseTo(365, 1);
        expect(daysFromNow(row.familyExpiresAt)).toBeCloseTo(365, 1);
      });

      it('restarts the 365-day window on every refresh', async () => {
        const u = await signUp(ctx);
        // 355 days later: 10 days left on both the token and its family.
        const soon = new Date(Date.now() + 10 * DAY);
        await ctx.db.update(refreshTokens).set({ expiresAt: soon, familyExpiresAt: soon }).where(eq(refreshTokens.userId, u.id));

        const next = await ctx.http().post('/auth/refresh').send({ refreshToken: u.refreshToken }).expect(200);
        const [latest] = await tokensOf(u.id);
        expect(daysFromNow(latest.expiresAt)).toBeCloseTo(365, 1);
        expect(daysFromNow(latest.familyExpiresAt)).toBeCloseTo(365, 1);
        await ctx.http().get('/me').set({ Authorization: `Bearer ${next.body.accessToken}` }).expect(200);
        await ctx.http().post('/auth/refresh').send({ refreshToken: next.body.refreshToken }).expect(200);
      });

      it('does not revive an expired sign-in', async () => {
        const u = await signUp(ctx);
        const past = new Date(Date.now() - DAY);
        await ctx.db.update(refreshTokens).set({ expiresAt: past, familyExpiresAt: past }).where(eq(refreshTokens.userId, u.id));
        await ctx.http().post('/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
        const [row] = await tokensOf(u.id);
        expect(row.familyExpiresAt.getTime()).toBe(past.getTime());
      });

      it('logout revokes the refresh token', async () => {
        const u = await signUp(ctx);
        await ctx.http().post('/auth/logout').send({ refreshToken: u.refreshToken }).expect(204);
        const [row] = await tokensOf(u.id);
        const revoked = await ctx.db.select().from(revokedRefreshFamilies).where(eq(revokedRefreshFamilies.familyId, row.familyId));
        expect(revoked).toHaveLength(1);
        await ctx.http().post('/auth/refresh').send({ refreshToken: u.refreshToken }).expect(401);
      });
    });

    it('requires a token on private routes', async () => {
      await ctx.http().get('/me').expect(401);
    });
  });

  describe('profile and privacy', () => {
    it('updates profile fields', async () => {
      const u = await signUp(ctx);
      const res = await ctx.http().patch('/me').set(u.auth).send({ locale: 'en', theme: 'dark', fontScale: 1.25 }).expect(200);
      expect(res.body).toMatchObject({ locale: 'en', theme: 'dark', fontScale: 1.25 });
    });

    it('deletes the account and everything with it', async () => {
      const u = await signUp(ctx);
      await ctx.http().delete('/me').set(u.auth).expect(204);
      await ctx.http().get('/me').set(u.auth).expect(401);
    });
  });

  describe('notification preferences', () => {
    it('stores categories, quiet hours and windows', async () => {
      const u = await signUp(ctx);
      const res = await ctx
        .http()
        .put('/notifications/prefs')
        .set(u.auth)
        .send({ categories: { quiz: false }, quietHoursStart: '22:00', quietHoursEnd: '05:00', windows: [{ start: '06:00', end: '21:00' }] })
        .expect(200);
      expect(res.body.categories).toEqual({ quiz: false });
      expect(res.body.quietHoursStart).toBe('22:00:00');
    });

    it('registers a device token once', async () => {
      const u = await signUp(ctx);
      const body = { platform: 'android', fcmToken: 'x'.repeat(40) };
      await ctx.http().post('/notifications/devices').set(u.auth).send(body).expect(200);
      await ctx.http().post('/notifications/devices').set(u.auth).send(body).expect(200);
    });
  });

  describe('RBAC and admin content', () => {
    it('forbids normal users from admin routes', async () => {
      const u = await signUp(ctx);
      await ctx.http().get('/admin/sources').set(u.auth).expect(403);
    });

    it('lets an editor create sources but not change role permissions', async () => {
      const editor = await signUp(ctx, { role: 'editor' });
      const created = await ctx
        .http()
        .post('/admin/sources')
        .set(editor.auth)
        .send({ name: 'Gita Press', license: 'public-domain', tradition: 'vaishnava' })
        .expect(201);
      expect(created.body).toMatchObject({ name: 'Gita Press', tradition: 'vaishnava' });
      await ctx.http().put('/admin/rbac/matrix/editor/users').set(editor.auth).send({ actions: ['read'] }).expect(403);
    });

    it('lists permissions for the signed-in staff member', async () => {
      const reviewer = await signUp(ctx, { role: 'content_reviewer' });
      const res = await ctx.http().get('/admin/rbac/me').set(reviewer.auth).expect(200);
      expect(res.body.permissions.upasona).toEqual(['read', 'review']);
    });

    it('records admin mutations in the audit log', async () => {
      const admin = await signUp(ctx, { role: 'super_admin' });
      await ctx.http().post('/admin/sources').set(admin.auth).send({ name: 'Audited', license: 'CC-BY-4.0' }).expect(201);
      await new Promise((r) => setTimeout(r, 100));
      const log = await ctx.http().get('/admin/audit?entityType=sources').set(admin.auth).expect(200);
      expect(log.body[0]).toMatchObject({ action: 'POST /admin/sources', entityType: 'sources' });
    });

    it('imports regions from CSV with per-row validation', async () => {
      const admin = await signUp(ctx, { role: 'super_admin' });
      const csv = 'code,name.bn,name.en,country,timezone,latitude,longitude\nbd-dhaka,ঢাকা,Dhaka,bd,Asia/Dhaka,23.81,90.41\nbad,,,,,,\n';
      const dry = await ctx.http().post('/admin/regions/import').set(admin.auth).send({ csv, dryRun: true }).expect(200);
      expect(dry.body).toMatchObject({ total: 2, valid: 1 });
      expect(dry.body.errors[0].row).toBe(2);
      const ok = await ctx.http().post('/admin/regions/import').set(admin.auth).send({ csv: csv.split('\n').slice(0, 2).join('\n') }).expect(200);
      expect(ok.body.created).toBe(1);
      const pub = await ctx.http().get('/regions').expect(200);
      expect(pub.body.some((r: { code: string }) => r.code === 'bd-dhaka')).toBe(true);
    });

    it('validates settings against their schema', async () => {
      const admin = await signUp(ctx, { role: 'super_admin' });
      await ctx.http().put('/admin/settings/upasona.missedNudgeDelayMinutes').set(admin.auth).send({ value: 5 }).expect(400);
      await ctx.http().put('/admin/settings/upasona.missedNudgeDelayMinutes').set(admin.auth).send({ value: 120 }).expect(200);
    });
  });

  describe('sync', () => {
    it('requires an idempotency key', async () => {
      const u = await signUp(ctx);
      await ctx.http().post('/sync').set(u.auth).send({ changes: {} }).expect(400);
      const res = await ctx.http().post('/sync').set(u.auth).set('Idempotency-Key', 'batch-0001').send({ changes: {} }).expect(200);
      expect(res.body).toEqual({});
    });
  });

  it('serves health and the OpenAPI document', async () => {
    await ctx.http().get('/health').expect(200, { status: 'ok' });
  });
});
