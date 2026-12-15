/** Decimal places per currency; amounts are stored in minor units. */
export const CURRENCY_DECIMALS: Record<string, number> = { BDT: 2, INR: 2, USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, SGD: 2, AED: 2, MYR: 2, NZD: 2, JPY: 0 };
export const SUPPORTED_CURRENCIES = Object.keys(CURRENCY_DECIMALS);

export function toMajor(amount: number, currency: string): string {
  const d = CURRENCY_DECIMALS[currency] ?? 2;
  return (amount / 10 ** d).toFixed(d);
}
export function toMinor(major: string | number, currency: string): number {
  const d = CURRENCY_DECIMALS[currency] ?? 2;
  return Math.round(Number(major) * 10 ** d);
}
