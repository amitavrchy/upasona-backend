import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuth } from './jwt-auth.provider.js';
import { OtpService } from './otp.service.js';
import { DrizzleRefreshTokenStore } from './refresh-token.store.js';
import { SocialVerifier } from './social-verifier.service.js';
import { ConsoleSmsSender, HttpSmsSender, SmsSender } from './sms/sms.sender.js';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    SocialVerifier,
    JwtAuth,
    DrizzleRefreshTokenStore,
    {
      provide: SmsSender,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        config.get('SMS_PROVIDER') === 'http' ? new HttpSmsSender(config) : new ConsoleSmsSender(),
    },
  ],
  exports: [AuthService],
})
export class AuthModule {}
