import { resolveLocale, pickText } from '../localized.js';
import { catalogs } from './catalogs.js';

/** Every leaf key path of a nested catalog, e.g. "upasona.morningTitle". */
function keys(obj: unknown, prefix = ''): string[] {
  if (typeof obj !== 'object' || obj === null) return [prefix];
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe('server message catalogs', () => {
  const bn = keys(catalogs.bn);

  it.each(['en', 'hi'])('%s has every Bangla message', (locale) => {
    const have = new Set(keys(catalogs[locale]));
    expect(bn.filter((k) => !have.has(k))).toEqual([]);
  });

  it('Hindi messages are in Devanagari and keep their placeholders', () => {
    const flat = (o: unknown, p = ''): [string, string][] =>
      typeof o === 'string' ? [[p, o]] : Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flat(v, p ? `${p}.${k}` : k));
    const bnMap = new Map(flat(catalogs.bn));
    for (const [key, text] of flat(catalogs.hi)) {
      const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(placeholders(text), key).toEqual(placeholders(bnMap.get(key) ?? text));
      if (/\p{L}/u.test(text.replace(/\{\w+\}/g, ''))) expect(/[ऀ-ॿ]/.test(text), key).toBe(true);
    }
  });

  it('resolves hi from Accept-Language and falls back to bn content', () => {
    expect(resolveLocale('hi-IN,hi;q=0.9,en;q=0.8')).toBe('hi');
    expect(resolveLocale('fr-FR,hi;q=0.5')).toBe('hi');
    expect(pickText({ bn: 'নমস্কার', hi: 'नमस्ते' }, 'hi')).toBe('नमस्ते');
    expect(pickText({ bn: 'নমস্কার' }, 'hi')).toBe('নমস্কার');
  });
});
