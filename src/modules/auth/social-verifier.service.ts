import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Env } from '../../config/env.js';

export interface SocialIdentity {
  subject: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

const googleJwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const appleJwks = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

/** Verifies Google and Apple ID tokens sent by the apps (signature, issuer, audience, expiry). */
@Injectable()
export class SocialVerifier {
  constructor(private readonly config: ConfigService<Env, true>) {}

  async google(idToken: string): Promise<SocialIdentity> {
    const audience = this.config.get('GOOGLE_CLIENT_IDS');
    if (!audience.length) throw new UnauthorizedException('Google sign-in is not configured');
    try {
      const { payload } = await jwtVerify(idToken, googleJwks, {
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience,
      });
      return {
        subject: String(payload.sub),
        email: typeof payload.email === 'string' ? payload.email : undefined,
        emailVerified: payload.email_verified === true,
        name: typeof payload.name === 'string' ? payload.name : undefined,
      };
    } catch {
      throw new UnauthorizedException('Invalid Google token');
    }
  }

  async apple(idToken: string): Promise<SocialIdentity> {
    const audience = this.config.get('APPLE_CLIENT_IDS');
    if (!audience.length) throw new UnauthorizedException('Apple sign-in is not configured');
    try {
      const { payload } = await jwtVerify(idToken, appleJwks, { issuer: 'https://appleid.apple.com', audience });
      return {
        subject: String(payload.sub),
        email: typeof payload.email === 'string' ? payload.email : undefined,
        emailVerified: payload.email_verified === true || payload.email_verified === 'true',
      };
    } catch {
      throw new UnauthorizedException('Invalid Apple token');
    }
  }
}
