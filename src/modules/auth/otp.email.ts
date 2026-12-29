import { html, type MailContent } from '@nestjs/mail';
import type { Brand } from '../../common/brand.js';

export interface OtpEmailInput {
  brand: Pick<Brand, 'app' | 'signature'>;
  /** Language of the texts, for the HTML `lang` attribute. */
  lang: string;
  code: string;
  subject: string;
  heading: string;
  intro: string;
  expiry: string;
  /** What to do when the reader didn't ask for a code. */
  ignore: string;
}

const FONT = "-apple-system, 'Segoe UI', Roboto, 'Noto Sans', 'Noto Sans Bengali', 'Noto Sans Devanagari', Arial, sans-serif";

/** The sign-in code email. Tables and inline styles only: mail clients drop most other CSS. */
export function otpEmail(o: OtpEmailInput): Pick<MailContent, 'subject' | 'html' | 'text'> {
  const text = [o.brand.app, '', o.heading, o.intro, '', `    ${o.code}`, '', o.expiry, o.ignore, '', '--', o.brand.signature, ''].join('\n');
  const body = html`<!doctype html>
<html lang="${o.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${o.subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#faf5ee;">
<div style="display:none;max-height:0;overflow:hidden;">${o.expiry}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#faf5ee;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;background-color:#ffffff;border:1px solid #f0e2cf;border-radius:12px;font-family:${FONT};">
<tr><td align="center" style="padding:20px 24px;background-color:#b4530a;border-radius:11px 11px 0 0;color:#ffffff;font-size:20px;line-height:28px;font-weight:700;">${o.brand.app}</td></tr>
<tr><td align="center" style="padding:32px 24px 0;color:#2b211a;font-size:20px;line-height:28px;font-weight:600;">${o.heading}</td></tr>
<tr><td align="center" style="padding:8px 24px 0;color:#5c5048;font-size:15px;line-height:24px;">${o.intro}</td></tr>
<tr><td align="center" style="padding:24px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:16px 20px 16px 28px;background-color:#fdf3e4;border:1px solid #f0c890;border-radius:10px;color:#8a3d05;font-family:Menlo,Consolas,'Courier New',monospace;font-size:36px;line-height:44px;font-weight:700;letter-spacing:8px;white-space:nowrap;">${o.code}</td></tr></table>
</td></tr>
<tr><td align="center" style="padding:0 24px;color:#2b211a;font-size:15px;line-height:24px;">${o.expiry}</td></tr>
<tr><td align="center" style="padding:8px 24px 32px;color:#6f635a;font-size:13px;line-height:20px;">${o.ignore}</td></tr>
</table>
<p style="margin:16px 0 0;color:#6f635a;font-family:${FONT};font-size:12px;line-height:18px;">${o.brand.signature}</p>
</td></tr>
</table>
</body>
</html>`;
  return { subject: o.subject, html: body, text };
}
