import { defineConfig } from 'vitest/config';

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://upasona:upasona@localhost:5433/upasona_test';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.DATABASE_URL?.includes('_test') ? process.env.DATABASE_URL : TEST_DB,
      REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6380/1',
      JWT_SECRET: 'test-secret-test-secret-test-secret-test-secret',
      MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      OTP_DEV_CODE: '000000',
      // The default sign-in window, whatever a developer's .env says.
      REFRESH_TOKEN_TTL: '365d',
      APPLE_CLIENT_IDS: 'com.softvence.upasona',
      // Chatbot: local hashed embeddings + scripted answerer, no crawl delay.
      VOYAGE_API_KEY: '',
      RAG_MIN_SIMILARITY: '0.2',
      CRAWL_DELAY_MS: '0',
    },
  },
});
