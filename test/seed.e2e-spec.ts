import { execFileSync } from 'node:child_process';
import { createTestApp, type TestContext } from './helpers.js';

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
});
