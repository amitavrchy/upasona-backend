import { createHmac } from 'node:crypto';
import { contentHash, moderate } from '../common/moderation/moderation.js';
import { InvalidSignatureError, RazorpayGateway, StripeGateway, toMajor, toMinor } from './donations/donations.gateways.js';
import { eventIcs } from './events/events.service.js';
import { withinHours } from './pandits/pandits.service.js';
import { slugFor } from './temples/temples.service.js';

describe('moderation filter', () => {
  it('allows ordinary devotional discussion', () => {
    expect(moderate('How should I practise nishkama karma at work?')).toEqual({ action: 'allow', reasons: [] });
    expect(moderate('গীতার দ্বিতীয় অধ্যায় নিয়ে আলোচনা করতে চাই।').action).toBe('allow');
  });

  it('blocks threats and dehumanising generalisations (en, bn, hi)', () => {
    expect(moderate('We should kill all those people').action).toBe('block');
    expect(moderate('These people are vermin').action).toBe('block');
    expect(moderate('ওদের সব লোককে মেরে ফেলো').action).toBe('block');
    expect(moderate('उन सब लोगों को मार डालो').action).toBe('block');
  });

  it('holds spam signals for review and blocks link floods', () => {
    expect(moderate('Visit bit.ly/abc for prasad').reasons).toContain('spam:shortener');
    expect(moderate('WhatsApp +880 1712 345678 for puja booking').action).toBe('review');
    expect(moderate('a https://x.io b https://y.io c https://z.io').action).toBe('review');
    expect(moderate(Array.from({ length: 7 }, (_, i) => `https://s${i}.io`).join(' ')).action).toBe('block');
    expect(moderate('THIS IS THE BEST TEMPLE IN THE WHOLE CITY AND YOU MUST ALL COME NOW!!!').reasons).toContain('spam:caps');
    expect(moderate('Tell me my rashifal').reasons).toContain('out_of_scope:rashifal');
  });

  it('applies moderator terms (keyword and regex; a broken regex never matches)', () => {
    const terms = [
      { pattern: 'badword', kind: 'keyword' as const, category: 'abuse' as const, action: 'block' as const },
      { pattern: '\\bfree\\s+money\\b', kind: 'regex' as const, category: 'spam' as const, action: 'review' as const },
      { pattern: '([', kind: 'regex' as const, category: 'other' as const, action: 'block' as const },
    ];
    expect(moderate('This has a BadWord in it', terms)).toMatchObject({ action: 'block', reasons: ['abuse:badword'] });
    expect(moderate('get free  money now', terms).action).toBe('review');
    expect(moderate('plain text', terms).action).toBe('allow');
  });

  it('hashes text for duplicate detection regardless of case and spacing', () => {
    expect(contentHash('Hello   World')).toBe(contentHash(' hello world '));
  });
});

describe('pandit hours', () => {
  const hours = [{ day: 1, start: '09:00', end: '13:00' }]; // Mondays
  it('fits a booking inside the weekly hours (none set = any time)', () => {
    expect(withinHours(hours, '2026-12-14', '09:00', 120)).toBe(true); // a Monday
    expect(withinHours(hours, '2026-12-14', '12:00', 120)).toBe(false); // runs past 13:00
    expect(withinHours(hours, '2026-12-15', '09:00', 60)).toBe(false); // Tuesday
    expect(withinHours([], '2026-12-15', '23:00', 60)).toBe(true);
  });
});

describe('payment gateways', () => {
  it('converts minor and major units per currency', () => {
    expect(toMajor(50_000, 'BDT')).toBe('500.00');
    expect(toMajor(1500, 'JPY')).toBe('1500');
    expect(toMinor('1000.00', 'BDT')).toBe(100_000);
    expect(toMinor('19.99', 'USD')).toBe(1999);
  });

  it('verifies Stripe signatures with a 5-minute tolerance', () => {
    const g = new StripeGateway('sk', 'whsec_x');
    const raw = Buffer.from('{"id":"evt_1"}');
    const t = 1_800_000_000;
    const sig = (secret: string, ts = t) => `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${raw.toString()}`).digest('hex')}`;
    expect(() => g.verify(raw, sig('whsec_x'), t * 1000)).not.toThrow();
    expect(() => g.verify(raw, `${sig('whsec_x')},v1=deadbeef`, t * 1000)).not.toThrow(); // secret rotation: any v1 may match
    expect(() => g.verify(raw, sig('whsec_other'), t * 1000)).toThrow(InvalidSignatureError);
    expect(() => g.verify(raw, sig('whsec_x'), (t + 301) * 1000)).toThrow(/tolerance/);
    expect(() => g.verify(raw, undefined)).toThrow(InvalidSignatureError);
  });

  it('verifies Razorpay payment and webhook signatures', async () => {
    const g = new RazorpayGateway('key', 'secret', 'whsec');
    const sig = createHmac('sha256', 'secret').update('order_1|pay_1').digest('hex');
    await expect(g.handleReturn({ razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: sig }, { gatewayRef: 'order_1' })).resolves.toMatchObject({ status: 'succeeded', paymentId: 'pay_1' });
    expect(() => g.handleReturn({ razorpay_order_id: 'order_2', razorpay_payment_id: 'pay_1', razorpay_signature: sig }, { gatewayRef: 'order_1' })).toThrow(InvalidSignatureError);
    const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', amount: 5000, currency: 'INR' } } } });
    const whSig = createHmac('sha256', 'whsec').update(body).digest('hex');
    await expect(g.handleWebhook({ headers: { 'x-razorpay-signature': whSig, 'x-razorpay-event-id': 'ev1' }, rawBody: Buffer.from(body), body: null })).resolves.toMatchObject({ eventId: 'ev1', status: 'succeeded', gatewayRef: 'order_1', amount: 5000 });
    expect(() => g.handleWebhook({ headers: { 'x-razorpay-signature': '00' }, rawBody: Buffer.from(body), body: null })).toThrow(InvalidSignatureError);
  });
});

describe('event calendar export', () => {
  it('escapes text, folds long lines and marks cancellations', () => {
    const ics = eventIcs(
      {
        id: 'e1',
        title: { bn: 'কীর্তন, সন্ধ্যা; বিশেষ', en: 'Kirtan' },
        description: { bn: 'দীর্ঘ বর্ণনা '.repeat(10) },
        startsAt: new Date('2026-12-20T12:00:00Z'),
        endsAt: new Date('2026-12-20T14:00:00Z'),
        venue: 'Sample Mandir',
        address: null,
        onlineUrl: null,
        cancelledAt: new Date(),
        updatedAt: new Date('2026-12-11T00:00:00Z'),
      },
      'bn',
      'https://upasona.app/events/kirtan',
    );
    expect(ics).toContain('DTSTART:20261220T120000Z');
    expect(ics).toContain('SUMMARY:কীর্তন\\, সন্ধ্যা\\; বিশেষ');
    expect(ics).toContain('STATUS:CANCELLED');
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });
});

describe('temple slugs', () => {
  it('slugs Latin names and falls back for other scripts', () => {
    expect(slugFor('Sri Radha Krishna Mandir')).toMatch(/^sri-radha-krishna-mandir-[a-z0-9]{5}$/);
    expect(slugFor('ঢাকেশ্বরী মন্দির')).toMatch(/^[a-z0-9-]*-?[a-z0-9]{5}$/);
  });
});
