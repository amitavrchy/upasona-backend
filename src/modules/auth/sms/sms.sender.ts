import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.js';

export abstract class SmsSender {
  abstract send(to: string, text: string): Promise<void>;
}

/** Development: prints the SMS instead of sending it. */
@Injectable()
export class ConsoleSmsSender extends SmsSender {
  private readonly logger = new Logger('SMS');
  async send(to: string, text: string) {
    this.logger.log(`to=${to.slice(0, -4)}**** ${text}`);
  }
}

/**
 * Generic HTTP SMS gateway (most Bangladeshi and Indian gateways accept a JSON POST).
 * Body: { to, from, text }, bearer token auth. Adapt the mapping per vendor here.
 */
@Injectable()
export class HttpSmsSender extends SmsSender {
  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }
  async send(to: string, text: string) {
    const url = this.config.get('SMS_HTTP_URL', { infer: true });
    if (!url) throw new Error('SMS_HTTP_URL is not configured');
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.get('SMS_HTTP_TOKEN', { infer: true }) ?? ''}`,
      },
      body: JSON.stringify({ to, from: this.config.get('SMS_SENDER_ID'), text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`SMS gateway answered ${res.status}`);
  }
}
