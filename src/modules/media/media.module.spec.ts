import { describe, expect, it } from 'vitest';
import { s3Credentials } from './media.module.js';

describe('s3Credentials', () => {
  it('returns static keys when both are set', () => {
    expect(s3Credentials('a', 'b')).toEqual({ accessKeyId: 'a', secretAccessKey: 'b' });
  });

  it('defers the error to the first media call when keys are missing', async () => {
    const creds = s3Credentials('', '');
    expect(typeof creds).toBe('function');
    await expect((creds as () => Promise<unknown>)()).rejects.toThrow(/not configured/);
  });
});
