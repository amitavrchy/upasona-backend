import type { z } from 'zod';

/**
 * Topics the product brief excludes: Puran, Puja vidhi, Vrata katha, Rashifal/Jyotish/Kundali,
 * Japa counter, Shraddha/Tarpan/Antyeshti. Titles and categories that name them are refused,
 * so admins can't add them by accident (bn, hi/sa Devanagari and Latin spellings).
 */
export const OUT_OF_SCOPE_TERMS = [
  'puran', 'purana', 'পুরাণ', 'पुराण',
  'puja vidhi', 'pooja vidhi', 'পূজা বিধি', 'পূজাবিধি', 'पूजा विधि',
  'puja paddhati', 'pooja paddhati', 'পূজা পদ্ধতি', 'পূজাপদ্ধতি', 'पूजा पद्धति',
  'vrat katha', 'vrata katha', 'ব্রতকথা', 'ব্রত কথা', 'व्रत कथा',
  'rashifal', 'রাশিফল', 'राशिफल', 'horoscope',
  'jyotish', 'জ্যোতিষ', 'ज्योतिष', 'astrology',
  'kundali', 'kundli', 'কুণ্ডলী', 'কোষ্ঠী', 'कुंडली', 'कुण्डली',
  'japa counter', 'jap counter', 'জপ কাউন্টার', 'जप काउंटर',
  'shraddha', 'shradh', 'শ্রাদ্ধ', 'श्राद्ध',
  'tarpan', 'তর্পণ', 'तर्पण',
  'antyeshti', 'অন্ত্যেষ্টি', 'अंत्येष्टि', 'अन्त्येष्टि',
];

export function outOfScopeTerm(...texts: (string | null | undefined | Record<string, string | undefined>)[]): string | null {
  const haystack = texts
    .flatMap((t) => (t == null ? [] : typeof t === 'string' ? [t] : Object.values(t)))
    .filter((s): s is string => typeof s === 'string')
    .join(' \n ')
    .toLowerCase();
  return OUT_OF_SCOPE_TERMS.find((term) => haystack.includes(term)) ?? null;
}

/** Zod refinement: fail when any of the given fields names an excluded topic. */
export function rejectOutOfScope<T extends Record<string, unknown>>(fields: (keyof T)[]) {
  return (value: T, ctx: z.RefinementCtx) => {
    const term = outOfScopeTerm(...fields.map((f) => value[f] as never));
    if (term) ctx.addIssue({ code: 'custom', message: `"${term}" is outside this app's scope`, path: [String(fields[0])] });
  };
}
