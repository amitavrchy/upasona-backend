import 'reflect-metadata';
import { ConsoleLogger, StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { createClientIpResolver, trustedProxiesFromEnv } from './common/http/client-ip.js';
import { setupOpenApi } from './openapi.js';
import { ObserveInstrument } from './observe.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  instrument: ObserveInstrument,
  logger: new ConsoleLogger({
    json: process.env.NODE_ENV === 'production',
    logLevels: ['log', 'warn', 'error', 'fatal'],
    redact: ['password', 'authorization', 'refreshToken', 'accessToken', 'code', 'idToken'],
  }),
});

// req.ip honours forwarding headers only from TRUSTED_PROXIES (rate limits use the same rule).
const { isTrusted } = createClientIpResolver(trustedProxiesFromEnv());
app.set('trust proxy', (addr: string) => isTrusted(addr));
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.useBodyParser('json', { limit: '12mb' });
const origins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
app.enableCors({
  origin: origins.length ? origins : ['http://localhost:3001', 'http://localhost:3002'],
  credentials: true,
  exposedHeaders: ['Retry-After'],
});
app.useGlobalPipes(new StandardSchemaValidationPipe());
app.enableShutdownHooks();
setupOpenApi(app);

const server = app.getHttpServer();
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
