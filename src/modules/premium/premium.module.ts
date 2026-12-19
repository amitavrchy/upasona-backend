import { Controller, Get, Global, Module } from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MembershipModule } from '../membership/membership.module.js';
import { MembershipService } from '../membership/membership.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from '../users/user.types.js';
import { PremiumInterceptor } from './premium.interceptor.js';

@ApiTags('premium')
@ApiBearerAuth()
@Can.Anyone()
@Controller('me/premium')
export class MyPremiumController {
  constructor(
    private readonly membership: MembershipService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The caller's premium: on or off and why, until when it lasts unpaid, which features need it,
   * what it includes and the month bundles on offer (paid as dues: POST /me/membership/payments).
   */
  @Get()
  async mine(@CurrentUser() user: AuthUser) {
    const [state, features, packages, benefits, graceDays] = await Promise.all([
      this.membership.cachedPremium(user, true),
      this.settings.get('premium.features'),
      this.settings.get('premium.packages'),
      this.settings.get('premium.benefits'),
      this.settings.get('premium.graceDays'),
    ]);
    return { ...state, features, packages, benefits, graceDays };
  }
}

/** Premium access: the interceptor premium features bind, and the caller's own status. */
@Global()
@Module({ imports: [MembershipModule], controllers: [MyPremiumController], providers: [PremiumInterceptor], exports: [PremiumInterceptor, MembershipModule] })
export class PremiumModule {}
