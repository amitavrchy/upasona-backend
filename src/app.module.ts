import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { AcceptLanguageLocaleResolver, I18nModule, InMemoryI18nLoader, QueryLocaleResolver } from '@nestjs/i18n';
import { LogMailTransport, MailModule, SmtpTransport } from '@nestjs/mail';
import { envSchema, type Env } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { ObserveModule } from './observe.js';
import { AuditModule } from './common/audit/audit.module.js';
import { ContentModule } from './common/content/content.module.js';
import { ModerationModule } from './common/moderation/moderation.module.js';
import { CryptoModule } from './common/crypto/crypto.module.js';
import { AllExceptionsFilter } from './common/http/http-exception.filter.js';
import { RateLimitModule } from './common/http/rate-limit.module.js';
import { catalogs } from './common/i18n/catalogs.js';
import { QueueModule } from './common/queue/queue.module.js';
import { SchedulerModule } from './common/queue/scheduler.module.js';
import { RedisModule } from './common/redis/redis.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MediaModule } from './modules/media/media.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PrivacyModule } from './modules/privacy/privacy.module.js';
import { RbacModule } from './modules/rbac/rbac.module.js';
import { SettingsModule } from './modules/settings/settings.module.js';
import { SyncModule } from './modules/sync/sync.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { FEATURE_MODULES } from './feature-modules.js';
import { TenantsModule } from './modules/tenants/tenants.module.js';

@Module({
  imports: [
    ObserveModule.forRoot({
      enabled: process.env.NODE_ENV === 'production' && !!process.env.OBSERVE_APP_KEY,
      appKey: process.env.OBSERVE_APP_KEY ?? '',
      appSecret: process.env.OBSERVE_APP_SECRET ?? '',
      serviceId: 'upasona-backend',
      http: { ignore: ['/health', '/ready'] },
    }),
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    I18nModule.forRoot({
      loader: new InMemoryI18nLoader(catalogs),
      resolvers: [new QueryLocaleResolver('lang'), new AcceptLanguageLocaleResolver()],
      defaultLocale: 'bn',
      supportedLocales: ['bn', 'en', 'hi', 'sa'],
      fallbacks: { sa: 'hi', hi: 'en', en: 'bn' },
      missingKey: 'fallback',
    }),
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        from: config.get('MAIL_FROM'),
        transport: config.get('SMTP_HOST', { infer: true })
          ? new SmtpTransport({
              host: config.get('SMTP_HOST', { infer: true }),
              port: config.get('SMTP_PORT'),
              secure: config.get('SMTP_SECURE'),
              startTls: config.get('SMTP_SECURE') ? 'never' : 'opportunistic',
              ...(config.get('SMTP_USER', { infer: true })
                ? { auth: { user: config.get('SMTP_USER', { infer: true })!, pass: config.get('SMTP_PASS', { infer: true }) ?? '' } }
                : {}),
            })
          : new LogMailTransport(),
      }),
    }),
    EventEmitterModule.forRoot(),
    DbModule,
    RedisModule,
    QueueModule,
    CryptoModule,
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        accessToken: { key: config.get('JWT_SECRET'), issuer: config.get('JWT_ISSUER'), ttl: config.get('ACCESS_TOKEN_TTL') as never },
        // The family cap equals the window and slides on each refresh (AuthService.refresh), so no forced logout.
        refreshToken: { ttl: config.get('REFRESH_TOKEN_TTL') as never, absoluteTtl: config.get('REFRESH_TOKEN_TTL') as never },
      }),
    }),
    AuthorizationModule.forRoot(),
    RateLimitModule,
    RbacModule,
    AuditModule,
    ContentModule,
    ModerationModule,
    SchedulerModule,
    UsersModule,
    AuthModule,
    MediaModule,
    CatalogModule,
    SettingsModule,
    NotificationsModule,
    SyncModule,
    PrivacyModule,
    HealthModule,
    TenantsModule,
    ...FEATURE_MODULES,
  ],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule {}
