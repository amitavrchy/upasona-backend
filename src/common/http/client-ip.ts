import { BlockList, isIP } from 'node:net';

/** Proxies trusted by default: nginx and the Next.js server on the same host. */
export const DEFAULT_TRUSTED_PROXIES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

type Headers = Record<string, string | string[] | undefined>;
export interface IpRequest {
  headers: Headers;
  socket?: { remoteAddress?: string };
  clientIp?: string;
}

/** `::ffff:1.2.3.4` and `1.2.3.4` are the same visitor, so they share one rate-limit bucket. */
export function normalizeIp(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let ip = raw.trim();
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'));
  const zone = ip.indexOf('%');
  if (zone > 0) ip = ip.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) ip = mapped[1];
  return isIP(ip) ? ip.toLowerCase() : undefined;
}

/** Parses a comma list of IPs and CIDRs (e.g. `127.0.0.1,::1,10.0.0.0/8`). Throws on a bad entry. */
export function parseTrustedProxies(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [addr, prefix] = entry.trim().split('/');
    const ip = normalizeIp(addr);
    if (!ip) throw new Error(`TRUSTED_PROXIES: invalid address "${entry}"`);
    const type = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(ip, type);
    else {
      const bits = Number(prefix);
      if (!Number.isInteger(bits) || bits < 0 || bits > (type === 'ipv6' ? 128 : 32)) throw new Error(`TRUSTED_PROXIES: invalid prefix "${entry}"`);
      list.addSubnet(ip, bits, type);
    }
  }
  return list;
}

function header(headers: Headers, name: string): string | undefined {
  const v = headers[name];
  return Array.isArray(v) ? v.join(',') : v;
}

/**
 * The visitor's IP. Forwarding headers count only when the socket peer is a trusted proxy;
 * X-Forwarded-For is read right to left, skipping trusted hops, so entries a visitor prepends are ignored.
 * X-Real-IP is the fallback when X-Forwarded-For is absent.
 */
export function createClientIpResolver(entries: readonly string[] = DEFAULT_TRUSTED_PROXIES) {
  const trusted = parseTrustedProxies(entries);
  const isTrusted = (addr: string | undefined) => {
    const ip = normalizeIp(addr);
    return !!ip && trusted.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
  };

  const resolve = (req: IpRequest): string => {
    const peer = normalizeIp(req.socket?.remoteAddress) ?? 'unknown';
    if (!isTrusted(peer)) return peer;

    const hops = (header(req.headers, 'x-forwarded-for') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    let leftmost: string | undefined;
    for (let i = hops.length - 1; i >= 0; i--) {
      const ip = normalizeIp(hops[i]);
      if (!ip) {
        leftmost = undefined; // malformed chain: fall back to X-Real-IP / the peer
        break;
      }
      if (!isTrusted(ip)) return ip;
      leftmost = ip;
    }
    if (leftmost) return leftmost; // every hop was a trusted proxy

    const real = normalizeIp(header(req.headers, 'x-real-ip'));
    return real ?? peer;
  };

  return { resolve, isTrusted };
}

export type ClientIpResolver = ReturnType<typeof createClientIpResolver>;

/** Reads TRUSTED_PROXIES the same way the env schema does (comma list, default loopback). */
export function trustedProxiesFromEnv(raw = process.env.TRUSTED_PROXIES): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : DEFAULT_TRUSTED_PROXIES;
}
