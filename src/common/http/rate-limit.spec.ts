import { Module, StandardSchemaValidationPipe, type INestApplication, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthController } from '../../modules/auth/auth.controller.js';
import { AuthService } from '../../modules/auth/auth.service.js';
import { createClientIpResolver } from './client-ip.js';
import { CLIENT_IP_RESOLVER, ClientIpMiddleware, rateLimitOptions } from './rate-limit.module.js';

/**
 * The real AuthController (OTP request: 5/min, verify: 10/min) behind the real ThrottlerGuard,
 * tracker and ClientIpMiddleware. Supertest connects over loopback, so the socket peer is 127.0.0.1;
 * `trusted` decides whether that peer counts as a proxy (nginx / Next.js) or as an untrusted visitor.
 */
async function appWith(trusted: string[]): Promise<INestApplication> {
  const resolver = createClientIpResolver(trusted);
  @Module({
    imports: [ThrottlerModule.forRoot(rateLimitOptions({ limit: 120, resolver }))],
    controllers: [AuthController],
    providers: [
      { provide: AuthService, useValue: { requestOtp: vi.fn(async () => ({ sent: true })), verifyOtp: vi.fn(async () => ({ ok: true })) } },
      { provide: CLIENT_IP_RESOLVER, useValue: resolver },
      ClientIpMiddleware,
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  })
  class TestModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(ClientIpMiddleware).forRoutes('*');
    }
  }
  const moduleRef = await Test.createTestingModule({ imports: [TestModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  await app.init();
  return app;
}

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const OTP_REQUEST = { path: '/auth/otp/request', body: { channel: 'email', destination: 'devotee@example.com' }, limit: 5 };
const OTP_VERIFY = { path: '/auth/otp/verify', body: { channel: 'email', destination: 'devotee@example.com', code: '123456' }, limit: 10 };

describe('OTP rate limiting by real client IP', () => {
  let app: INestApplication | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const hit = (route: typeof OTP_REQUEST, headers: Record<string, string> = {}) =>
    request(app!.getHttpServer()).post(route.path).set(headers).send(route.body);

  async function exhaust(route: typeof OTP_REQUEST, headers: Record<string, string>) {
    for (let i = 0; i < route.limit; i++) expect((await hit(route, headers)).status).toBe(200);
    expect((await hit(route, headers)).status).toBe(429);
  }

  for (const route of [OTP_REQUEST, OTP_VERIFY]) {
    describe(route.path, () => {
      it('gives visitors behind a trusted proxy separate buckets (X-Forwarded-For)', async () => {
        app = await appWith(LOOPBACK);
        await exhaust(route, { 'X-Forwarded-For': '203.0.113.1' });
        expect((await hit(route, { 'X-Forwarded-For': '203.0.113.2' })).status).toBe(200);
        expect((await hit(route, { 'X-Forwarded-For': '203.0.113.3, 127.0.0.1' })).status).toBe(200);
      });

      it('gives visitors behind a trusted proxy separate buckets (X-Real-IP)', async () => {
        app = await appWith(LOOPBACK);
        await exhaust(route, { 'X-Real-IP': '198.51.100.1' });
        expect((await hit(route, { 'X-Real-IP': '198.51.100.2' })).status).toBe(200);
      });

      it('makes one forwarded IP share a bucket and hit the limit', async () => {
        app = await appWith(LOOPBACK);
        // nginx direct, Next.js relaying nginx's header, and the IPv4-mapped spelling: same visitor.
        const variants: Record<string, string>[] = [
          { 'X-Forwarded-For': '203.0.113.7' },
          { 'X-Forwarded-For': '203.0.113.7, 127.0.0.1' },
          { 'X-Forwarded-For': '::ffff:203.0.113.7' },
          { 'X-Real-IP': '203.0.113.7' },
        ];
        for (let i = 0; i < route.limit; i++) expect((await hit(route, variants[i % variants.length])).status).toBe(200);
        const res = await hit(route, { 'X-Forwarded-For': '203.0.113.7' });
        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBeDefined();
      });

      it('does not let a visitor bypass the limit by prepending X-Forwarded-For entries', async () => {
        app = await appWith(LOOPBACK);
        // nginx appends the real address, so only the left side changes.
        for (let i = 0; i < route.limit; i++) expect((await hit(route, { 'X-Forwarded-For': `10.0.0.${i}, 203.0.113.8` })).status).toBe(200);
        expect((await hit(route, { 'X-Forwarded-For': '10.9.9.9, 203.0.113.8' })).status).toBe(429);
      });

      it('ignores spoofed X-Forwarded-For / X-Real-IP from an untrusted peer', async () => {
        app = await appWith(['10.255.255.1']); // loopback peer is not a proxy here
        for (let i = 0; i < route.limit; i++) {
          const res = await hit(route, { 'X-Forwarded-For': `203.0.113.${i + 10}`, 'X-Real-IP': `198.51.100.${i + 10}` });
          expect(res.status).toBe(200);
        }
        expect((await hit(route, { 'X-Forwarded-For': '203.0.113.99', 'X-Real-IP': '198.51.100.99' })).status).toBe(429);
        expect((await hit(route)).status).toBe(429);
      });
    });
  }

  it('keeps OTP request and verify in separate buckets for the same visitor', async () => {
    app = await appWith(LOOPBACK);
    await exhaust(OTP_REQUEST, { 'X-Forwarded-For': '203.0.113.20' });
    expect((await hit(OTP_VERIFY, { 'X-Forwarded-For': '203.0.113.20' })).status).toBe(200);
  });
});

describe('rateLimitOptions tracker', () => {
  const resolver = createClientIpResolver(LOOPBACK);
  const getTracker = rateLimitOptions({ limit: 1, resolver }).getTracker!;
  const ctx = undefined as never;

  it('keys signed-in users by id and anonymous visitors by real IP', async () => {
    expect(await getTracker({ user: { id: 'u1' }, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, ctx)).toBe('user:u1');
    expect(await getTracker({ headers: { 'x-forwarded-for': '203.0.113.1' }, socket: { remoteAddress: '127.0.0.1' } }, ctx)).toBe('ip:203.0.113.1');
    expect(await getTracker({ headers: { 'x-forwarded-for': '203.0.113.1' }, socket: { remoteAddress: '203.0.113.200' } }, ctx)).toBe('ip:203.0.113.200');
    expect(await getTracker({ clientIp: '198.51.100.3', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, ctx)).toBe('ip:198.51.100.3');
  });
});
