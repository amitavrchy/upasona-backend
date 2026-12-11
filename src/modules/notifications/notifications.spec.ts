import { inRange, localHm } from './quiet-hours.js';
import { pickVariant } from './campaigns.service.js';

describe('quiet hours', () => {
  it('handles windows that cross midnight', () => {
    expect(inRange('23:30', '22:00', '05:00')).toBe(true);
    expect(inRange('04:59', '22:00', '05:00')).toBe(true);
    expect(inRange('05:00', '22:00', '05:00')).toBe(false);
    expect(inRange('12:00', '22:00', '05:00')).toBe(false);
  });

  it('handles same-day windows', () => {
    expect(inRange('06:00', '06:00', '21:00')).toBe(true);
    expect(inRange('21:00', '06:00', '21:00')).toBe(false);
  });

  it('converts to the user local time', () => {
    // 00:30 UTC is 06:30 in Dhaka (UTC+6) and 06:00 in Kolkata (UTC+5:30)
    const at = new Date('2026-12-11T00:30:00Z');
    expect(localHm(at, 'Asia/Dhaka')).toBe('06:30');
    expect(localHm(at, 'Asia/Kolkata')).toBe('06:00');
  });
});

describe('A/B variant assignment', () => {
  const variants = [
    { key: 'A', weight: 50, title: { bn: 'a' }, body: { bn: 'a' } },
    { key: 'B', weight: 50, title: { bn: 'b' }, body: { bn: 'b' } },
  ];

  it('is stable for a user', () => {
    expect(pickVariant(variants, 'user-1', 'c1').key).toBe(pickVariant(variants, 'user-1', 'c1').key);
  });

  it('splits roughly by weight', () => {
    let a = 0;
    for (let i = 0; i < 2000; i++) if (pickVariant(variants, `u${i}`, 'c1').key === 'A') a++;
    expect(a).toBeGreaterThan(850);
    expect(a).toBeLessThan(1150);
  });

  it('never picks a zero-weight variant', () => {
    const v = [variants[0], { ...variants[1], weight: 0 }];
    for (let i = 0; i < 200; i++) expect(pickVariant(v, `u${i}`, 'c2').key).toBe('A');
  });
});
