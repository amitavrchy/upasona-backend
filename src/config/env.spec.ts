import { envSchema } from './env.js';

const base = {
  DATABASE_URL: 'postgres://x@localhost/db',
  JWT_SECRET: 'a'.repeat(48),
  MASTER_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('envSchema', () => {
  it('accepts development shortcuts outside production', () => {
    expect(envSchema.safeParse({ ...base, OTP_DEV_CODE: '123456' }).success).toBe(true);
  });

  it('refuses example secrets and dev shortcuts in production', () => {
    const res = envSchema.safeParse({
      ...base,
      NODE_ENV: 'production',
      JWT_SECRET: 'dev-only-change-me-dev-only-change-me-0123456789',
      MASTER_KEY: 'ZGV2LW9ubHktbWFzdGVyLWtleS0zMi1ieXRlcyEhISE=',
      OTP_DEV_CODE: '123456',
      PAYMENT_MOCK_BASE_URL: 'http://127.0.0.1:1',
    });
    expect(res.success).toBe(false);
    expect(res.error?.issues.map((i) => i.path[0]).sort()).toEqual(['JWT_SECRET', 'MASTER_KEY', 'OTP_DEV_CODE', 'PAYMENT_MOCK_BASE_URL']);
  });

  it('accepts a real production configuration', () => {
    expect(envSchema.safeParse({ ...base, NODE_ENV: 'production' }).success).toBe(true);
  });
});
