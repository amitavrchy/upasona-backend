import type { VideoProvider } from './videos.schema.js';

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'youtube-nocookie.com']);
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);

function parse(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

/** The YouTube video id in watch, short, embed, shorts and live URLs. */
export function youtubeId(url: string): string | null {
  const u = parse(url);
  if (!u || !YT_HOSTS.has(u.hostname)) return null;
  const candidate = u.hostname === 'youtu.be' ? u.pathname.slice(1) : u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1];
  return candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
}

export function vimeoId(url: string): string | null {
  const u = parse(url);
  if (!u || !VIMEO_HOSTS.has(u.hostname)) return null;
  return u.pathname.match(/(?:^|\/)(\d{6,12})(?:\/|$)/)?.[1] ?? null;
}

/** Why an (provider, url, key) combination is invalid, or null when it is fine. */
export function videoSourceProblem(provider: VideoProvider, externalUrl: string | null | undefined, videoKey: string | null | undefined): string | null {
  if (provider === 'upload') return videoKey ? null : 'videoKey is required for uploaded videos';
  if (!externalUrl) return 'externalUrl is required for hosted videos';
  if (!parse(externalUrl)) return 'externalUrl must be an https URL';
  if (provider === 'youtube' && !youtubeId(externalUrl)) return 'Not a YouTube video URL';
  if (provider === 'vimeo' && !vimeoId(externalUrl)) return 'Not a Vimeo video URL';
  return null;
}

/** An embeddable player URL for hosted providers (privacy-enhanced YouTube domain). */
export function embedUrl(provider: VideoProvider, externalUrl: string | null): string | null {
  if (!externalUrl) return null;
  if (provider === 'youtube') {
    const id = youtubeId(externalUrl);
    return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
  }
  if (provider === 'vimeo') {
    const id = vimeoId(externalUrl);
    return id ? `https://player.vimeo.com/video/${id}` : null;
  }
  return null;
}

/** A thumbnail for YouTube videos when the admin did not upload one. */
export function providerThumbnail(provider: VideoProvider, externalUrl: string | null): string | null {
  if (provider !== 'youtube' || !externalUrl) return null;
  const id = youtubeId(externalUrl);
  return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
}
