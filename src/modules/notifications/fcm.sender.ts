import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import type { Env } from '../../config/env.js';

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, string>;
  /** Android channel / iOS category, e.g. 'upasona'. */
  channel?: string;
  /** High priority + iOS time-sensitive (upasona backup alarms). */
  urgent?: boolean;
  sound?: string;
}

export interface PushResult {
  sent: number;
  failed: number;
  invalidTokens: string[];
}

/** Firebase Cloud Messaging (Android, iOS via APNs, web). Without credentials it logs instead of sending. */
@Injectable()
export class FcmSender {
  private readonly logger = new Logger(FcmSender.name);
  private app: App | null = null;

  constructor(config: ConfigService<Env, true>) {
    const raw = config.get('FIREBASE_SERVICE_ACCOUNT', { infer: true });
    if (!raw) return;
    const json = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    this.app = getApps()[0] ?? initializeApp({ credential: cert(JSON.parse(json)) });
  }

  get configured() {
    return this.app !== null;
  }

  async send(tokens: string[], msg: PushMessage): Promise<PushResult> {
    if (!tokens.length) return { sent: 0, failed: 0, invalidTokens: [] };
    if (!this.app) {
      this.logger.log(`[push:logged] ${tokens.length} device(s): ${msg.title}`);
      return { sent: tokens.length, failed: 0, invalidTokens: [] };
    }
    const result = { sent: 0, failed: 0, invalidTokens: [] as string[] };
    for (let i = 0; i < tokens.length; i += 500) {
      const batch = tokens.slice(i, i + 500);
      const res = await getMessaging(this.app).sendEachForMulticast({
        tokens: batch,
        notification: { title: msg.title, body: msg.body },
        data: msg.data,
        android: {
          priority: msg.urgent ? 'high' : 'normal',
          notification: { channelId: msg.channel ?? 'general', sound: msg.sound ?? 'default' },
        },
        apns: {
          headers: { 'apns-priority': msg.urgent ? '10' : '5' },
          payload: {
            aps: {
              sound: msg.sound ? `${msg.sound}.caf` : 'default',
              category: msg.channel,
              ...(msg.urgent ? { 'interruption-level': 'time-sensitive' } : {}),
            },
          },
        },
        webpush: { notification: { title: msg.title, body: msg.body } },
      });
      res.responses.forEach((r, idx) => {
        if (r.success) result.sent++;
        else {
          result.failed++;
          const code = r.error?.code ?? '';
          if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token')) {
            result.invalidTokens.push(batch[idx]);
          }
        }
      });
    }
    return result;
  }
}
