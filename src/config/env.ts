import { z } from 'zod';

const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  APP_NAME: z.string().default('Upasona'),
  PUBLIC_API_URL: z.url().default('http://localhost:3000'),
  CORS_ORIGINS: csv,
  /** The client web app, for links in certificates, receipts and emails. */
  PUBLIC_WEB_URL: z.url().default('http://localhost:3002'),

  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(20),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 bytes'),
  JWT_ISSUER: z.string().default('upasona-api'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL: z.string().default('30d'),
  /** base64-encoded 32-byte key that wraps per-user data keys (AES-256-GCM). */
  MASTER_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'MASTER_KEY must be 32 bytes, base64-encoded'),

  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  /** Dev/test only: accept this fixed OTP code for any destination. Ignored in production. */
  OTP_DEV_CODE: z.string().optional(),

  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('upasona-media'),
  S3_ACCESS_KEY: z.string().default(''),
  S3_SECRET_KEY: z.string().default(''),
  S3_FORCE_PATH_STYLE: z.stringbool().default(true),
  CDN_BASE_URL: z.string().optional(),
  SIGNED_URL_TTL: z.string().default('1h'),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(1025),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z.stringbool().default(false),
  MAIL_FROM: z.string().default('Upasona <no-reply@upasona.app>'),

  SMS_PROVIDER: z.enum(['console', 'http']).default('console'),
  SMS_HTTP_URL: z.string().optional(),
  SMS_HTTP_TOKEN: z.string().optional(),
  SMS_SENDER_ID: z.string().default('UPASONA'),

  GOOGLE_CLIENT_IDS: csv,
  APPLE_CLIENT_IDS: csv,

  /** Firebase service account JSON (raw or base64). Without it, pushes are logged, not sent. */
  FIREBASE_SERVICE_ACCOUNT: z.string().optional(),

  ANTHROPIC_API_KEY: z.string().optional(),
  CHAT_MODEL: z.string().default('claude-opus-5-5'),
  CHAT_EFFORT: z.enum(['low', 'medium', 'high']).default('low'),
  CHAT_MAX_QUESTIONS_PER_HOUR: z.coerce.number().int().positive().default(30),
  /** "bedrock": Claude + Titan embeddings on Amazon Bedrock via the AWS default credential chain (instance role). */
  AI_PROVIDER: z.enum(['anthropic', 'bedrock']).default('anthropic'),
  BEDROCK_REGION: z.string().optional(),
  BEDROCK_CHAT_MODEL_ID: z.string().default('eu.anthropic.claude-opus-5-5'),
  /** Client-side refusal fallback on Bedrock (server-side fallbacks are not available there); empty disables it. */
  BEDROCK_FALLBACK_MODEL_ID: z.string().default('eu.anthropic.claude-opus-4-8'),
  BEDROCK_EMBED_MODEL_ID: z.string().default('amazon.titan-embed-text-v2:0'),
  VOYAGE_API_KEY: z.string().optional(),
  VOYAGE_MODEL: z.string().default('voyage-3.5'),
  RAG_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.45),
  RAG_TOP_K: z.coerce.number().int().positive().default(6),
  /** Minimum pause between requests to one site while crawling (robots.txt Crawl-delay wins when longer). */
  CRAWL_DELAY_MS: z.coerce.number().int().min(0).default(1000),

  PAYMENT_MODE: z.enum(['sandbox', 'live']).default('sandbox'),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  SSLCOMMERZ_STORE_ID: z.string().optional(),
  SSLCOMMERZ_STORE_PASSWORD: z.string().optional(),
  BKASH_APP_KEY: z.string().optional(),
  BKASH_APP_SECRET: z.string().optional(),
  BKASH_USERNAME: z.string().optional(),
  BKASH_PASSWORD: z.string().optional(),
  PAYMENT_RETURN_URL: z.string().default('http://localhost:3002/donate/return'),
  /** Tests only: route every gateway API call to this mock server (refused in production). */
  PAYMENT_MOCK_BASE_URL: z.url().optional(),

  THROTTLE_LIMIT: z.coerce.number().int().positive().default(120),
  MISSED_UPASONA_NUDGE_DELAY_MINUTES: z.coerce.number().int().positive().default(90),

  OBSERVE_APP_KEY: z.string().optional(),
  OBSERVE_APP_SECRET: z.string().optional(),
}).superRefine((env, ctx) => {
  // Production must not boot with the example secrets or any dev/test shortcut.
  if (env.NODE_ENV !== 'production') return;
  const refuse = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (env.JWT_SECRET.includes('dev-only') || env.JWT_SECRET.includes('test-secret')) refuse('JWT_SECRET', 'Set a real JWT_SECRET (openssl rand -base64 32)');
  if (Buffer.from(env.MASTER_KEY, 'base64').toString().startsWith('dev-only')) refuse('MASTER_KEY', 'Set a real MASTER_KEY (openssl rand -base64 32)');
  if (env.OTP_DEV_CODE) refuse('OTP_DEV_CODE', 'OTP_DEV_CODE must not be set in production');
  if (env.PAYMENT_MOCK_BASE_URL) refuse('PAYMENT_MOCK_BASE_URL', 'PAYMENT_MOCK_BASE_URL must not be set in production');
});

export type Env = z.infer<typeof envSchema>;
