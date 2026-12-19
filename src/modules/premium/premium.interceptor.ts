import { ForbiddenException, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthenticationContext } from '@nestjs/authentication';
import type { Observable } from 'rxjs';
import { MembershipService } from '../membership/membership.service.js';
import { SettingsService } from '../settings/settings.service.js';
import type { AuthUser } from '../users/user.types.js';
import { PREMIUM_FEATURE } from './premium.decorator.js';

/**
 * Lets a call through to a premium feature only for callers with premium. Bound per controller
 * (so it runs inside the authentication scope and sees the caller, signed in or not).
 */
@Injectable()
export class PremiumInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthenticationContext<AuthUser>,
    private readonly settings: SettingsService,
    private readonly membership: MembershipService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const feature = this.reflector.getAllAndOverride<string | null | undefined>(PREMIUM_FEATURE, [context.getHandler(), context.getClass()]);
    if (feature && (await this.settings.get('premium.features')).includes(feature)) {
      const user = this.auth.user;
      if (!user) throw new ForbiddenException({ message: 'Sign in with a premium membership to open this', errorCode: 'premium_required', details: { feature, signedIn: false } });
      const premium = await this.membership.cachedPremium(user);
      if (!premium.active) throw new ForbiddenException({ message: 'This needs premium membership', errorCode: 'premium_required', details: { feature, signedIn: true, reason: premium.reason } });
    }
    return next.handle();
  }
}
