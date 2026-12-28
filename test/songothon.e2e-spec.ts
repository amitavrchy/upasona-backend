import { sql } from 'drizzle-orm';
import { addDays, localDate } from '../src/common/time/dates.js';
import { createTestApp, publish, signUp, type TestContext } from './helpers.js';

const en = (s: string) => ({ bn: s, en: s });
const meta = () => ({ license: 'CC-BY-SA-4.0' });
type Person = Awaited<ReturnType<typeof signUp>>;

/** The organisation's CRM, seen by central staff and by staff limited to one division. */
describe('Songothon CRM (e2e)', () => {
  let ctx: TestContext;
  let central: Person;
  let dhakaStaff: Person;
  let dhaka: string;
  let sylhet: string;
  let tier: string;
  let president: string;
  let secretary: string;
  const member: Record<'rahim' | 'sita' | 'gopal', { id: string; userId: string }> = {} as never;
  const today = localDate('Asia/Dhaka');

  const as = (p: Person) => ({
    get: (path: string) => ctx.http().get(path).set(p.auth),
    post: (path: string, body: object = {}) => ctx.http().post(path).set(p.auth).send(body),
    put: (path: string, body: object = {}) => ctx.http().put(path).set(p.auth).send(body),
    patch: (path: string, body: object = {}) => ctx.http().patch(path).set(p.auth).send(body),
    del: (path: string) => ctx.http().delete(path).set(p.auth),
  });

  beforeAll(async () => {
    ctx = await createTestApp();
    central = await signUp(ctx, { role: 'super_admin' });
    const region = async (code: string, name: string) =>
      (await ctx.db.execute<{ id: string }>(sql`insert into regions (code, name, country, timezone, latitude, longitude) values (${code}, ${JSON.stringify(en(name))}::jsonb, 'BD', 'Asia/Dhaka', 23.8, 90.4) returning id`)).rows[0].id;
    dhaka = await region('bd', 'Dhaka');
    sylhet = await region('bd-syl', 'Sylhet');
    tier = (await as(central).post('/admin/membership/tiers', { code: 'general', name: en('General'), monthlyFee: 10000 }).expect(201)).body.id;
    president = (await as(central).post('/admin/membership/roles', { code: 'president', name: en('President'), sortOrder: 1 }).expect(201)).body.id;
    secretary = (await as(central).post('/admin/membership/roles', { code: 'secretary', name: en('Secretary'), sortOrder: 2 }).expect(201)).body.id;
    dhakaStaff = await signUp(ctx, { role: 'editor' });
    await as(central).patch(`/admin/users/${dhakaStaff.id}`, { scopeRegionId: dhaka }).expect(200);
    for (const [key, regionId] of [['rahim', dhaka], ['sita', dhaka], ['gopal', sylhet]] as const) {
      const r = await as(central).post('/admin/membership/members', { email: `${key}@crm.local`, fullName: key, tierId: tier, regionId }).expect(201);
      member[key] = { id: r.body.id, userId: r.body.userId };
    }
  });
  afterAll(async () => {
    await ctx.app.close();
  });

  describe('scope', () => {
    it('is set by a super admin only, never on a super admin or an app user', async () => {
      const editor = await signUp(ctx, { role: 'editor' });
      const user = await signUp(ctx);
      await as(editor).patch(`/admin/users/${user.id}`, { scopeRegionId: dhaka }).expect(403);
      await as(central).patch(`/admin/users/${user.id}`, { scopeRegionId: dhaka }).expect(400);
      await as(central).patch(`/admin/users/${editor.id}`, { scopeRegionId: sylhet }).expect(200);
      // Losing the staff role clears it.
      expect((await as(central).patch(`/admin/users/${editor.id}`, { role: 'user' }).expect(200)).body.scopeRegionId).toBeNull();
    });

    it('tells the console the division, and only the modules open to it', async () => {
      const me = (await as(dhakaStaff).get('/admin/rbac/me').expect(200)).body;
      expect(me.division).toMatchObject({ id: dhaka });
      expect(Object.keys(me.permissions).sort()).toEqual(['donations', 'events', 'funds', 'media', 'membership', 'payments', 'regions', 'sources']);
      expect((await as(central).get('/admin/rbac/me').expect(200)).body.division).toBeNull();
    });

    it('shows a division its own members only, and central staff everyone or one division', async () => {
      const names = (r: { body: { fullName: string }[] }) => r.body.map((m) => m.fullName).filter((n) => n in member).sort();
      expect(names(await as(central).get('/admin/membership/members?limit=100').expect(200))).toEqual(['gopal', 'rahim', 'sita']);
      expect(names(await as(central).get(`/admin/membership/members?regionId=${sylhet}`).expect(200))).toEqual(['gopal']);
      expect(names(await as(dhakaStaff).get('/admin/membership/members?limit=100').expect(200))).toEqual(['rahim', 'sita']);
      await as(dhakaStaff).get(`/admin/membership/members?regionId=${sylhet}`).expect(403);
      await as(dhakaStaff).get('/admin/membership/members?regionId=none').expect(403);
    });

    it('hides another division’s member from every route that names one', async () => {
      const g = member.gopal.id;
      const s = as(dhakaStaff);
      const base = `/admin/membership/members/${g}`;
      const pay = { amount: 10000, method: 'cash', paidOn: today, periods: [today.slice(0, 7)] };
      for (const call of [
        s.get(base),
        s.patch(base, { fullName: 'Changed' }),
        s.post(`${base}/status`, { to: 'suspended' }),
        s.post(`${base}/remind`),
        s.post(`${base}/payments`, pay),
        s.post(`${base}/dues/${today.slice(0, 7)}/waive`, { reason: 'no reason' }),
        s.get(`${base}/remarks`),
        s.post(`${base}/remarks`, { body: 'note' }),
        s.post('/admin/membership/tag-members', { membershipIds: [g], add: [tier] }),
        s.get(`/admin/songothon/members/${g}/activity`),
        s.put(`/admin/songothon/members/${g}/purohit`, { services: [{ key: 'havan', name: en('Havan'), durationMinutes: 60 }] }),
      ])
        expect((await call).status).toBe(404);
      expect((await as(central).get(base).expect(200)).body.fullName).toBe('gopal');

      const paid = (await as(central).post(`${base}/payments`, pay).expect(201)).body;
      await s.get(`/admin/membership/payments/${paid.id}/receipt`).expect(404);
      expect((await s.get('/admin/membership/payments').expect(200)).body).toEqual([]);
      expect((await s.get(`/admin/membership/collections?from=${today}&to=${today}`).expect(200)).body).toEqual([]);
      expect((await s.get(`/admin/membership/sheet?period=${today.slice(0, 7)}`).expect(200)).body.map((r: { fullName: string }) => r.fullName).sort()).toEqual(['rahim', 'sita']);
      expect((await s.get('/admin/membership/overview').expect(200)).body.members).toEqual({ active: 2 });
    });

    it('keeps modules with other people’s data, and shared settings, central', async () => {
      const s = as(dhakaStaff);
      for (const path of ['/admin/users', '/admin/audit', '/admin/pandits', '/admin/dashboard/overview']) await s.get(path).expect(403);
      await s.get('/admin/membership/tiers').expect(200);
      await s.patch(`/admin/membership/tiers/${tier}`, { monthlyFee: 1 }).expect(403);
      await s.post('/admin/donations/appeals/estimate', { audience: 'all' }).expect(403);
    });

    it('adds members to its own division, and cannot take or move another’s', async () => {
      const s = as(dhakaStaff);
      const r = await s.post('/admin/membership/members', { email: 'new@crm.local', fullName: 'Notun', tierId: tier }).expect(201);
      expect(r.body).toMatchObject({ regionId: dhaka, regionName: { en: 'Dhaka' } });
      await s.post('/admin/membership/members', { email: 'x@crm.local', fullName: 'X Y', tierId: tier, regionId: sylhet }).expect(403);
      await s.post('/admin/membership/members', { email: 'gopal@crm.local', fullName: 'Gopal', tierId: tier }).expect(409);
      await s.patch(`/admin/membership/members/${r.body.id}`, { regionId: sylhet }).expect(403);
      await as(central).patch(`/admin/membership/members/${r.body.id}`, { regionId: sylhet }).expect(200);
      await s.get(`/admin/membership/members/${r.body.id}`).expect(404);
      await as(central).del(`/admin/membership/members/${r.body.id}`).expect(204);
    });
  });

  describe('members', () => {
    it('fills the division from the app once, then leaves it to staff', async () => {
      const p = await signUp(ctx);
      const added = (await as(central).post('/admin/membership/members', { email: p.email, fullName: 'App person', tierId: tier }).expect(201)).body;
      expect(added.regionId).toBeNull();
      expect((await as(central).get('/admin/membership/members?regionId=none').expect(200)).body.map((m: { id: string }) => m.id)).toContain(added.id);
      await as(p).patch('/me', { regionId: sylhet }).expect(200);
      expect((await as(central).get(`/admin/membership/members/${added.id}`).expect(200)).body.regionId).toBe(sylhet);
      await as(p).patch('/me', { regionId: dhaka }).expect(200);
      expect((await as(central).get(`/admin/membership/members/${added.id}`).expect(200)).body.regionId).toBe(sylhet);
      await as(central).del(`/admin/membership/members/${added.id}`).expect(204);
    });

    it('tags members and filters by tag', async () => {
      const tag = (await as(dhakaStaff).post('/admin/membership/tags', { name: 'New member', color: 'green' }).expect(201)).body;
      await as(central).post('/admin/membership/tags', { name: 'new MEMBER' }).expect(409);
      await as(dhakaStaff).patch(`/admin/membership/tags/${tag.id}`, { name: 'Other' }).expect(403);
      await as(central).post('/admin/membership/tag-members', { membershipIds: [member.rahim.id, member.gopal.id], add: [tag.id] }).expect(200);
      const list = (await as(central).get(`/admin/membership/members?tagId=${tag.id}`).expect(200)).body;
      expect(list.map((m: { fullName: string }) => m.fullName).sort()).toEqual(['gopal', 'rahim']);
      expect(list[0].tags).toEqual([{ id: tag.id, name: 'New member', color: 'green' }]);
      expect((await as(central).get('/admin/membership/tags').expect(200)).body[0].members).toBe(2);
      expect((await as(dhakaStaff).get('/admin/membership/tags').expect(200)).body[0].members).toBe(1);
      await as(central).post('/admin/membership/tag-members', { membershipIds: [member.gopal.id], add: [], remove: [tag.id] }).expect(200);
      expect((await as(central).get(`/admin/membership/members?tagId=${tag.id}`).expect(200)).body).toHaveLength(1);
    });

    it('keeps remarks, removable by their author', async () => {
      const path = `/admin/membership/members/${member.rahim.id}/remarks`;
      const r = (await as(central).post(path, { body: 'Helped at the festival' }).expect(201)).body;
      expect((await as(dhakaStaff).get(path).expect(200)).body).toMatchObject([{ body: 'Helped at the festival', authorName: 'Test User' }]);
      await as(dhakaStaff).del(`${path}/${r.id}`).expect(404);
      await as(central).del(`${path}/${r.id}`).expect(204);
    });

    it('deletes a member added by mistake, but not one with payments', async () => {
      await as(central).del(`/admin/membership/members/${member.gopal.id}`).expect(409);
      // Editors manage members but do not delete them unless a super admin allows it.
      await as(dhakaStaff).del(`/admin/membership/members/${member.sita.id}`).expect(403);
    });

    it('shows upasona, lifestyle, participation and giving on the member', async () => {
      const u = member.rahim.userId;
      await ctx.db.execute(sql`insert into conduct_items (key, name) values ('yoga', ${JSON.stringify(en('Yoga'))}::jsonb), ('bath', ${JSON.stringify(en('Bath'))}::jsonb)`);
      await ctx.db.execute(sql`insert into conduct_logs (user_id, date, done) values (${u}, ${today}, '{yoga,bath}')`);
      await ctx.db.execute(sql`insert into upasona_logs (id, user_id, date, slot, status, duration_seconds, client_updated_at) values (gen_random_uuid(), ${u}, ${today}, 'morning', 'completed', 900, now())`);
      const a = (await as(dhakaStaff).get(`/admin/songothon/members/${member.rahim.id}/activity`).expect(200)).body;
      expect(a.upasona).toMatchObject({ streak: { current: 1 }, lastOn: today });
      expect(a.upasona.months).toHaveLength(12);
      expect(a.upasona.months.at(-1)).toMatchObject({ month: today.slice(0, 7), completed: 1, minutes: 15 });
      expect(a.lifestyle.months.at(-1)).toMatchObject({ activeDays: 1, fullDays: 1 });
      expect(a.lifestyle.thisMonth).toEqual({ yoga: 1, bath: 1 });
      expect(a).toMatchObject({ donations: [], contributions: [], positions: [], purohit: null });
    });
  });

  describe('committees', () => {
    let first: string;
    const role = async (key: keyof typeof member) => (await as(central).get(`/admin/membership/members/${member[key].id}`).expect(200)).body.roleId;

    it('starts a term and gives its members their roles', async () => {
      const c = (await as(dhakaStaff).post('/admin/songothon/committees', { name: en('Dhaka committee'), startsOn: '2026-01-01', endsOn: '2026-12-31' }).expect(201)).body;
      expect(c).toMatchObject({ regionId: dhaka, status: 'draft' });
      first = c.id;
      await as(dhakaStaff).post(`/admin/songothon/committees/${first}/activate`).expect(400);
      await as(dhakaStaff).put(`/admin/songothon/committees/${first}/members`, { members: [{ membershipId: member.gopal.id, roleId: president }] }).expect(400);
      await as(dhakaStaff)
        .put(`/admin/songothon/committees/${first}/members`, { members: [{ membershipId: member.rahim.id, roleId: president }, { membershipId: member.sita.id, roleId: secretary }] })
        .expect(200);
      expect(await role('rahim')).toBeNull();
      await as(dhakaStaff).post(`/admin/songothon/committees/${first}/activate`).expect(200);
      expect([await role('rahim'), await role('sita')]).toEqual([president, secretary]);
    });

    it('renews into next year’s draft, and the new term takes over the roles', async () => {
      const next = (await as(dhakaStaff).post(`/admin/songothon/committees/${first}/renew`).expect(201)).body;
      expect(next).toMatchObject({ status: 'draft', startsOn: '2027-01-01', endsOn: '2027-12-31', previousId: first });
      expect(next.members.map((m: { fullName: string }) => m.fullName)).toEqual(['rahim', 'sita']);
      await as(dhakaStaff).put(`/admin/songothon/committees/${next.id}/members`, { members: [{ membershipId: member.sita.id, roleId: president }] }).expect(200);
      await as(dhakaStaff).post(`/admin/songothon/committees/${next.id}/activate`).expect(200);
      expect([await role('rahim'), await role('sita')]).toEqual([null, president]);
      const old = (await as(dhakaStaff).get(`/admin/songothon/committees/${first}`).expect(200)).body;
      expect(old.status).toBe('ended');
      expect(old.members).toHaveLength(2);
      await as(dhakaStaff).put(`/admin/songothon/committees/${first}/members`, { members: [] }).expect(409);
      await as(dhakaStaff).del(`/admin/songothon/committees/${first}`).expect(409);
      const a = (await as(central).get(`/admin/songothon/members/${member.sita.id}/activity`).expect(200)).body;
      expect(a.positions.map((p: { role: { en: string }; status: string }) => [p.role.en, p.status])).toEqual([['President', 'active'], ['Secretary', 'ended']]);
    });

    it('keeps the central committee apart, and publishes only that one', async () => {
      const c = (await as(central).post('/admin/songothon/committees', { name: en('Central'), startsOn: '2026-01-01', endsOn: '2026-12-31' }).expect(201)).body;
      await as(dhakaStaff).get(`/admin/songothon/committees/${c.id}`).expect(404);
      expect((await as(dhakaStaff).get('/admin/songothon/committees').expect(200)).body).toHaveLength(2);
      expect((await as(central).get('/admin/songothon/committees?regionId=central').expect(200)).body).toHaveLength(1);
      await as(central).put(`/admin/songothon/committees/${c.id}/members`, { members: [{ membershipId: member.gopal.id, roleId: secretary }] }).expect(200);
      await as(central).post(`/admin/songothon/committees/${c.id}/activate`).expect(200);
      await ctx.db.execute(sql`insert into app_settings (key, value) values ('sangathan.showCommittee', 'true'::jsonb) on conflict (key) do update set value = excluded.value`);
      const { MembershipService } = await import('../src/modules/membership/membership.service.js');
      const { REDIS } = await import('../src/common/redis/redis.module.js');
      await ctx.app.get(REDIS).del('settings:all');
      expect(await ctx.app.get(MembershipService).committee()).toEqual([{ name: 'gopal', role: en('Secretary') }]);
    });
  });

  describe('events and attendance', () => {
    let sadhay: string;
    let centralEvent: string;
    let sylhetEvent: string;
    const day = addDays(today, -7);

    beforeAll(async () => {
      const event = (slug: string, regionId: string | null, extra = {}) => ({ slug, title: en(slug), kind: 'sadhay', regionId, startsAt: `${addDays(today, -21)}T04:00:00Z`, endsAt: `${addDays(today, -21)}T05:00:00Z`, recurrence: 'weekly', ...meta(), ...extra });
      sadhay = await publish(ctx, central, '/admin/events', event('dhaka-sadhay', dhaka));
      sylhetEvent = await publish(ctx, central, '/admin/events', event('sylhet-sadhay', sylhet));
      centralEvent = await publish(ctx, central, '/admin/events', event('central-meet', null, { kind: 'onusthan' }));
    });

    it('lists only what a division may see, and lets it change only its own', async () => {
      const s = as(dhakaStaff);
      expect((await s.get('/admin/events').expect(200)).body.items.map((e: { slug: string }) => e.slug).sort()).toEqual(['central-meet', 'dhaka-sadhay']);
      expect(JSON.stringify((await s.get('/admin/events/export').expect(200)).body)).not.toContain('sylhet-sadhay');
      await s.get(`/admin/events/${sylhetEvent}`).expect(404);
      await s.get(`/admin/events/${centralEvent}`).expect(200);
      await s.patch(`/admin/events/${sylhetEvent}`, { venue: 'x' }).expect(404);
      await s.patch(`/admin/events/${centralEvent}`, { venue: 'x' }).expect(403);
      await s.patch(`/admin/events/${sadhay}`, { regionId: sylhet }).expect(403);
      await s.patch(`/admin/events/${sadhay}`, { regionId: null }).expect(403);
      await s.patch(`/admin/events/${sadhay}`, { venue: 'Hall' }).expect(200);
      const bulk = (await s.post('/admin/events/transition', { ids: [sylhetEvent, centralEvent], to: 'archived' }).expect(200)).body;
      expect(bulk).toMatchObject({ moved: 0, failed: 2 });
      const made = (await s.post('/admin/events', { slug: 'own-event', title: en('Own'), startsAt: `${today}T04:00:00Z`, endsAt: `${today}T05:00:00Z`, ...meta() }).expect(201)).body;
      expect(made.regionId).toBe(dhaka);
      const imported = (await s.post('/admin/events/import', { rows: [{ slug: 'imp', title: en('Imp'), regionId: sylhet, startsAt: `${today}T04:00:00Z`, endsAt: `${today}T05:00:00Z`, ...meta() }] }).expect(200)).body;
      expect(imported.created).toBe(0);
    });

    it('invites and lists only the division’s own members', async () => {
      const s = as(dhakaStaff);
      await s.post(`/admin/event-tools/${centralEvent}/invites`, { allMembers: true }).expect(403);
      await s.post(`/admin/event-tools/${sylhetEvent}/invites`, { allMembers: true }).expect(404);
      await as(central).post(`/admin/event-tools/${centralEvent}/invites`, { allMembers: true, contributionAmount: 50000 }).expect(200);
      const seen = (await s.get(`/admin/event-tools/${centralEvent}/invites`).expect(200)).body;
      expect(seen.invites.map((i: { name: string }) => i.name).sort()).toEqual(['rahim', 'sita']);
      expect(seen.totals).toMatchObject({ invited: 2, expected: 100000 });
      const cash = { amount: 50000, method: 'cash', paidOn: today };
      await s.post(`/admin/event-tools/${centralEvent}/invites/${member.gopal.userId}/record`, cash).expect(404);
      await s.post(`/admin/event-tools/${centralEvent}/invites/${member.rahim.userId}/record`, cash).expect(200);
      expect((await s.post(`/admin/event-tools/${sadhay}/invites`, { allMembers: true }).expect(200)).body.invited).toBe(2);
    });

    it('takes attendance per meeting, only on days the event met', async () => {
      const s = as(dhakaStaff);
      const list = (await s.get(`/admin/songothon/events/${sadhay}/sessions`).expect(200)).body;
      expect(list.sessions.map((x: { date: string }) => x.date)).toEqual([today, day, addDays(today, -14), addDays(today, -21)]);
      expect(list.expected).toBe(2);
      const path = (d: string) => `/admin/songothon/events/${sadhay}/sessions/${d}`;
      await s.put(path(addDays(day, 1)), { present: [] }).expect(400);
      await s.put(path(addDays(today, 7)), { present: [] }).expect(400);
      await s.put(path(day), { present: [member.gopal.userId] }).expect(404);
      const roll = (await s.put(path(day), { present: [member.rahim.userId, member.sita.userId], guests: 3 }).expect(200)).body;
      expect(roll.members.filter((m: { present: boolean }) => m.present)).toHaveLength(2);
      // Saving again replaces the list.
      const again = (await s.put(path(day), { present: [member.rahim.userId], guests: 3 }).expect(200)).body;
      expect(again.members.filter((m: { present: boolean }) => m.present).map((m: { fullName: string }) => m.fullName)).toEqual(['rahim']);
      await s.get(`/admin/songothon/events/${sylhetEvent}/sessions`).expect(404);
    });

    it('lets a division mark its own members at a central programme without touching others', async () => {
      const path = `/admin/songothon/events/${centralEvent}/sessions/${day}`;
      await as(central).put(path, { present: [member.gopal.userId, member.sita.userId], guests: 5 }).expect(200);
      const mine = (await as(dhakaStaff).put(path, { present: [member.rahim.userId], guests: 99 }).expect(200)).body;
      expect(mine.members.map((m: { fullName: string }) => m.fullName).sort()).toEqual(['rahim', 'sita']);
      const all = (await as(central).get(path).expect(200)).body;
      expect(all.guests).toBe(5);
      expect(all.members.filter((m: { present: boolean }) => m.present).map((m: { fullName: string }) => m.fullName).sort()).toEqual(['gopal', 'rahim']);
      await as(dhakaStaff).del(path).expect(403);
    });

    it('reports joining over time, by division, and who came most', async () => {
      const r = (await as(central).get('/admin/songothon/attendance').expect(200)).body;
      expect(r.totals).toMatchObject({ meetings: 2, present: 3, guests: 8 });
      expect(r.top[0]).toMatchObject({ fullName: 'rahim', attended: 2 });
      const own = (await as(dhakaStaff).get('/admin/songothon/attendance').expect(200)).body;
      expect(own.totals).toMatchObject({ meetings: 2, present: 2, guests: 3, rate: 50 });
      expect(own.top.map((t: { fullName: string }) => t.fullName)).toEqual(['rahim']);
      expect((await as(central).get('/admin/songothon/attendance?kind=sadhay').expect(200)).body.sessions).toHaveLength(1);
      const p = (await as(central).get(`/admin/songothon/members/${member.rahim.id}/activity`).expect(200)).body.participation;
      expect(p.attended).toBe(2);
    });
  });

  describe('purohit', () => {
    it('makes a member bookable in the app, and takes them off again', async () => {
      const path = `/admin/songothon/members/${member.rahim.id}/purohit`;
      const profile = { services: [{ key: 'havan', name: en('Havan'), durationMinutes: 60 }], city: 'Dhaka', phone: '+8801700000000' };
      const p = (await as(dhakaStaff).put(path, profile).expect(200)).body;
      expect(p).toMatchObject({ active: true, acceptingBookings: true });
      const shown = (await ctx.http().get(`/pandits/${p.id}`).expect(200)).body;
      expect(shown).toMatchObject({ name: { bn: 'rahim' }, regionId: dhaka, verified: true });
      expect(shown.phone).toBeUndefined();
      const user = await signUp(ctx);
      await as(user).post(`/pandits/${p.id}/bookings`, { serviceKey: 'havan', date: addDays(today, 3), startTime: '10:00', address: 'Road 1' }).expect(201);
      expect((await as(dhakaStaff).get('/admin/songothon/purohits').expect(200)).body).toMatchObject([{ fullName: 'rahim', waiting: 1 }]);
      expect((await as(central).get(`/admin/songothon/purohits?regionId=${sylhet}`).expect(200)).body).toEqual([]);
      await as(dhakaStaff).del(path).expect(204);
      await ctx.http().get(`/pandits/${p.id}`).expect(404);
      // Assigning again brings the same profile back.
      expect((await as(dhakaStaff).put(path, profile).expect(200)).body.id).toBe(p.id);
    });
  });

  describe('donations and funds', () => {
    let relief: string;
    let program: string;

    beforeAll(async () => {
      program = await publish(ctx, central, '/admin/events', { slug: 'big-program', title: en('Big programme'), kind: 'onusthan', regionId: dhaka, startsAt: `${today}T04:00:00Z`, endsAt: `${today}T09:00:00Z`, budgetAmount: 900000, ...meta() });
      relief = await publish(ctx, central, '/admin/donations/campaigns', { slug: 'relief', title: en('Relief'), beneficiary: 'Org', regionId: dhaka, eventId: program, ...meta() });
    });

    it('records a donation by hand, with a receipt, in the right account', async () => {
      const s = as(dhakaStaff);
      const base = { campaignId: relief, amount: 200000, paidOn: today };
      await s.post('/admin/donations/record', { ...base, method: 'cash' }).expect(400);
      await s.post('/admin/donations/record', { ...base, method: 'bkash', donorName: 'Someone' }).expect(400);
      await s.post('/admin/donations/record', { ...base, method: 'cash', membershipId: member.gopal.id }).expect(404);
      const d = (await s.post('/admin/donations/record', { ...base, method: 'cash', membershipId: member.rahim.id }).expect(201)).body;
      expect(d).toMatchObject({ status: 'succeeded', regionId: dhaka, donorName: 'rahim', userId: member.rahim.userId });
      expect(d.receiptNo).toMatch(/^UPS-/);
      await s.get(`/admin/donations/${d.id}/receipt`).expect(200).expect('Content-Type', /pdf/);
    });

    it('shows a division its own donations only', async () => {
      const general = await publish(ctx, central, '/admin/donations/campaigns', { slug: 'general', title: en('General'), beneficiary: 'Org', ...meta() });
      const other = (await as(central).post('/admin/donations/record', { campaignId: general, amount: 70000, method: 'cash', paidOn: today, donorName: 'Outsider' }).expect(201)).body;
      expect(other.regionId).toBeNull();
      const s = as(dhakaStaff);
      expect((await s.get('/admin/donations').expect(200)).body.map((d: { amount: number }) => d.amount)).toEqual([200000]);
      await s.post(`/admin/donations/${other.id}/refund`).expect(404);
      await s.get(`/admin/donations/${other.id}/receipt`).expect(404);
      const report = (await s.get(`/admin/donations/report?from=${addDays(today, -2)}&to=${addDays(today, 2)}&groupBy=currency`).expect(200)).body;
      expect(report.rows).toMatchObject([{ amount: 200000 }]);
    });

    it('keeps a cash book, checked by category, division and programme', async () => {
      const s = as(dhakaStaff);
      const spend = { kind: 'expense', category: 'food', amount: 150000, occurredOn: today, description: 'Prasad', eventId: program };
      await s.post('/admin/funds/entries', { ...spend, category: 'grant' }).expect(400);
      await s.post('/admin/funds/entries', { ...spend, regionId: sylhet }).expect(403);
      const e = (await s.post('/admin/funds/entries', spend).expect(201)).body;
      expect(e.regionId).toBe(dhaka);
      const rent = (await as(central).post('/admin/funds/entries', { kind: 'expense', category: 'rent', amount: 30000, occurredOn: today, description: 'Office' }).expect(201)).body;
      await s.patch(`/admin/funds/entries/${rent.id}`, { amount: 1 }).expect(404);
      expect((await s.get('/admin/funds/entries').expect(200)).body).toHaveLength(1);
      await s.patch(`/admin/funds/entries/${e.id}`, { amount: 160000 }).expect(200);
      await s.del(`/admin/funds/entries/${e.id}`).expect(403);
      expect((await as(central).get('/admin/funds/entries/export').expect(200)).text).toContain('Prasad');
    });

    it('adds up dues, donations, contributions and the cash book once each', async () => {
      const all = (await as(central).get('/admin/funds/summary').expect(200)).body;
      const by = Object.fromEntries(all.sources.map((x: { source: string; amount: number }) => [x.source, x.amount]));
      // 10000 dues (gopal), 200000 + 70000 donations, 50000 contribution at the central programme.
      expect(by).toEqual({ dues: 10000, donation: 270000, contribution: 50000, food: 160000, rent: 30000 });
      expect(all).toMatchObject({ opening: 0, income: 330000, expense: 190000, balance: 140000 });
      expect(all.months).toHaveLength(12);
      expect(all.divisions.reduce((n: number, d: { balance: number }) => n + d.balance, 0)).toBe(140000);
      const own = (await as(dhakaStaff).get('/admin/funds/summary').expect(200)).body;
      expect(own).toMatchObject({ income: 200000, expense: 160000, balance: 40000, divisions: [] });
      const later = (await as(central).get(`/admin/funds/summary?from=${addDays(today, 1)}&to=${addDays(today, 2)}`).expect(200)).body;
      expect(later).toMatchObject({ opening: 140000, income: 0, balance: 140000 });
      await as(dhakaStaff).get(`/admin/funds/summary?regionId=${sylhet}`).expect(403);
    });

    it('accounts for a programme and a charity campaign', async () => {
      const p = (await as(dhakaStaff).get(`/admin/funds/programs/${program}`).expect(200)).body;
      expect(p).toMatchObject({ budget: 900000, donations: 200000, raised: 200000, spent: 160000, balance: 40000 });
      expect(p.byCategory).toEqual([{ kind: 'expense', category: 'food', amount: 160000 }]);
      const list = (await as(central).get('/admin/funds/programs').expect(200)).body;
      expect(list.find((x: { id: string }) => x.id !== program)).toMatchObject({ contributions: 50000 });
      expect((await as(dhakaStaff).get('/admin/funds/campaigns').expect(200)).body).toMatchObject([{ raised: 200000, donations: 1, balance: 200000 }]);
      expect((await as(dhakaStaff).get('/admin/funds/options').expect(200)).body.campaigns).toHaveLength(1);
    });
  });

  describe('dashboard', () => {
    it('counts members’ activity, everywhere or in one division', async () => {
      const all = (await as(central).get('/admin/songothon/dashboard').expect(200)).body;
      expect(all.members.active).toBeGreaterThanOrEqual(3);
      expect(all.byDivision.map((d: { regionId: string }) => d.regionId)).toEqual(expect.arrayContaining([dhaka, sylhet]));
      const own = (await as(dhakaStaff).get('/admin/songothon/dashboard').expect(200)).body;
      expect(own.members).toEqual({ active: 2 });
      expect(own.byDivision).toHaveLength(1);
      expect(own.joins.at(-1).joined).toBe(2);
      expect(own.practice.at(-1)).toEqual({ date: today, upasona: 1, lifestyle: 1 });
      await as(dhakaStaff).get(`/admin/songothon/dashboard?regionId=${sylhet}`).expect(403);
      expect((await as(dhakaStaff).get('/admin/songothon/divisions').expect(200)).body).toHaveLength(1);
      const user = await signUp(ctx);
      await as(user).get('/admin/songothon/dashboard').expect(403);
    });
  });
});
