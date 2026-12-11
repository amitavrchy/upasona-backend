import { outOfScopeTerm } from '../../common/scope/out-of-scope.js';
import { zonedInstant } from '../../common/time/dates.js';
import { isoWeek } from '../gamification/gamification.service.js';
import { snippet } from '../library/library.service.js';
import { currentPlanDay, splitIntoDays } from '../scripture/scripture.service.js';
import { checkAnswer, publicData, sm2 } from './sanskrit.logic.js';

describe('learning logic', () => {
  it('grades every exercise type', () => {
    expect(checkAnswer('mcq', { options: [{ bn: 'ক' }, { bn: 'খ' }], correct: 1 }, { choice: 1 })).toMatchObject({ correct: true, score: 100 });
    const fill = { text: 'रामः ___ गच्छति ___', answers: [['वनं', 'वनम्'], ['सह']] };
    expect(checkAnswer('fill_blank', fill, { answers: [' वनम् ', 'x'] })).toMatchObject({ correct: false, score: 50 });
    const match = { pairs: [{ left: 'अग्निः', right: 'fire' }, { left: 'जलम्', right: 'water' }] };
    expect(checkAnswer('matching', match, { pairs: [{ left: 'अग्निः', right: 'Fire' }, { left: 'जलम्', right: 'water' }] }).correct).toBe(true);
    expect(checkAnswer('pronunciation', { text: 'ॐ', passScore: 70 }, { score: 82 }).correct).toBe(true);
    expect(checkAnswer('flashcard', { front: 'a', back: { bn: 'b' } }, { grade: 2 }).correct).toBe(false);
  });

  it('never exposes answers to learners', () => {
    expect(publicData('mcq', { options: [{ bn: 'a' }, { bn: 'b' }], correct: 1 }, 's')).not.toHaveProperty('correct');
    const fill = publicData('fill_blank', { text: '___', answers: [['x']] }, 's');
    expect(fill).toEqual({ text: '___', blanks: 1 });
    const m = publicData('matching', { pairs: [{ left: 'a', right: '1' }, { left: 'b', right: '2' }, { left: 'c', right: '3' }] }, 'seed');
    expect((m.right as string[]).sort()).toEqual(['1', '2', '3']);
  });

  it('schedules SM-2 reviews', () => {
    const first = sm2({ ease: 2.5, intervalDays: 0, reps: 0 }, 5, '2026-12-11');
    expect(first).toMatchObject({ reps: 1, intervalDays: 1, dueOn: '2026-12-12' });
    const second = sm2(first, 4, '2026-12-12');
    expect(second).toMatchObject({ reps: 2, intervalDays: 6, dueOn: '2026-12-18' });
    expect(sm2(second, 1, '2026-12-18')).toMatchObject({ reps: 0, intervalDays: 1 });
  });

  it('tracks the plan day through pauses and catch-up offsets', () => {
    expect(currentPlanDay({ startedOn: '2026-12-01', status: 'active', pausedOn: null, offsetDays: 0 }, 30, '2026-12-11')).toBe(11);
    expect(currentPlanDay({ startedOn: '2026-12-01', status: 'paused', pausedOn: '2026-12-05', offsetDays: 0 }, 30, '2026-12-11')).toBe(5);
    expect(currentPlanDay({ startedOn: '2026-12-01', status: 'active', pausedOn: null, offsetDays: 6 }, 30, '2026-12-11')).toBe(5);
    expect(currentPlanDay({ startedOn: '2026-01-01', status: 'active', pausedOn: null, offsetDays: 0 }, 30, '2026-12-11')).toBe(30);
  });

  it('splits verses into days without mixing texts in one row', () => {
    const verses = [...Array.from({ length: 4 }, (_, i) => ({ textId: "a", sortKey: 1001 + i })), ...Array.from({ length: 4 }, (_, i) => ({ textId: 'b', sortKey: 1001 + i }))];
    const rows = splitIntoDays(verses, 3);
    expect(new Set(rows.map((r) => r.day))).toEqual(new Set([1, 2, 3]));
    expect(rows.every((r) => r.fromSortKey <= r.toSortKey)).toBe(true);
    expect(rows.filter((r) => r.day === 2).map((r) => r.textId)).toEqual(['a', 'b']);
  });

  it('refuses out-of-scope topics in any script', () => {
    expect(outOfScopeTerm('Vishnu Purana')).toBe('puran');
    expect(outOfScopeTerm({ bn: 'আজকের রাশিফল' })).toBe('রাশিফল');
    expect(outOfScopeTerm({ bn: 'শ্রীমদ্ভগবদ্গীতা', en: 'Bhagavad Gita' })).toBeNull();
  });

  it('converts local times to instants across zones', () => {
    expect(zonedInstant('2026-12-11', '07:00', 'Asia/Dhaka').toISOString()).toBe('2026-12-11T01:00:00.000Z');
    expect(zonedInstant('2026-07-01', '07:00', 'America/New_York').toISOString()).toBe('2026-07-01T11:00:00.000Z');
    expect(zonedInstant('2026-12-11', '07:00', 'Asia/Kolkata').toISOString()).toBe('2026-12-11T01:30:00.000Z');
  });

  it('builds search snippets and ISO weeks', () => {
    expect(snippet('a'.repeat(200) + 'Brahman' + 'b'.repeat(200), 'brahman', 10)).toBe('…aaaaaaaaaaBrahmanbbbbbbbbbb…');
    expect(isoWeek(new Date('2026-12-11T00:00:00Z'))).toBe('2026-W50');
    expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
  });
});
