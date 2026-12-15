import { currentTenant } from '../../common/tenancy/tenant-context.js';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { TokenService } from '@nestjs/authentication';
import { UsersRepository } from '../users/users.repository.js';
import type { AuthUser } from '../users/user.types.js';
import type { Locale } from '../../common/localized.js';
import { OtpService } from './otp.service.js';
import { SocialVerifier } from './social-verifier.service.js';
import type { OtpRequest, OtpVerify, SocialSignIn } from './auth.schemas.js';

export interface SignInResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: Pick<AuthUser, 'id' | 'role' | 'name' | 'email' | 'phone' | 'locale'>;
  isNewUser: boolean;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly otp: OtpService,
    private readonly social: SocialVerifier,
    private readonly users: UsersRepository,
    private readonly tokens: TokenService,
  ) {}

  requestOtp(body: OtpRequest, locale: Locale) {
    return this.otp.request(body.channel, body.destination, locale);
  }

  async verifyOtp(body: OtpVerify, locale: Locale): Promise<SignInResult> {
    await this.otp.verify(body.destination, body.code, locale);
    const contact = body.channel === 'email' ? { email: body.destination } : { phone: body.destination };
    const before = body.channel === 'email' ? await this.users.findByEmail(body.destination) : await this.users.findByPhone(body.destination);
    const user = await this.users.findOrCreateByContact(contact, body.name);
    return this.issue(user, 'otp', !before);
  }

  async google(body: SocialSignIn) {
    const identity = await this.social.google(body.idToken);
    const user = await this.users.findOrCreateBySocial(
      'google',
      identity.subject,
      identity.emailVerified ? identity.email : undefined,
      body.name ?? identity.name,
    );
    return this.issue(user, 'google', false);
  }

  async apple(body: SocialSignIn) {
    const identity = await this.social.apple(body.idToken);
    const user = await this.users.findOrCreateBySocial(
      'apple',
      identity.subject,
      identity.emailVerified ? identity.email : undefined,
      body.name,
    );
    return this.issue(user, 'apple', false);
  }

  refresh(refreshToken: string) {
    return this.tokens.refresh(refreshToken);
  }

  async revoke(refreshToken: string) {
    await this.tokens.revoke(refreshToken);
  }

  async revokeAll(userId: string) {
    await this.tokens.revokeAll(userId);
  }

  private async issue(user: AuthUser, method: string, isNewUser: boolean): Promise<SignInResult> {
    if (user.disabled) throw new UnauthorizedException('Account disabled');
    // A tenant's tokens name it, so they never work in the main app or another tenant.
    const tn = currentTenant().code;
    const pair = await this.tokens.issue(user.id, { method, ...(tn ? { claims: { tn } } : {}) });
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      expiresIn: pair.expiresIn,
      user: { id: user.id, role: user.role, name: user.name, email: user.email, phone: user.phone, locale: user.locale },
      isNewUser,
    };
  }
}
