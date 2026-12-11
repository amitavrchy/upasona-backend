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
      APPLE_CLIENT_IDS: 'com.softvence.upasona',
      // Chatbot: local hashed embeddings + scripted answerer, no crawl delay.
      VOYAGE_API_KEY: '',
      RAG_MIN_SIMILARITY: '0.2',
      CRAWL_DELAY_MS: '0',
      // Payments: every gateway talks to the mock server in test/community.e2e-spec.ts.
      PAYMENT_MOCK_BASE_URL: 'http://127.0.0.1:45871',
      STRIPE_SECRET_KEY: 'sk_test_upasona',
      STRIPE_WEBHOOK_SECRET: 'whsec_upasona',
      RAZORPAY_KEY_ID: 'rzp_test_upasona',
      RAZORPAY_KEY_SECRET: 'rzp_secret_upasona',
      RAZORPAY_WEBHOOK_SECRET: 'rzp_webhook_upasona',
      SSLCOMMERZ_STORE_ID: 'upasona_test',
      SSLCOMMERZ_STORE_PASSWORD: 'upasona_test@ssl',
      BKASH_APP_KEY: 'bk_app',
      BKASH_APP_SECRET: 'bk_secret',
      BKASH_USERNAME: 'bk_user',
      BKASH_PASSWORD: 'bk_pass',
    },
  },
});
