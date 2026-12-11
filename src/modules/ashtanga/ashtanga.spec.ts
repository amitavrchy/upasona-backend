import { radarScores } from './ashtanga.service.js';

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
