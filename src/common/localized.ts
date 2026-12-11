import { z } from 'zod';

export const LOCALES = ['bn', 'en', 'hi', 'sa'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'bn';

/** A content string in several languages. Bangla is required, the others optional. */
export type LocalizedText = { bn: string; en?: string; hi?: string; sa?: string };

export const localizedText = z.object({
  bn: z.string().trim().min(1),
  en: z.string().trim().optional(),
  hi: z.string().trim().optional(),
  sa: z.string().trim().optional(),
});
export const optionalLocalizedText = z.object({
  bn: z.string().trim().optional().default(''),
  en: z.string().trim().optional(),
  hi: z.string().trim().optional(),
  sa: z.string().trim().optional(),
});

/** Resolve a locale from an Accept-Language header or explicit value. */
export function resolveLocale(input?: string | null): Locale {
  if (!input) return DEFAULT_LOCALE;
  for (const part of input.split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase().slice(0, 2);
    if ((LOCALES as readonly string[]).includes(tag)) return tag as Locale;
  }
  return DEFAULT_LOCALE;
}

/** Pick the best available translation: requested locale, then bn, then en. */
export function pickText(text: Partial<LocalizedText> | null | undefined, locale: Locale): string {
  if (!text) return '';
  return text[locale] || text.bn || text.en || text.hi || text.sa || '';
}

/** Which locales are missing a non-empty value. Used by the translation-management view. */
export function missingLocales(text: Partial<LocalizedText> | null | undefined): Locale[] {
  return LOCALES.filter((l) => !text?.[l]?.trim());
}
