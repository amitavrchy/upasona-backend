import { limbsPractised, practiceDayStatus, radarScores } from './ashtanga.service.js';

describe('ashtanga radar', () => {
  it('scores each limb against its target', () => {
    const day = { yama: ['ahimsa', 'satya'], niyama: ['shaucha'], asanaMinutes: 20, pratyaharaSeconds: 150, dharanaSeconds: 600, dhyanaSeconds: 1800, samadhiReflected: true };
    const scores = radarScores([day], 300, 7, { yama: 5, niyama: 5 }, { asanaMinutes: 20, pranayamaMinutes: 10, pratyaharaMinutes: 5, dharanaMinutes: 10, dhyanaMinutes: 15 });
    const by = Object.fromEntries(scores.map((s) => [s.limb, s.score]));
    expect(by.yama).toBeCloseTo(2 / 35, 3);
    expect(by.asana).toBeCloseTo(20 / 140, 3);
    expect(by.pranayama).toBeCloseTo(5 / 70, 3);
    expect(by.dhyana).toBeCloseTo(30 / 105, 3);
    expect(by.samadhi).toBeCloseTo(1 / 7, 3);
    expect(scores).toHaveLength(8);
  });
});

describe('ashtanga calendar', () => {
  const day = { date: '2026-12-15', yama: ['ahimsa'], niyama: [], asanaMinutes: 0, pratyaharaSeconds: 0, dharanaSeconds: 60, dhyanaSeconds: 0, samadhiReflected: true };

  it('counts the limbs practised, Pranayama from its sessions', () => {
    expect(limbsPractised(day, 0)).toEqual(['yama', 'dharana', 'samadhi']);
    expect(limbsPractised(day, 120)).toEqual(['yama', 'pranayama', 'dharana', 'samadhi']);
    expect(limbsPractised(undefined, 0)).toEqual([]);
  });

  it('colours a full day green, some yellow, none red', () => {
    expect(practiceDayStatus(8, 8, { isToday: false, beforeJoining: false })).toBe('green');
    expect(practiceDayStatus(5, 5, { isToday: false, beforeJoining: false })).toBe('green');
    expect(practiceDayStatus(3, 8, { isToday: true, beforeJoining: false })).toBe('yellow');
    expect(practiceDayStatus(0, 8, { isToday: false, beforeJoining: false })).toBe('red');
    expect(practiceDayStatus(0, 8, { isToday: true, beforeJoining: false })).toBe('pending');
    expect(practiceDayStatus(0, 8, { isToday: false, beforeJoining: true })).toBe('none');
  });
});
