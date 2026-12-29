import { execFileSync } from 'node:child_process';
import { sql } from 'drizzle-orm';
import { createTestApp, type TestContext } from './helpers.js';

const runRebrand = (...args: string[]) =>
  execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/db/rebrand.ts', ...args], { env: process.env, encoding: 'utf8', timeout: 60_000 });

/** Runs `pnpm db:seed` (via node + tsx cli so it also works on Windows) against the test database (uploads off: no bucket). */
const runSeed = () =>
  execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'src/db/seed/seed.ts'], { env: { ...process.env, S3_BUCKET: '' }, encoding: 'utf8', timeout: 120_000 });

describe('Seed script (e2e)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('is idempotent: a second run inserts nothing', () => {
    expect(runSeed()).toMatch(/Seeded regions: 9,.*conduct_items: 14, membership_tiers: 3/);
    expect(runSeed()).toMatch(/nothing to do/);
  });

  it('seeds published content the public API serves', async () => {
    const regions = await ctx.http().get('/regions').expect(200);
    expect(regions.body.map((r: { code: string }) => r.code).sort()).toEqual(['bd', 'bd-bar', 'bd-ctg', 'bd-khu', 'bd-mym', 'bd-raj', 'bd-ran', 'bd-syl', 'in-kol']);

    const types = await ctx.http().get('/pranayam/types').expect(200);
    expect(types.body.types).toHaveLength(6);

    const nearby = await ctx.http().get('/temples/nearby').query({ lat: 23.75, lng: 90.4 }).expect(200);
    expect(nearby.body.length).toBeGreaterThanOrEqual(2);

    const names = await ctx.http().get('/names').query({ letter: 'A' }).expect(200);
    expect(JSON.stringify(names.body)).toContain('Arjun');
  });

  it('renames the credits of a database seeded under the old name, and nothing else', async () => {
    const count = async (pattern: string) =>
      (await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from baby_names where attribution like ${pattern}`)).rows[0].n;
    const seeded = await count('Daily Vedic Life editorial team');
    expect(seeded).toBeGreaterThan(0);
    await ctx.db.execute(sql`update baby_names set attribution = 'Upasona editorial team'`);
    await ctx.db.execute(sql`update baby_names set attribution = 'Notes on Upasona, 1912' where id = (select id from baby_names limit 1)`);
    await ctx.db.execute(sql`update sources set name = 'Upasona Editorial' where name = 'Daily Vedic Life Editorial'`);

    expect(runRebrand()).toContain(`public.baby_names.attribution: ${seeded - 1}`);
    expect(await count('Upasona%')).toBe(seeded - 1);
    // Seeding again finds the source under its old name.
    expect(runSeed()).toMatch(/nothing to do/);

    runRebrand('--apply');
    expect(await count('Daily Vedic Life editorial team')).toBe(seeded - 1);
    expect(await count('Notes on Upasona, 1912')).toBe(1);
    expect(runRebrand('--apply')).toContain('Nothing to rename');
  });
});
