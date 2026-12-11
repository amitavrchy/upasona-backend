import { randomBytes } from 'node:crypto';
import { CryptoService } from './crypto.service.js';

const config = { get: () => randomBytes(32).toString('base64') } as never;

describe('CryptoService', () => {
  const crypto = new CryptoService(config);

  it('round-trips text with a wrapped data key', () => {
    const key = crypto.unwrapDataKey(crypto.newWrappedDataKey());
    const sealed = crypto.encrypt('আজকের ধ্যান: শান্তি', key);
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(crypto.decrypt(sealed, key)).toBe('আজকের ধ্যান: শান্তি');
  });

  it('uses a fresh IV for each encryption', () => {
    const key = crypto.unwrapDataKey(crypto.newWrappedDataKey());
    expect(crypto.encrypt('same', key)).not.toBe(crypto.encrypt('same', key));
  });

  it('rejects tampered ciphertext', () => {
    const key = crypto.unwrapDataKey(crypto.newWrappedDataKey());
    const [v, iv, tag, data] = crypto.encrypt('secret journal', key).split('.');
    const flipped = Buffer.from(data, 'base64url');
    flipped[0] ^= 0xff;
    expect(() => crypto.decrypt([v, iv, tag, flipped.toString('base64url')].join('.'), key)).toThrow();
  });

  it('cannot decrypt with another user key', () => {
    const a = crypto.unwrapDataKey(crypto.newWrappedDataKey());
    const b = crypto.unwrapDataKey(crypto.newWrappedDataKey());
    expect(() => crypto.decrypt(crypto.encrypt('x', a), b)).toThrow();
  });
});
