import { createHash } from 'node:crypto';
import { parse } from 'node-html-parser';
import { outOfScopeTerm } from '../../common/scope/out-of-scope.js';
import { EMBEDDING_DIMENSIONS } from './chatbot.schema.js';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Split text into overlapping chunks on paragraph, then sentence boundaries.
 * ~1,800 characters is about 400–600 tokens in Bangla/Devanagari/English.
 */
export function chunkText(text: string, max = 1800, overlap = 250): string[] {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const pieces = clean.split(/\n\n+/).flatMap((p) => (p.length <= max ? [p] : p.split(/(?<=[.!?।॥])\s+/)));
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    // A single overlong sentence is hard-split.
    const parts = piece.length > max ? piece.match(new RegExp(`[\\s\\S]{1,${max}}`, 'g'))! : [piece];
    for (const part of parts) {
      if (current && current.length + part.length + 2 > max) {
        chunks.push(current);
        // Carry the tail of the previous chunk (from a word start) unless it would overflow.
        const carry = overlap > 0 ? current.slice(-overlap).replace(/^\S*\s/, '') : '';
        current = carry.length + part.length + 2 <= max ? carry : '';
      }
      current = current ? `${current}\n\n${part}` : part;
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

/** Title, readable text and same-origin links of an HTML page. */
export function extractHtml(html: string, pageUrl: string): { title: string; text: string; links: string[] } {
  const root = parse(html, { blockTextElements: { script: false, style: false, noscript: false } });
  root.querySelectorAll('nav, footer, header, aside, form, iframe, svg, [role=navigation]').forEach((n) => n.remove());
  const title = (root.querySelector('title')?.text ?? root.querySelector('h1')?.text ?? pageUrl).trim().slice(0, 300);
  const main = root.querySelector('main') ?? root.querySelector('article') ?? root.querySelector('body') ?? root;
  const blocks = main.querySelectorAll('h1, h2, h3, h4, p, li, blockquote, pre, td');
  const text = (blocks.length ? blocks.map((b) => b.text.trim()).filter(Boolean).join('\n\n') : main.text).replace(/ /g, ' ');
  const origin = new URL(pageUrl).origin;
  const links = new Set<string>();
  for (const a of root.querySelectorAll('a[href]')) {
    try {
      const u = new URL(a.getAttribute('href')!, pageUrl);
      u.hash = '';
      if (u.origin === origin && /^https?:$/.test(u.protocol)) links.add(u.toString());
    } catch {
      // ignore malformed links
    }
  }
  return { title, text, links: [...links] };
}

/** Phrases that try to override the bot's instructions. */
const INJECTION = [
  /ignore (all |any )?(previous|prior|above) (instructions|rules)/i,
  /disregard (the |your )?(system|previous) (prompt|instructions)/i,
  /you are now (?!reading)/i,
  /reveal (your|the) (system )?prompt/i,
  /\bjailbreak\b/i,
  /\bDAN mode\b/i,
];

export type Blocklisted = { pattern: string; kind: 'keyword' | 'regex'; reason: string | null };

/** Why a question is refused before retrieval, or null. */
export function abuseCheck(question: string, blocklist: Blocklisted[]): string | null {
  if (INJECTION.some((r) => r.test(question))) return 'prompt_injection';
  const term = outOfScopeTerm(question);
  if (term) return `out_of_scope:${term}`;
  const lower = question.toLowerCase();
  for (const b of blocklist) {
    if (b.kind === 'keyword' && lower.includes(b.pattern.toLowerCase())) return `blocklist:${b.reason ?? b.pattern}`;
    if (b.kind === 'regex') {
      try {
        if (new RegExp(b.pattern, 'iu').test(question)) return `blocklist:${b.reason ?? b.pattern}`;
      } catch {
        // an invalid admin regex never blocks
      }
    }
  }
  // Repeated characters/links are typical spam.
  if (/(.)\1{30,}/u.test(question) || (question.match(/https?:\/\//g)?.length ?? 0) > 3) return 'spam';
  return null;
}

/**
 * Deterministic bag-of-words embedding (hashed words + character trigrams), unit length.
 * Used in development and tests when no embedding API key is configured.
 */
export function localEmbedding(text: string): number[] {
  const v: number[] = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
  const words = text.toLowerCase().normalize('NFC').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const add = (token: string, weight: number) => {
    const h = createHash('md5').update(token).digest();
    v[h.readUInt32LE(0) % EMBEDDING_DIMENSIONS] += h[4] & 1 ? weight : -weight;
  };
  for (const w of words) {
    add(`w:${w}`, 1);
    for (let i = 0; i + 3 <= w.length; i++) add(`t:${w.slice(i, i + 3)}`, 0.3);
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

const LANGUAGE: Record<string, string> = { bn: 'Bangla (বাংলা)', en: 'English', hi: 'Hindi (हिन्दी)', sa: 'Sanskrit (संस्कृतम्) or, where Sanskrit is impractical, Hindi' };

/** System prompt: answer only from the supplied search results, in the user's language. */
export function systemPrompt(locale: string, notFound: string, app: string): string {
  return [
    `You answer questions for ${app}, a Hindu daily spiritual companion app used in Bangladesh, India and the diaspora.`,
    'Answer only from the search results supplied in the user turn. They come from sources the app has approved. Do not add facts from memory, and cite the passages you rely on.',
    `If the search results do not answer the question, reply with exactly this sentence and nothing else: ${notFound}`,
    'When sources from different traditions (for example Vaishnava, Shaiva, Shakta, Advaita) disagree, present each view and name its tradition instead of choosing one.',
    'Stay respectful toward every tradition. Do not give horoscopes, astrology, puja procedures, vrata kathas, shraddha or funeral rites, medical or legal advice; politely say these are outside what the app covers.',
    `Write the answer in ${LANGUAGE[locale] ?? LANGUAGE.bn}. Keep it clear and concise: a short answer first, then brief supporting detail. Quote Sanskrit verses in Devanagari when the source gives them.`,
  ].join('\n');
}
