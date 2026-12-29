import { describe, expect, it } from 'vitest';
import { createClientIpResolver, normalizeIp, parseTrustedProxies, trustedProxiesFromEnv } from './client-ip.js';
import { envSchema } from '../../config/env.js';

const req = (peer: string | undefined, headers: Record<string, string | string[]> = {}) => ({ headers, socket: { remoteAddress: peer } });

describe('client IP resolver', () => {
  const { resolve, isTrusted } = createClientIpResolver();

  it('trusts loopback by default, in every spelling', () => {
    expect(isTrusted('127.0.0.1')).toBe(true);
    expect(isTrusted('::1')).toBe(true);
    expect(isTrusted('::ffff:127.0.0.1')).toBe(true);
    expect(isTrusted('203.0.113.9')).toBe(false);
    expect(isTrusted('not-an-ip')).toBe(false);
    expect(isTrusted(undefined)).toBe(false);
  });

  it('reads X-Forwarded-For from a trusted proxy', () => {
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.9');
    expect(resolve(req('::ffff:127.0.0.1', { 'x-forwarded-for': '2001:db8::7' }))).toBe('2001:db8::7');
  });

  it('takes the right-most untrusted hop, so a visitor-prepended entry is ignored', () => {
    // nginx $proxy_add_x_forwarded_for appends the real peer after whatever the visitor sent.
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' }))).toBe('203.0.113.9');
    // Next.js server -> API: nginx's chain plus the loopback hop.
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9, 127.0.0.1' }))).toBe('203.0.113.9');
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': ['1.1.1.1', '203.0.113.9'] }))).toBe('203.0.113.9');
  });

  it('falls back to X-Real-IP, then the peer', () => {
    expect(resolve(req('127.0.0.1', { 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4');
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': '', 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4');
    expect(resolve(req('127.0.0.1', { 'x-real-ip': 'garbage' }))).toBe('127.0.0.1');
    expect(resolve(req('127.0.0.1'))).toBe('127.0.0.1');
  });

  it('does not let a malformed chain pick a trusted hop or garbage', () => {
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': 'garbage, 127.0.0.1', 'x-real-ip': '198.51.100.4' }))).toBe('198.51.100.4');
    expect(resolve(req('127.0.0.1', { 'x-forwarded-for': '203.0.113.9, <script>' }))).toBe('127.0.0.1');
  });

  it('ignores X-Forwarded-For and X-Real-IP from an untrusted peer', () => {
    const r = req('203.0.113.50', { 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' });
    expect(resolve(r)).toBe('203.0.113.50');
    expect(resolve(req('::ffff:203.0.113.50', { 'x-forwarded-for': '1.2.3.4' }))).toBe('203.0.113.50');
    expect(resolve(req(undefined, { 'x-forwarded-for': '1.2.3.4' }))).toBe('unknown');
  });

  it('supports CIDRs and multi-hop trusted chains', () => {
    const lb = createClientIpResolver(['10.0.0.0/8', '127.0.0.1']);
    expect(lb.resolve(req('10.1.2.3', { 'x-forwarded-for': '9.9.9.9, 203.0.113.9, 10.0.0.5' }))).toBe('203.0.113.9');
    expect(lb.resolve(req('10.1.2.3', { 'x-forwarded-for': '10.0.0.7, 10.0.0.5' }))).toBe('10.0.0.7');
    expect(lb.resolve(req('192.168.1.1', { 'x-forwarded-for': '203.0.113.9' }))).toBe('192.168.1.1');
  });

  it('normalizes IPv4-mapped, bracketed and zoned addresses', () => {
    expect(normalizeIp('::FFFF:203.0.113.9')).toBe('203.0.113.9');
    expect(normalizeIp('[2001:DB8::1]')).toBe('2001:db8::1');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeIp('203.0.113.9:443')).toBeUndefined();
  });

  it('rejects bad TRUSTED_PROXIES entries', () => {
    expect(() => parseTrustedProxies(['nope'])).toThrow(/invalid address/);
    expect(() => parseTrustedProxies(['10.0.0.0/40'])).toThrow(/invalid prefix/);
  });

  it('reads TRUSTED_PROXIES from env with a loopback default', () => {
    expect(trustedProxiesFromEnv(undefined)).toEqual(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
    expect(trustedProxiesFromEnv(' 10.0.0.1 , ::1 ')).toEqual(['10.0.0.1', '::1']);
    const base = { DATABASE_URL: 'postgres://x@localhost/db', JWT_SECRET: 'a'.repeat(48), MASTER_KEY: Buffer.alloc(32, 1).toString('base64') };
    expect(envSchema.parse(base).TRUSTED_PROXIES).toEqual(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
    expect(envSchema.parse({ ...base, TRUSTED_PROXIES: '10.0.0.0/8, ::1' }).TRUSTED_PROXIES).toEqual(['10.0.0.0/8', '::1']);
    expect(envSchema.safeParse({ ...base, TRUSTED_PROXIES: '127.0.0.1,proxy.local' }).success).toBe(false);
  });
});
