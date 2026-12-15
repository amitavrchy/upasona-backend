import { renderMessage, toWhatsAppNumber } from './phones.js';

describe('messaging helpers', () => {
  it('turns saved numbers into WhatsApp numbers', () => {
    expect(toWhatsAppNumber('01712-345678', '880')).toBe('8801712345678');
    expect(toWhatsAppNumber('+880 1712 345678', '880')).toBe('8801712345678');
    expect(toWhatsAppNumber('008801712345678', '880')).toBe('8801712345678');
    expect(toWhatsAppNumber('8801712345678', '880')).toBe('8801712345678');
    expect(toWhatsAppNumber('9876543210', '91')).toBe('919876543210');
    expect(toWhatsAppNumber('12', '880')).toBeNull();
    expect(toWhatsAppNumber(null, '880')).toBeNull();
  });

  it('fills placeholders and leaves unknown ones visible', () => {
    expect(renderMessage('Dear {name}, you owe {owed}. {oops}', { name: 'Ratan', owed: '250 BDT' })).toBe('Dear Ratan, you owe 250 BDT. {oops}');
  });
});
