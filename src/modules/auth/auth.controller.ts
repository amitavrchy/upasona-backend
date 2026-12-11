import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser, Public } from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ReqLocale } from '../../common/http/locale.decorator.js';
import type { Locale } from '../../common/localized.js';
import type { AuthUser } from '../users/user.types.js';
import { AuthService } from './auth.service.js';
import {
  otpRequestSchema,
  otpVerifySchema,
  refreshSchema,
  socialSchema,
  type OtpRequest,
  type OtpVerify,
  type SocialSignIn,
} from './auth.schemas.js';
import type { z } from 'zod';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('otp/request')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  requestOtp(@Body({ schema: otpRequestSchema }) body: OtpRequest, @ReqLocale() locale: Locale) {
    return this.auth.requestOtp(body, locale);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verifyOtp(@Body({ schema: otpVerifySchema }) body: OtpVerify, @ReqLocale() locale: Locale) {
    return this.auth.verifyOtp(body, locale);
  }

  @Public()
  @Post('google')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  google(@Body({ schema: socialSchema }) body: SocialSignIn) {
    return this.auth.google(body);
  }

  @Public()
  @Post('apple')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  apple(@Body({ schema: socialSchema }) body: SocialSignIn) {
    return this.auth.apple(body);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  refresh(@Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>) {
    await this.auth.revoke(body.refreshToken);
  }

  @ApiBearerAuth()
  @Can.Anyone()
  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(@CurrentUser() user: AuthUser) {
    await this.auth.revokeAll(user.id);
  }
}
