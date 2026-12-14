import { describe, expect, it } from 'vitest';
import { s3Credentials } from './media.module.js';

describe('s3Credentials', () => {
  it('returns static keys when both are set', () => {
    expect(s3Credentials('a', 'b')).toEqual({ accessKeyId: 'a', secretAccessKey: 'b' });
  });

  it('uses the default AWS credential chain (instance role) without static keys', async () => {
    const creds = s3Credentials('', '', () => Promise.resolve({ accessKeyId: 'ASIA', secretAccessKey: 's', sessionToken: 't' }));
    expect(typeof creds).toBe('function');
    await expect((creds as () => Promise<unknown>)()).resolves.toEqual({ accessKeyId: 'ASIA', secretAccessKey: 's', sessionToken: 't' });
  });

  it('defers the error to the first media call when no credentials exist', async () => {
    const creds = s3Credentials('', '', () => Promise.reject(new Error('Could not load credentials from any providers')));
    await expect((creds as () => Promise<unknown>)()).rejects.toThrow(/not configured/);
  });
});
