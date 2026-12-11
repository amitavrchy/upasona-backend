import { parseCsv, toCsv } from './csv.js';
import { requiredAction } from './workflow.js';
import { missingLocales, pickText, resolveLocale } from '../localized.js';

describe('content workflow', () => {
  it('allows the review path and names the needed permission', () => {
    expect(requiredAction('draft', 'review')).toBe('write');
    expect(requiredAction('review', 'approved')).toBe('review');
    expect(requiredAction('review', 'draft')).toBe('review');
    expect(requiredAction('approved', 'published')).toBe('publish');
  });

  it('refuses skipping review', () => {
    expect(requiredAction('draft', 'published')).toBeNull();
    expect(requiredAction('draft', 'approved')).toBeNull();
  });
});

describe('CSV import/export', () => {
  it('maps dotted headers to nested localized fields', () => {
    const rows = parseCsv('title.bn,title.en,order,active\nশান্তি,Peace,3,true\n');
    expect(rows).toEqual([{ title: { bn: 'শান্তি', en: 'Peace' }, order: '3', active: true }]);
  });

  it('round-trips through toCsv', () => {
    const csv = toCsv([{ title: { bn: 'ক, খ', en: 'say "hi"' }, tags: ['a', 'b'] }]);
    expect(parseCsv(csv)).toEqual([{ title: { bn: 'ক, খ', en: 'say "hi"' }, tags: ['a', 'b'] }]);
  });
});

describe('localized text', () => {
  it('falls back from the requested locale to bn then en', () => {
    expect(pickText({ bn: 'বাংলা', en: 'English' }, 'hi')).toBe('বাংলা');
    expect(pickText({ bn: '', en: 'English' }, 'sa')).toBe('English');
    expect(pickText({ bn: 'বাংলা', hi: 'हिंदी' }, 'hi')).toBe('हिंदी');
  });

  it('resolves Accept-Language', () => {
    expect(resolveLocale('hi-IN,hi;q=0.9,en;q=0.8')).toBe('hi');
    expect(resolveLocale('fr-FR,en;q=0.5')).toBe('en');
    expect(resolveLocale(undefined)).toBe('bn');
  });

  it('lists missing translations', () => {
    expect(missingLocales({ bn: 'x', en: ' ' })).toEqual(['en', 'hi', 'sa']);
  });
});
