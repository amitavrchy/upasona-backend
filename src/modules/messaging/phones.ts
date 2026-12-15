/**
 * A number WhatsApp's wa.me links accept: digits only, with the country code. Local numbers
 * (a leading 0, or no code at all) get `countryCode`; "+" and "00" prefixes are dropped.
 * Returns null when nothing usable is left.
 */
export function toWhatsAppNumber(phone: string | null | undefined, countryCode: string): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;
  const cc = countryCode.replace(/\D/g, '');
  if (trimmed.startsWith('+')) return digits.length >= 8 ? digits : null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = cc + digits.slice(1);
  else if (cc && !digits.startsWith(cc) && digits.length <= 10) digits = cc + digits;
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** Fill {placeholders}; unknown ones are left as they are so a typo shows. */
export function renderMessage(body: string, vars: Record<string, string | number | null | undefined>) {
  return body.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = vars[key];
    return v === undefined || v === null ? m : String(v);
  });
}
