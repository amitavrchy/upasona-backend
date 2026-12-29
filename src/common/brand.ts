import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { currentTenant } from './tenancy/tenant-context.js';

export interface Brand {
  /** The app's name, as people know it. */
  app: string;
  /** How emails sign off, e.g. "Daily Vedic Life by Bangladesh Agniveer". */
  signature: string;
  /** The app's name for file names, e.g. "daily-vedic-life". */
  slug: string;
}

/** Whose name goes on emails, SMS and PDFs: the organisation the work runs for, else the main app. */
export function currentBrand(config: ConfigService<Env, true>): Brand {
  const { tenant } = currentTenant();
  const app: string = tenant ? tenant.branding.appName : config.get('APP_NAME', { infer: true });
  const org: string = tenant ? tenant.name : config.get('ORG_NAME', { infer: true });
  return {
    app,
    signature: org && org !== app ? `${app} by ${org}` : app,
    // Names without Latin letters (e.g. Bangla) leave nothing: use a neutral word.
    slug: app.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app',
  };
}
