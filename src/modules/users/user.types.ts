import type { UserRole } from '../../db/core.schema.js';

/** The signed-in user, loaded on every request (roles are never read from token claims). */
export interface AuthUser {
  id: string;
  role: UserRole;
  email: string | null;
  phone: string | null;
  name: string | null;
  locale: 'bn' | 'en' | 'hi' | 'sa';
  timezone: string;
  regionId: string | null;
  disabled: boolean;
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}
