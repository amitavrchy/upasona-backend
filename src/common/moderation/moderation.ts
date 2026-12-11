import { createHash } from 'node:crypto';
import { outOfScopeTerm } from '../scope/out-of-scope.js';
import type { ModerationCategory } from './moderation.schema.js';

export type ModerationAction = 'allow' | 'review' | 'block';
export interface ModerationResult {
  action: ModerationAction;
  reasons: string[];
}
export type Term = { pattern: string; kind: 'keyword' | 'regex'; category: ModerationCategory; action: 'block' | 'review' };

/**
 * Built-in signals. Threats and dehumanising generalisations are blocked; the word lists that
 * vary by community (slurs, local abuse) are managed by moderators as moderation terms.
 */
const THREATS = [
  /\b(kill|murder|burn|slaughter|exterminate|wipe out)\s+(all|every|those|these|them)\b/i,
  /\bdeath to (all |the )?\w+/i,
  /\b(all|these|those)\s+\w+\s+(are|r)\s+(animals|vermin|dogs|pigs|parasites|cockroaches|insects)\b/i,
  /(সব|সকল)\s*\S+\s*(কে)?\s*(মেরে ফেলো|মারো|জ্বালিয়ে দাও|কেটে ফেলো)/u,
  /(सब|सारे|सभी)\s*\S+\s*(को)?\s*(मार डालो|मारो|जला दो|काट डालो)/u,
];
const SHORTENERS = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|cutt\.ly|rb\.gy|is\.gd)\//i;
const CONTACT_PROMO = /\b(whats\s?app|telegram|imo|viber|call|contact)\b[^\n]{0,15}\+?\d[\d\s-]{8,}/i;

export const contentHash = (text: string) =>
  createHash('sha256').update(text.toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');

/** Decide what happens to user-written text: published, held for a moderator, or refused. */
export function moderate(text: string, terms: Term[] = []): ModerationResult {
  const reasons: string[] = [];
  let action: ModerationAction = 'allow';
  const raise = (to: ModerationAction, reason: string) => {
    reasons.push(reason);
    if (to === 'block' || (to === 'review' && action === 'allow')) action = to;
  };

  if (THREATS.some((r) => r.test(text))) raise('block', 'hate:threat');

  const lower = text.toLowerCase();
  for (const t of terms) {
    let hit = false;
    if (t.kind === 'keyword') hit = lower.includes(t.pattern.toLowerCase());
    else {
      try {
        hit = new RegExp(t.pattern, 'iu').test(text);
      } catch {
        // an invalid moderator regex never matches
      }
    }
    if (hit) raise(t.action, `${t.category}:${t.pattern}`);
  }

  const links = text.match(/https?:\/\/\S+/gi)?.length ?? 0;
  if (links > 6) raise('block', 'spam:links');
  else if (links > 2) raise('review', 'spam:links');
  if (SHORTENERS.test(text)) raise('review', 'spam:shortener');
  if (CONTACT_PROMO.test(text)) raise('review', 'spam:contact');
  if (/(.)\1{20,}/u.test(text)) raise('review', 'spam:repeated');
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length > 40 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8) raise('review', 'spam:caps');

  const scope = outOfScopeTerm(text);
  if (scope) raise('review', `out_of_scope:${scope}`);
  return { action, reasons };
}
