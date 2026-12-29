import { otpEmail } from './otp.email.js';

const input = {
  brand: { app: 'Daily Vedic Life', signature: 'Daily Vedic Life by Bangladesh Agniveer' },
  lang: 'en',
  code: '048213',
  subject: 'Your Daily Vedic Life verification code',
  heading: 'Your verification code',
  intro: 'Enter this code to sign in or create your account.',
  expiry: 'The code is valid for 5 minutes.',
  ignore: 'Never share this code.',
};

describe('otpEmail', () => {
  it('puts the code on its own line in the text version and signs off', () => {
    const lines = otpEmail(input).text!.split('\n').map((l) => l.trim());
    expect(lines).toContain('048213');
    expect(lines).toContain('Daily Vedic Life by Bangladesh Agniveer');
  });

  it('has the same words in the HTML version', () => {
    const html = String(otpEmail(input).html);
    for (const text of [input.code, input.heading, input.intro, input.expiry, input.ignore, input.brand.signature]) expect(html).toContain(`>${text}<`);
  });

  it('escapes an organisation name', () => {
    const html = String(otpEmail({ ...input, brand: { app: '<b>Seva</b> & Co', signature: 'x' } }).html);
    expect(html).toContain('&lt;b&gt;Seva&lt;/b&gt; &amp; Co');
  });
});
