import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';

const ALGO = 'aes-256-gcm';
const VERSION = 'v1';

/**
 * Envelope encryption for private practice data (journals, notes).
 * Each user has a random 32-byte data key; it is stored wrapped with MASTER_KEY.
 * Ciphertext format: v1.<iv>.<tag>.<data>, base64url parts.
 */
@Injectable()
export class CryptoService {
  private readonly masterKey: Buffer;

  constructor(config: ConfigService<Env, true>) {
    this.masterKey = Buffer.from(String(config.get('MASTER_KEY')), 'base64');
  }

  /** A new wrapped data key for a user. */
  newWrappedDataKey(): string {
    return this.seal(randomBytes(32), this.masterKey);
  }

  unwrapDataKey(wrapped: string): Buffer {
    return this.open(wrapped, this.masterKey);
  }

  encrypt(plaintext: string, dataKey: Buffer): string {
    return this.seal(Buffer.from(plaintext, 'utf8'), dataKey);
  }

  decrypt(ciphertext: string, dataKey: Buffer): string {
    return this.open(ciphertext, dataKey).toString('utf8');
  }

  private seal(data: Buffer, key: Buffer): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGO, key, iv);
    const enc = Buffer.concat([cipher.update(data), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
  }

  private open(sealed: string, key: Buffer): Buffer {
    const [version, iv, tag, data] = sealed.split('.');
    if (version !== VERSION || !iv || !tag || data === undefined) throw new Error('Unsupported ciphertext');
    const decipher = createDecipheriv(ALGO, key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]);
  }
}
